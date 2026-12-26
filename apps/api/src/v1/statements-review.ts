import type { Item } from '@openfatture/storage';
import { keys, statementActivityQuery, type Storage, type TenantScope } from '../repo/index.js';
import { canonical } from './canonical.js';
import { cents, damaged } from './collections-balance.js';
import { sha256 } from './invoice-files.js';
import { adjustment, adjustmentInput, type Adjustment, type PaymentReview } from './statement-matching-schema.js';
import { movementId, statementVersion, type Movement } from './statements-schema.js';
import { conflict } from './statements-store.js';

export function checkedEntry(scope: TenantScope, raw: Item) {
  const row = adjustment.parse(raw);
  const { record_sha256, ...rest } = row;
  const request = adjustmentInput.parse(row.request);
  if (raw.sk !== keys.statementEntry(scope, row.movement, row.version).sk || row.company !== scope.company ||
      row.livemode !== (scope.mode === 'live') || sha256(canonical(rest)) !== record_sha256 ||
      row.version !== request.version + 1 || (row.version === 1) !== (row.previous_sha256 === null) ||
      cents(row.matched_after) < 0n) throw damaged();
  if (request.payment) {
    if (!row.document || !row.amount || !row.payment_matched_after || !row.payment_version ||
        (row.payment_version === 1) !== (row.payment_previous_sha256 === null) || cents(row.payment_matched_after) < 0n ||
        (request.action === 'allocate' && row.amount !== request.amount)) throw damaged();
  } else if (row.amount || row.document || row.payment_version || row.payment_previous_sha256 || row.payment_matched_after ||
      cents(row.matched_after) !== 0n) throw damaged();
  return row;
}
export async function at(storage: Storage, scope: TenantScope, id: string, version: number) {
  const raw = await storage.repository.read(scope, keys.statementEntry(scope, id, version));
  return raw ? checkedEntry(scope, raw) : undefined;
}
async function fromPayment(storage: Storage, scope: TenantScope, raw: Item, id: string) {
  const version = statementVersion.positive().parse(raw.payment_version);
  if (raw.sk !== keys.statementByPayment(scope, id, version).sk) throw damaged();
  const row = await at(storage, scope, movementId.parse(raw.movement), statementVersion.positive().parse(raw.version));
  if (!row || row.request.payment !== id || row.payment_version !== version || row.record_sha256 !== raw.record_sha256) throw damaged();
  return row;
}
function follows(head: Movement | PaymentReview, row: Adjustment, version: number, digest: string | null) {
  const expected = 'payment' in head
    ? row.request.payment === head.payment.id && row.document === head.payment.document && row.payment_version === version
    : row.movement === head.id && row.version === version;
  if (!expected || digest !== row.record_sha256) throw damaged();
  if (version === head.version && head.matched !== ('payment' in head ? row.payment_matched_after : row.matched_after)) throw damaged();
  return 'payment' in head ? row.payment_previous_sha256 : row.previous_sha256;
}
export async function verifyHead(storage: Storage, scope: TenantScope, head: Movement | PaymentReview) {
  if (!head.version) return;
  const raw = 'payment' in head
    ? await storage.repository.read(scope, keys.statementByPayment(scope, head.payment.id, head.version))
    : await storage.repository.read(scope, keys.statementEntry(scope, head.id, head.version));
  if (!raw) throw damaged();
  const row = 'payment' in head ? await fromPayment(storage, scope, raw, head.payment.id) : checkedEntry(scope, raw);
  follows(head, row, head.version, head.previous_sha256);
}

export async function activity(storage: Storage, scope: TenantScope, head: Movement | PaymentReview,
  query: { cursor?: string; limit: number }) {
  const cash = 'payment' in head;
  const id = cash ? head.payment.id : head.id;
  const page = await storage.repository.list(await storage.cursors(), {
    binding: { list: cash ? 'statement_by_payment' : 'statement_by_movement', scope, filters: { id, review: head.review_sha256 } },
    query: statementActivityQuery(scope, cash ? 'payment' : 'movement', id), consistent: true,
    limit: Math.min(query.limit, 20), ...(query.cursor && { cursor: query.cursor }),
  });
  const data = await Promise.all(page.items.map(row => cash ? fromPayment(storage, scope, row, id) : checkedEntry(scope, row)));
  if (!query.cursor && (data[0]?.record_sha256 ?? null) !== head.previous_sha256) throw conflict();
  if (!data.length) {
    if (query.cursor || page.has_more || head.version) throw damaged();
  } else {
    let digest: string | null = data[0]!.record_sha256;
    let version = cash ? data[0]!.payment_version! : data[0]!.version;
    if (query.cursor ? version >= head.version : version !== head.version) throw damaged();
    for (const row of data) digest = follows(head, row, version--, digest);
    if (page.has_more !== !!digest || page.has_more !== (version > 0)) throw damaged();
  }
  return { data, next_cursor: page.next_cursor, has_more: page.has_more };
}
