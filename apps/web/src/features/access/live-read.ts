import type { components } from '@/api/v1-schema';

type Schema = components['schemas'];
export const PAGE_SIZE = 10;

/** The list endpoint can return customer names, and file names can contain tax IDs.
 * Validate the requested view and project only the fields needed to reconcile a document. */
export function statusSummary(page: Schema['InvoiceList'], reference: string) {
  if (!reference || page.object !== 'list' || page.has_more !== false || page.next_cursor !== null
    || !Array.isArray(page.data) || page.data.length > 1) throw new Error('unexpected_invoice_list');
  if (!page.data.length) return null;
  const row = page.data[0]!;
  if (row.object !== 'invoice' || row.livemode !== true || row.client_reference_id !== reference
    || !['not_issued', 'pending', 'issued', 'contested'].includes(row.fiscal_issuance)
    || typeof row.status !== 'string' || typeof row.document_type !== 'string'
    || !(row.number === null || typeof row.number === 'string') || typeof row.date !== 'string'
    || typeof row.totals.document_total !== 'string' || !/^-?\d+\.\d{2}$/.test(row.totals.document_total)
    || (row.sdi?.sdi_id != null && typeof row.sdi.sdi_id !== 'string')) throw new Error('unexpected_invoice');
  return {
    type: row.document_type, number: row.number, date: row.date, total: row.totals.document_total,
    status: row.status, issuance: row.fiscal_issuance, sdiId: row.sdi?.sdi_id,
    review: row.sdi?.operator_alarm || row.sdi?.phase === 'reconciling' || row.fiscal_issuance === 'contested'
      || row.status === 'rejected' || row.status === 'transmission_failed',
    exported: !!row.exported_at,
  };
}

export function receivedPage(page: Schema['ReceivedInvoiceList'], cursors: string[]) {
  const next = page.next_cursor;
  if (page.object !== 'list' || !Array.isArray(page.data) || page.data.length > PAGE_SIZE
    || (page.has_more === true ? !next || typeof next !== 'string' || cursors.includes(next)
      : page.has_more !== false || next !== null)) throw new Error('unexpected_inbox');
  const files = page.data.map(row => {
    if (row.object !== 'received_invoice' || row.livemode !== true || typeof row.sdi_id !== 'string' || !row.sdi_id
      || typeof row.received_at !== 'string' || !Number.isFinite(Date.parse(row.received_at))) throw new Error('unexpected_file');
    return { sdiId: row.sdi_id, received: row.received_at };
  });
  return { files, cursors, next };
}
