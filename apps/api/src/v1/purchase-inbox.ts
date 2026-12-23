import type { z } from 'zod';
import { todayInRome } from '@openfatture/domain';
import type { Item } from '@openfatture/storage';
import { MAX_EVIDENCE_BYTES } from '../artifacts.js';
import {
  booksQuery, classificationQuery, currentPurchaseReviews, InvalidCursorError, keys, type CursorCodec, type TenantScope,
} from '../repo/index.js';
import { lookupFor, supplierLookup, type SupplierLookup } from '../repo/purchase-index.js';
import { receivedId } from '../repo/sdi-direct.js';
import { damaged } from './collections-balance.js';
import type { Locale } from './errors/catalog.js';
import { inspectSource, schemaSelection } from './invoice-files.js';
import { approvedPurchase, classificationPage } from './purchase-classification.js';
import { inboxPage, type inboxFile, type inboxPaging, type InboxDocument, type InboxSearch } from './purchase-inbox-schema.js';
import { checkedDelivery, partBytes, type PurchasePorts } from './purchases-files.js';
import { review, type Decision, type StoredDelivery } from './purchases-schema.js';

type File = z.output<typeof inboxFile>;
type Input = { scope: TenantScope; ports: PurchasePorts; codec: CursorCodec; locale: Locale; search: InboxSearch };
type Prepared = { file: StoredDelivery; lookup?: SupplierLookup };

/** No archive reads on an ordinary search. At most two optional older file inspections per page.
 * Missing, unsupported or truncated originals remain visible as incomplete coverage. */
async function discover({ ports, scope, search, locale }: Input, { file, lookup }: Prepared) {
  if (lookup || !search.inspect_unindexed || file.file.bytes > MAX_EVIDENCE_BYTES || !ports.worker) return lookup;
  const bytes = await partBytes(ports, scope, file, 'original');
  if (!bytes) return;
  const selection = schemaSelection(todayInRome(new Date(file.received_at)), file.livemode ? 'sdi-direct' : 'sandbox', 'FPR12', ports.now, locale);
  const result = await inspectSource(ports.worker, { xml_base64: bytes.toString('base64') }, selection);
  return lookupFor(file.sha256, result.inspection);
}

async function accepted({ ports, scope, codec }: Input, file: StoredDelivery, decision: Decision) {
  if (!decision.purchase || decision.state !== 'approved' || !decision.body_index) throw damaged();
  const repo = ports.storage.repository;
  const source = await approvedPurchase(repo, scope, decision.purchase);
  if (source.body_index !== decision.body_index || source.received_invoice !== file.id || source.sdi_id !== file.sdi_id ||
      source.sha256 !== file.sha256 || source.metadata_sha256 !== file.metadata?.sha256 || source.review !== decision.id) throw damaged();
  const page = await repo.list(codec, { binding: { list: 'purchase_category', scope, filters: { id: source.id } },
    query: classificationQuery(scope, source.id), consistent: true, limit: 1 });
  const [current] = await classificationPage(repo, scope, source, page.items);
  return { source, current };
}

async function describe(input: Input, prepared: Prepared): Promise<File> {
  const { scope, codec, ports } = input;
  const { file } = prepared;
  const [info, reviews] = await Promise.all([
    discover(input, prepared),
    ports.storage.repository.list(codec, { binding: { list: 'inbox_body', scope, filters: { id: file.id } },
      query: currentPurchaseReviews(scope, file.id), consistent: true, limit: 51 }),
  ]);
  if (reviews.has_more) throw damaged();
  const decisions = new Map<number, Decision>();
  let known: number | undefined;
  for (const raw of reviews.items) {
    const result = review.safeParse(raw);
    if (!result.success) throw damaged();
    const row = result.data;
    const index = row.body_index;
    if (row.received_invoice !== file.id || row.sha256 !== file.sha256 || row.livemode !== file.livemode ||
      (row.state === 'approved') !== !!row.purchase || raw.sk !== keys.purchaseReview(scope, file.id, index).sk ||
      decisions.has(index)) throw damaged();
    decisions.set(index, row);
    if (index && raw.document_count !== undefined) {
      const n = raw.document_count;
      if (typeof n !== 'number' || !Number.isInteger(n) || n < index || n > 50 || (known !== undefined && n !== known)) throw damaged();
      known = n;
    }
  }
  if (known && info && info.documents.length !== known) throw damaged();
  const bodyCount = info?.body_count ?? known ?? null;
  const count = info?.documents.length ?? known ?? Math.max(0, ...decisions.keys());
  const indices = Array.from({ length: count }, (_, index) => index + 1);
  if (!count || (decisions.has(0) && decisions.get(0)?.state !== 'pending')) indices.unshift(0);
  if ([...decisions.keys()].some(index => index > count)) throw damaged();
  let supplier = info?.supplier ?? null;
  const documents: InboxDocument[] = [];
  for (let start = 0; start < indices.length; start += 4) {
    const rows = await Promise.all(indices.slice(start, start + 4).map(async index => {
      const decision = decisions.get(index);
      const posted = decision?.purchase ? await accepted(input, file, decision) : undefined;
      const body = posted?.source ?? info?.documents[index - 1];
      if (posted) {
        const { name, vat_country, vat_number } = posted.source.supplier;
        const indexed = info?.documents[index - 1];
        if ((supplier && (supplier.vat_number !== vat_number || supplier.vat_country !== vat_country || supplier.name !== name)) ||
          (indexed && (indexed.number !== posted.source.number || indexed.date !== posted.source.date ||
          indexed.document_type !== posted.source.document_type || indexed.currency !== posted.source.currency ||
          indexed.document_total !== posted.source.document_total))) throw damaged();
        supplier ??= { name, vat_country, vat_number };
      }
      const current = posted?.current;
      return {
        body_index: index, number: body?.number ?? null, date: body?.date ?? null,
        document_type: body?.document_type ?? null, document_total: body?.document_total ?? null, currency: body?.currency ?? null,
        state: decision?.state ?? 'pending', reason: decision?.reason ?? null,
        review_version: decision?.version ?? 0, review: decision?.id ?? null,
        purchase: decision?.purchase ?? null, category: current?.category ?? null,
        classification_version: current?.version ?? 0, classification_reopened: current?.action === 'reopen',
      };
    }));
    documents.push(...rows);
  }
  return {
    received_invoice: file.id, sdi_id: file.sdi_id, file_name: file.file_name, received_at: file.received_at,
    sha256: file.sha256, metadata_present: !!file.metadata, supplier, body_count: bodyCount,
    incomplete: !supplier?.vat_number || !supplier.name || !bodyCount || bodyCount > count || documents.some(row => !row.date || !row.number),
    documents,
  };
}

const fold = (value: string | null | undefined) => value?.trim().normalize('NFC').toLocaleUpperCase('it-IT') ?? '';
function matches(row: InboxDocument, search: InboxSearch) {
  return (!search.number || fold(search.number) === fold(row.number)) &&
    (!search.from || !!row.date && row.date >= search.from) &&
    (!search.through || !!row.date && row.date <= search.through) &&
    (!search.state || row.state === search.state) && (!search.purchase || row.purchase === search.purchase) &&
    (!search.category || !!row.purchase && search.category === (row.classification_reopened ? 'reopened' : row.category ?? 'unclassified'));
}
function result(scope: TenantScope, files: File[], search: InboxSearch, cursor: string | null) {
  const page = { pending: 0, held: 0, approved: 0, excluded: 0, unclassified: 0, reopened: 0,
    missing_metadata: 0, incomplete_files: 0, files_examined: files.length };
  const data: File[] = [];
  for (const file of files) {
    if (!file.metadata_present) page.missing_metadata++;
    if (file.incomplete) page.incomplete_files++;
    for (const row of file.documents) {
      page[row.state]++;
      if (row.classification_reopened) page.reopened++;
      else if (row.state === 'approved' && !row.category) page.unclassified++;
    }
    const party = file.supplier;
    const query = fold(search.supplier);
    if (query && !fold(party?.name).includes(query) && query !== fold(party?.vat_number) &&
      query !== fold(party?.vat_country) + fold(party?.vat_number)) continue;
    const documents = file.documents.filter(row => matches(row, search));
    if (documents.length) data.push({ ...file, documents });
  }
  return inboxPage.parse({ object: 'purchase_inbox', company: scope.company, livemode: scope.mode === 'live',
    page, data, has_more: !!cursor, next_cursor: cursor });
}

function prepare(scope: TenantScope, item: Item): Prepared {
  if (typeof item.id !== 'string' || item.sk !== keys.entity(scope, 'RIN', item.id).sk) throw damaged();
  const file = checkedDelivery(scope, item.id, item);
  if (item.lookup === undefined) return { file };
  const summary = supplierLookup.safeParse(item.lookup);
  if (!summary.success || summary.data.source_sha256 !== file.sha256) throw damaged();
  return { file, lookup: summary.data };
}

/** Strong primary reads. ID order is stable, not chronological. Count files before body filtering and never
 * cut a multi-body source in half. The next cursor is tied to every filter, company and mode. */
export async function searchInbox(ports: PurchasePorts, scope: TenantScope, search: InboxSearch, paging: z.output<typeof inboxPaging>,
  locale: Locale, operation: 'search' | 'summary' = 'search') {
  const codec = await ports.storage.cursors();
  const repo = ports.storage.repository;
  const query = booksQuery(scope, 'RIN');
  const binding = { list: operation === 'summary' ? 'purchase_inbox_summary' : 'purchase_inbox', scope, filters: search };
  const input = { scope, ports, codec, locale, search };
  const fileMatch = (raw: Item) => (!search.sha256 || search.sha256 === raw.sha256) &&
    (!search.sdi_id || search.sdi_id === raw.sdi_id) && (!search.received_invoice || search.received_invoice === raw.id) &&
    (search.missing_metadata === undefined || search.missing_metadata === !raw.metadata);
  const id = search.received_invoice ?? (search.sdi_id && receivedId(search.sdi_id, scope.mode === 'test' ? scope.company : undefined));
  if (id) {
    if (paging.cursor !== undefined) throw new InvalidCursorError();
    const item = await repo.entity(scope, 'RIN', id);
    return result(scope, item && fileMatch(item) ? [await describe(input, prepare(scope, item))] : [], search, null);
  }
  const sources = await repo.list(codec, { query, binding, consistent: true, keep: fileMatch, ...paging });
  const window: Prepared[] = [];
  let budget = 100;
  let next = sources.next_cursor;
  for (const item of sources.items) {
    const current = prepare(scope, item);
    const charge = current.lookup?.documents.length ?? 50;
    if (charge > budget) {
      next = codec.encode(binding, { ...keys.entity(scope, 'RIN', window.at(-1)!.file.id) }, query);
      break;
    }
    budget -= charge;
    window.push(current);
  }
  const files: File[] = [];
  for (let i = 0; i < window.length; i += 4) {
    files.push(...await Promise.all(window.slice(i, i + 4).map(row => describe(input, row))));
  }
  return result(scope, files, search, next);
}
