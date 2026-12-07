/**
 * DynamoDB expression text, built with placeholders so attribute names and values never enter it. The port renders
 * every condition and update with this builder to check DynamoDB's expression limits (4 KB, 300 operators), so the
 * memory store refuses exactly what DynamoDB would; `DynamoKV` sends what it renders.
 */
import type { Changes, Condition } from './port.js';

export const COMPARATORS = { eq: '=', ne: '<>', lt: '<', le: '<=', gt: '>', ge: '>=' } as const;
export const MAX_EXPRESSION_LENGTH = 4096;
export const MAX_EXPRESSION_OPERATORS = 300;

/** Operators and functions DynamoDB counts: every comparison or function, every AND/OR join and every NOT. */
export function operatorCount(condition: Condition): number {
  switch (condition.op) {
    case 'and': case 'or': return condition.all.reduce((sum, inner) => sum + operatorCount(inner), condition.all.length - 1);
    case 'not': return 1 + operatorCount(condition.condition);
    default: return 1;
  }
}

/** Builds one request's expressions with placeholders. */
export class Expressions {
  private readonly names: Record<string, string> = {};
  private readonly values: Record<string, unknown> = {};
  name(attribute: string) {
    const found = Object.entries(this.names).find(([, name]) => name === attribute);
    if (found) return found[0];
    const placeholder = `#n${Object.keys(this.names).length}`;
    this.names[placeholder] = attribute;
    return placeholder;
  }
  value(value: unknown) {
    const placeholder = `:v${Object.keys(this.values).length}`;
    this.values[placeholder] = value;
    return placeholder;
  }
  condition(condition: Condition): string {
    switch (condition.op) {
      case 'exists': return `attribute_exists(${this.name(condition.attr)})`;
      case 'not_exists': return `attribute_not_exists(${this.name(condition.attr)})`;
      case 'begins_with': return `begins_with(${this.name(condition.attr)}, ${this.value(condition.value)})`;
      // DynamoDB refuses redundant parentheses, so a single operand is not wrapped.
      case 'and': case 'or': return condition.all.length === 1 ? this.condition(condition.all[0]!) : `(${condition.all.map(inner => this.condition(inner)).join(condition.op === 'and' ? ' AND ' : ' OR ')})`;
      case 'not': return `(NOT ${this.condition(condition.condition)})`;
      default: return `${this.name(condition.attr)} ${COMPARATORS[condition.op]} ${this.value(condition.value)}`;
    }
  }
  update(changes: Changes): string {
    const set = Object.entries(changes.set ?? {}).map(([name, value]) => `${this.name(name)} = ${this.value(value)}`);
    const remove = (changes.remove ?? []).map(name => this.name(name));
    const add = Object.entries(changes.add ?? {}).map(([name, value]) => `${this.name(name)} ${this.value(value)}`);
    return [set.length ? `SET ${set.join(', ')}` : '', remove.length ? `REMOVE ${remove.join(', ')}` : '', add.length ? `ADD ${add.join(', ')}` : ''].filter(Boolean).join(' ');
  }
  /** `ConditionExpression` (when given) and the placeholder maps (only when non-empty, as DynamoDB requires). */
  params(condition?: Condition, field = 'ConditionExpression') {
    const expression = condition ? { [field]: this.condition(condition) } : {};
    return {
      ...expression,
      ...(Object.keys(this.names).length ? { ExpressionAttributeNames: { ...this.names } } : {}),
      ...(Object.keys(this.values).length ? { ExpressionAttributeValues: { ...this.values } } : {}),
    };
  }
}
