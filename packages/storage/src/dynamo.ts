import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, ScanCommand, TransactWriteCommand, UpdateCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import {
  checkKey, checkOp, checkQuery, checkScan, checkTransaction, ConditionFailedError, InvalidRequestError, isExpired, LEDGER_INDEXES, nowSeconds, projects, TransactionConflictError, TransactionInProgressError, TTL_ATTRIBUTE,
  type Changes, type Condition, type IndexDefinition, type IndexName, type Item, type Key, type KeyValueStore, type Page, type Query, type Scan, type StartKey, type WriteOp,
} from './port.js';
import { COMPARATORS, Expressions } from './expressions.js';

export interface DynamoKVOptions {
  table: string;
  /** A configured client (endpoint, region, credentials); default: the Lambda environment's. */
  client?: DynamoDBClient;
  clock?: () => number;
  indexes?: Readonly<Record<IndexName, IndexDefinition>>;
}

/** Maps DynamoDB errors onto the port's, so callers never see a backend-specific error for a port rule. */
function storageError(error: unknown): unknown {
  const { name, message } = error as { name?: string; message?: string };
  if (name === 'ConditionalCheckFailedException') return new ConditionFailedError([0]);
  if (name === 'TransactionCanceledException') {
    const reasons = (error as { CancellationReasons?: Array<{ Code?: string }> }).CancellationReasons ?? [];
    const failed = reasons.flatMap((reason, index) => reason.Code === 'ConditionalCheckFailed' ? [index] : []);
    if (failed.length) return new ConditionFailedError(failed);
    if (reasons.some(reason => reason.Code === 'TransactionConflict')) return new TransactionConflictError(message);
    if (reasons.some(reason => reason.Code === 'ValidationError')) return new InvalidRequestError(message);
    // Throttling or capacity: a cancelled transaction never commits, so it is retried like a conflict.
    return new TransactionConflictError(message);
  }
  if (name === 'TransactionConflictException') return new TransactionConflictError(message);
  if (name === 'TransactionInProgressException') return new TransactionInProgressError(message);
  if (name === 'ValidationException') return new InvalidRequestError(message);
  return error;
}

/** The DynamoDB implementation over the retained `Ledger` table (§4.5). Only the scheduler's sweep scans (`scan`). */
export class DynamoKV implements KeyValueStore {
  private readonly client: DynamoDBDocumentClient;
  private readonly table: string;
  private readonly clock: () => number;
  private readonly indexes: Readonly<Record<IndexName, IndexDefinition>>;

  constructor(options: DynamoKVOptions) {
    if (!options.table) throw new Error('DynamoKV needs a table name');
    this.table = options.table;
    this.client = DynamoDBDocumentClient.from(options.client ?? new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
    this.clock = options.clock ?? Date.now;
    this.indexes = options.indexes ?? LEDGER_INDEXES;
  }

  private async send<T>(command: object): Promise<T> {
    try { return await this.client.send(command as never) as T; }
    catch (error) { throw storageError(error); }
  }

  async get(key: Key): Promise<Item | undefined> {
    const { Item: item } = await this.send<{ Item?: Item }>(new GetCommand({ TableName: this.table, Key: checkKey(key), ConsistentRead: true }));
    return item && !isExpired(item, nowSeconds(this.clock)) ? item : undefined;
  }

  async put(item: Item, condition?: Condition): Promise<void> {
    const op = checkOp({ put: item, when: condition }) as { put: Item; when?: Condition };
    await this.send(new PutCommand({ TableName: this.table, Item: op.put, ...new Expressions().params(op.when) }));
  }

  async update(key: Key, changes: Changes, condition?: Condition): Promise<Item> {
    const op = checkOp({ update: key, changes, when: condition }) as { update: Key; changes: Changes; when?: Condition };
    const expressions = new Expressions();
    const UpdateExpression = expressions.update(op.changes);
    const { Attributes } = await this.send<{ Attributes: Item }>(new UpdateCommand({ TableName: this.table, Key: op.update, UpdateExpression, ReturnValues: 'ALL_NEW', ...expressions.params(op.when) }));
    return Attributes;
  }

  async delete(key: Key, condition?: Condition): Promise<void> {
    const op = checkOp({ delete: key, when: condition }) as { delete: Key; when?: Condition };
    await this.send(new DeleteCommand({ TableName: this.table, Key: op.delete, ...new Expressions().params(op.when) }));
  }

  async transact(ops: readonly WriteOp[]): Promise<void> {
    const TransactItems = checkTransaction(ops).map(op => {
      const expressions = new Expressions();
      const TableName = this.table;
      if ('put' in op) return { Put: { TableName, Item: op.put, ...expressions.params(op.when) } };
      if ('update' in op) { const UpdateExpression = expressions.update(op.changes); return { Update: { TableName, Key: op.update, UpdateExpression, ...expressions.params(op.when) } }; }
      if ('delete' in op) return { Delete: { TableName, Key: op.delete, ...expressions.params(op.when) } };
      return { ConditionCheck: { TableName, Key: op.check, ...expressions.params(op.when) } };
    });
    // The SDK sets a ClientRequestToken and keeps it across its own retries, so a retry after a lost response is
    // answered from the first attempt; TransactionInProgress (the first attempt still running) maps to its own error.
    await this.send(new TransactWriteCommand({ TransactItems: TransactItems as NonNullable<TransactWriteCommandInput['TransactItems']> }));
  }

  /** Expired items stay hidden, as in queries; eventually consistent, as the sweep needs no more. */
  async scan(input: Scan): Promise<Page> {
    const scan = checkScan(input);
    const hideExpired: Condition = { op: 'or', all: [{ op: 'not_exists', attr: TTL_ATTRIBUTE }, { op: 'gt', attr: TTL_ATTRIBUTE, value: nowSeconds(this.clock) }] };
    const params = new Expressions().params({ op: 'and', all: [hideExpired, scan.filter] }, 'FilterExpression');
    const result = await this.send<{ Items?: Item[]; LastEvaluatedKey?: StartKey }>(new ScanCommand({
      TableName: this.table, Limit: scan.limit, ConsistentRead: false, ...(scan.after ? { ExclusiveStartKey: scan.after } : {}), ...params,
    }));
    return result.LastEvaluatedKey ? { items: result.Items ?? [], next: result.LastEvaluatedKey } : { items: result.Items ?? [] };
  }

  async query(input: Query): Promise<Page> {
    const query = checkQuery(input, this.indexes);
    const index = query.index ? this.indexes[query.index] : undefined;
    const expressions = new Expressions();
    let keyCondition = `${expressions.name(index?.pk ?? 'pk')} = ${expressions.value(query.pk)}`;
    if (query.sk) {
      const sk = expressions.name(index?.sk ?? 'sk');
      const [op, bound] = Object.entries(query.sk)[0]! as [string, string | [string, string]];
      if (op === 'prefix') keyCondition += ` AND begins_with(${sk}, ${expressions.value(bound)})`;
      else if (op === 'between') keyCondition += ` AND ${sk} BETWEEN ${expressions.value(bound[0])} AND ${expressions.value(bound[1])}`;
      else keyCondition += ` AND ${sk} ${COMPARATORS[op as keyof typeof COMPARATORS]} ${expressions.value(bound)}`;
    }
    // Expired items stay hidden wherever `ttl` is readable: the base table and indexes that project it.
    const hideExpired: Condition | undefined = !index || projects(index, TTL_ATTRIBUTE)
      ? { op: 'or', all: [{ op: 'not_exists', attr: TTL_ATTRIBUTE }, { op: 'gt', attr: TTL_ATTRIBUTE, value: nowSeconds(this.clock) }] } : undefined;
    const filter = [hideExpired, query.filter].filter((condition): condition is Condition => condition !== undefined);
    const params = expressions.params(filter.length ? { op: 'and', all: filter } : undefined, 'FilterExpression');
    const result = await this.send<{ Items?: Item[]; LastEvaluatedKey?: StartKey }>(new QueryCommand({
      TableName: this.table, ...(query.index ? { IndexName: query.index } : {}), KeyConditionExpression: keyCondition,
      ScanIndexForward: query.order !== 'desc', Limit: query.limit, ConsistentRead: query.consistent,
      ...(query.after ? { ExclusiveStartKey: query.after } : {}), ...params,
    }));
    return result.LastEvaluatedKey ? { items: result.Items ?? [], next: result.LastEvaluatedKey } : { items: result.Items ?? [] };
  }
}
