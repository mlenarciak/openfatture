import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';
import { checksum } from '@/lib/checksum';
import type { Invoice } from './model';

export type Quote = components['schemas']['Quote'];
export type QuoteList = components['schemas']['QuoteList'];
export type Prepare = components['schemas']['QuoteCreateRequest'];
export type Decision = components['schemas']['QuoteDecisionRequest'];
export type Convert = components['schemas']['QuoteDraftRequest'];
export const states = ['open', 'accepted', 'converted', 'declined', 'withdrawn', 'expired'] as const;
export const outcomes = ['accept', 'decline', 'withdraw'] as const;
export const channels = ['email', 'signed_form', 'portal', 'other'] as const;
export const validReference = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$/.test(value);
export const validQuoteId = (id: string) => /^qte_[0-9A-HJKMNP-TV-Z]{26}$/.test(id);
export const invalid = () => new LocalizedError('quote.invalid');
const validInvoice = (value: string) => /^inv_[0-9A-HJKMNP-TV-Z]{26}$/.test(value);
const hex = (value: string) => /^[0-9a-f]{64}$/.test(value);

type Scope = { company: string; live: boolean };
function header(item: Pick<Quote, 'object' | 'company' | 'livemode' | 'id' | 'reference' | 'quote_sha256' | 'status'>, ctx: Scope) {
  if (item.object !== 'quote' || item.company !== ctx.company || item.livemode !== ctx.live ||
      !validQuoteId(item.id) || !validReference(item.reference) || !states.includes(item.status) || !hex(item.quote_sha256)) throw invalid();
}

export function inspectList(value: QuoteList, ctx: Scope, status?: Quote['status'], cursor?: string) {
  if (value.object !== 'list' || new Set(value.data.map(row => row.id)).size !== value.data.length ||
      value.has_more !== !!value.next_cursor || (cursor && value.next_cursor === cursor)) throw invalid();
  for (const row of value.data) {
    header(row, ctx);
    if ((status && row.status !== status) || (row.status === 'converted' ? !row.invoice || !validInvoice(row.invoice) : row.invoice !== null)) throw invalid();
  }
  return value;
}

/** Never offer a decision on a response from another business, mode or source. These digests
 * bind a review and detect inconsistent responses. Authority is always checked by the API. */
export async function inspectQuote(data: Quote, ctx: Scope, id?: string) {
  header(data, ctx);
  const { status, quote_sha256, decision, conversion, ...terms } = data;
  if ((id && data.id !== id) || terms.offer.document_type !== 'TD01' || terms.offer.type !== 'invoice' ||
      !hex(terms.offer.review_hash) || terms.valid_until < terms.offer.date || await checksum(terms) !== quote_sha256) throw invalid();
  if (decision) {
    const { decision_sha256, ...facts } = decision;
    if (facts.quote_sha256 !== quote_sha256 || !hex(facts.evidence_sha256) || await checksum(facts) !== decision_sha256 ||
        facts.occurred_on < terms.offer.date || facts.occurred_on > terms.valid_until ||
        !channels.includes(facts.channel) || !outcomes.includes(facts.action)) throw invalid();
    const expected = { accept: conversion ? 'converted' : 'accepted', decline: 'declined', withdraw: 'withdrawn' };
    if (expected[facts.action] !== status) throw invalid();
  } else if (status !== 'open' && status !== 'expired') throw invalid();
  if (conversion && (!decision || decision.action !== 'accept' || conversion.decision_sha256 !== decision.decision_sha256 ||
      conversion.date < decision.occurred_on || conversion.expected_total !== terms.offer.totals.document_total ||
      !validInvoice(conversion.invoice) || !hex(conversion.draft_review_hash))) throw invalid();
  return data;
}

export function linked(draft: Invoice, source: Quote) {
  const conversion = source.conversion;
  const link = draft.origin_quote;
  if (!link || link.id !== source.id || link.quote_sha256 !== source.quote_sha256 || !conversion ||
      draft.id !== conversion.invoice || draft.livemode !== source.livemode || link.draft_review_hash !== conversion.draft_review_hash) throw invalid();
  return draft;
}
