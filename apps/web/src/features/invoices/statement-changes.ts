import { unwrap } from '@/api/v1-client';
import { canonical } from '@/lib/checksum';
import { inspectJournal, inspectSaved, type Checkpoint } from './statement-balances';
import type { StatementContext, Operator } from './statement-context';
import { allowance, inspectPayment, units, type Adjustment, type Candidate, type Entry } from './statement-matching';
import { changed, inspectMovement, type Movement } from './statement-model';

export type Work = { ctx: StatementContext; who: Operator; row: Movement };
export type Selection = { allocation: Candidate } | { release: Entry };
export type Link = Awaited<ReturnType<typeof reviewPayment>>;
export type Decision = { input: Adjustment; link?: Link };

export async function movementJournal({ ctx, row }: Work, signal: AbortSignal, from?: Checkpoint, limit = 5) {
  const page = await unwrap(ctx.api.GET('/v1/statement_movements/{id}/adjustments', {
    params: { path: { id: row.id }, query: { cursor: from?.cursor, limit } }, signal,
  }));
  await inspectMovement(page.movement, ctx.company, ctx.live);
  if (page.movement.review_sha256 !== row.review_sha256) throw changed();
  return { entries: page.data, next: await inspectJournal(row, page, from) };
}

export async function reviewPayment(work: Work, selected: Selection, signal: AbortSignal) {
  const { ctx, row } = work;
  const allocation = 'allocation' in selected ? selected.allocation : undefined;
  const release = 'release' in selected ? selected.release : undefined;
  const id = allocation?.payment.id ?? release?.request.payment;
  if (!id) throw changed();
  const data = await unwrap(ctx.api.GET('/v1/payments/{id}/reconciliation', {
    params: { path: { id }, query: { limit: 1 } }, signal,
  }));
  const header = await inspectPayment(data, ctx, id);
  await inspectJournal(header, data);
  const ceiling = allowance(row, header);
  if ((allocation && (!units(ceiling) || allocation.review_sha256 !== header.review_sha256)) ||
      (release && (release.movement !== row.id || release.version > row.version || release.request.action !== 'allocate' ||
        release.document !== header.payment.document || !release.amount ||
        units(release.amount) > units(row.matched) || units(release.amount) > units(header.matched)))) throw changed();
  const item = await unwrap(ctx.api.GET('/v1/open_items/{id}', { params: { path: { id: header.payment.document } }, signal }));
  if (item.id !== header.payment.document || item.company !== ctx.company || item.livemode !== ctx.live || item.side !== header.payment.side ||
      item.object !== 'open_item' || item.currency !== 'EUR' || !item.number || !item.counterparty || !item.balance_token) throw changed();
  return { header, item, ceiling, selected, release };
}

/** A decision is bound to the exact movement, payment, document, operator and permissions shown to the reviewer. */
export async function saveDecision(work: Work, decision: Decision, signal: AbortSignal) {
  const { ctx, who, row } = work;
  const { link, input } = decision;
  if (!ctx.matchStatements || input.version !== row.version || input.review_sha256 !== row.review_sha256 ||
      (input.action === 'allocate' || input.action === 'release') !== !!link ||
      (link && (input.payment !== link.header.payment.id || input.payment_review_sha256 !== link.header.review_sha256 ||
        (input.action === 'allocate' ? !input.amount || units(input.amount) <= 0n || units(input.amount) > units(link.ceiling)
          : !link.release || input.releases !== link.release.version)))) throw changed();
  await ctx.operator(signal, who);
  const [, fresh] = await Promise.all([
    movementJournal(work, signal, undefined, 1),
    link && reviewPayment(work, link.selected, signal),
  ]);
  if (link && (fresh?.header.review_sha256 !== link.header.review_sha256 || canonical(fresh.item) !== canonical(link.item))) throw changed();
  await ctx.operator(signal, who);
  if (signal.aborted) throw changed();
  const saved = await unwrap(ctx.api.POST('/v1/statement_movements/{id}/adjustments', {
    params: { path: { id: row.id } }, body: input, signal,
  }));
  await inspectSaved(saved, row, who.subject, input, link?.header, link?.release);
  return saved;
}
