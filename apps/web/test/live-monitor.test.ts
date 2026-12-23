import { describe, expect, it } from 'vitest';
import type { components } from '../src/api/v1-schema';
import { monitorRights, type Me, type Membership } from '../src/features/access/rights';
import { receivedPage, statusSummary } from '../src/features/access/live-read';

const member: Membership = { account: 'acct_example', id: 'cmp_example', display_name: 'Example',
  sandbox_only: false, role: 'member', live_status: 'active' };
const me: Me = { object: 'me', user: { subject: 'synthetic' }, credential: { type: 'session' }, locale: 'it',
  memberships: { companies: [member], accounts: [] } };

describe('hosted live monitor', () => {
  it('keeps company-role reads separate from the scoped employee presets', () => {
    for (const role of ['owner', 'admin', 'member', 'approver', 'viewer', 'accountant'] as const) {
      expect(monitorRights(me, { ...member, role })).toEqual({ outgoing: true, incoming: true });
    }
    for (const grant of ['invoices:read', 'invoices:write', 'invoices:issue'] as const) {
      expect(monitorRights(me, { ...member, scopes: [grant] })).toEqual({ outgoing: true, incoming: false });
    }
    expect(monitorRights(me, { ...member, scopes: ['received_invoices:read'] })).toEqual({ outgoing: false, incoming: true });
    expect(monitorRights(me, { ...member, scopes: ['invoices:send'] })).toBeUndefined();
    expect(monitorRights(me, { ...member, scopes: [] })).toBeUndefined();
  });

  it('fails closed outside a known user session and a non-sandbox membership', () => {
    expect(monitorRights({ ...me, credential: { type: 'api_key' } }, member)).toBeUndefined();
    expect(monitorRights({ ...me, user: null }, member)).toBeUndefined();
    expect(monitorRights(me, { ...member, sandbox_only: true })).toBeUndefined();
    expect(monitorRights(me, { ...member, role: 'unknown' as Membership['role'] })).toBeUndefined();
    expect(monitorRights(me, { ...member, role: 'viewer', scopes: ['invoices:write'] })).toBeUndefined();
  });
});

const invoice: components['schemas']['InvoiceListItem'] = {
  id: 'inv_synthetic', object: 'invoice', livemode: true, document_type: 'TD01', number: '7/DEMO',
  date: '2026-12-01', created: '2026-12-01T10:00:00Z', finalized_at: null, exported_at: null, series: 'DEMO',
  type: 'invoice', revision: 1, version: 1, updated: '2026-12-01T10:00:00Z', client_reference_id: 'sale-A', customer_name: 'Hidden', customer: 'cus_hidden',
  status: 'not_delivered', fiscal_issuance: 'issued',
  sdi: { phase: null, operator_alarm: false, sdi_id: '12345', best_attempt: 1, available_at: null, delivered_at: null },
  totals: { amount_payable: '1.22', document_total: '1.22', revenue_effect: '1.22' },
};
const files: components['schemas']['ReceivedInvoiceList'] = { object: 'list', has_more: true, next_cursor: 'cursor-A', data: [
  { id: 'rin_synthetic', object: 'received_invoice', livemode: true, file_name: 'Hidden.xml', sha256: 'digest',
    received_at: '2026-12-12T10:00:00Z', sdi_id: '0012345' },
] };
const invoices: components['schemas']['InvoiceList'] = { object: 'list', has_more: false, next_cursor: null, data: [invoice] };
describe('live summaries', () => {
  it('preserves issuance independently from customer delivery, discarding customer and payment details', () => {
    expect(statusSummary(invoices, 'sale-A')).toEqual({
      type: 'TD01', date: invoice.date, number: '7/DEMO', total: '1.22', status: 'not_delivered',
      issuance: 'issued', sdiId: '12345', review: false, exported: false,
    });
    expect(statusSummary({ ...invoices, data: [] }, 'sale-A')).toBeNull();
    expect(statusSummary({ ...invoices, data: [{ ...invoice, status: 'submitting', fiscal_issuance: 'pending',
      sdi: { ...invoice.sdi!, phase: 'reconciling' }, exported_at: invoice.created }] }, 'sale-A'))
      .toMatchObject({ review: true, exported: true, issuance: 'pending' });
  });
  it('rejects ambiguous, mismatched and test responses', () => {
    expect(() => statusSummary(invoices, 'Sale-A')).toThrow();
    expect(() => statusSummary({ ...invoices, data: [invoice, invoice] }, 'sale-A')).toThrow();
    expect(() => statusSummary({ ...invoices, has_more: true }, 'sale-A')).toThrow();
    expect(() => statusSummary({ ...invoices, data: [{ ...invoice, livemode: false }] }, 'sale-A')).toThrow();
  });
  it('keeps only receipt identifiers, timestamps and valid cursor history', () => {
    expect(receivedPage(files, [])).toEqual({ files: [{ sdiId: '0012345', received: '2026-12-12T10:00:00Z' }],
      next: 'cursor-A', cursors: [] });
    expect(() => receivedPage(files, ['cursor-A'])).toThrow();
    expect(() => receivedPage({ ...files, next_cursor: null }, [])).toThrow();
    expect(() => receivedPage({ ...files, data: [{ ...files.data[0]!, received_at: 'invalid' }] }, [])).toThrow();
    expect(() => receivedPage({ ...files, data: [{ ...files.data[0]!, livemode: false as true }] }, [])).toThrow();
  });
});
