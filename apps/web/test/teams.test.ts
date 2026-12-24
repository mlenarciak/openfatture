import { describe, expect, it } from 'vitest';
import { DRAFT_SCOPES, EMPLOYEE_SCOPES } from '@openfatture/domain/access';
import { rightsFor } from '../src/features/access/rights';
import { nextSort, ordered } from '../src/features/documents/document-table';

describe('workspace rights', () => {
  it('shows the test profile editor only to administrators and legacy members', () => {
    expect(rightsFor({ role: 'owner' })).toMatchObject({ manages: true, owner: true, editProfile: true });
    expect(rightsFor({ role: 'admin' })).toMatchObject({ manages: true, owner: false, editProfile: true });
    expect(rightsFor({ role: 'member' })).toMatchObject({ manages: false, editProfile: true });
    expect(rightsFor({ role: 'member', scopes: [...EMPLOYEE_SCOPES] })).toMatchObject({ manages: false, editProfile: false });
    expect(rightsFor({ role: 'approver' })).toMatchObject({ editProfile: false, editCustomers: true, draft: true, issue: true, send: true });
  });
  it('preserves independent invoice capabilities and implied reads', () => {
    expect(rightsFor({ role: 'member', scopes: [...DRAFT_SCOPES] })).toMatchObject({
      invoices: true, draft: true, issue: false, send: false, customers: true, products: true, editCustomers: false, editProducts: false,
    });
    expect(rightsFor({ role: 'member', scopes: ['invoices:issue'] })).toMatchObject({ invoices: true, issue: true, draft: false, send: false });
    expect(rightsFor({ role: 'member', scopes: ['invoices:send'] })).toMatchObject({ invoices: false, issue: false, draft: false, send: true });
    expect(rightsFor({ role: 'member', scopes: ['products:write'] })).toMatchObject({ products: true, editProducts: true, invoices: false, customers: false, profile: false });
  });
  it('allows follow-up only with both invoice read access and the independent review permission', () => {
    expect(rightsFor({ role: 'member', scopes: ['transmissions:write'] }).acknowledge).toBe(false);
    expect(rightsFor({ role: 'member', scopes: ['invoices:read'] }).acknowledge).toBe(false);
    const rights = rightsFor({ role: 'member', scopes: ['invoices:read', 'transmissions:write'] });
    expect(rights).toMatchObject({ invoices: true, acknowledge: true, draft: false, issue: false, send: false });
  });

  it('keeps accountant and viewer roles read-only, even with unexpected extra scope data', () => {
    for (const role of ['accountant', 'viewer'] as const) {
      expect(rightsFor({ role, scopes: ['invoices:write', 'transmissions:write', 'quotes:write', 'quotes:decide', 'recurring_invoices:write', 'self_invoices:write'] })).toEqual({
        foreign: role === 'accountant', recordForeign: false,
        deliveries: role === 'accountant', writeDelivery: false, prepareDelivery: false, issueDelivery: false,
        dispatchDelivery: false, readBilling: role === 'accountant', prepareBilling: false,
        recurring: role === 'accountant', manageRecurring: false, prepareRecurring: false,
        quotes: role === 'accountant', prepareQuote: false, decideQuote: false, convertQuote: false,
        statements: role === 'accountant', importStatements: false, matchStatements: false,
        communications: role === 'accountant', prepareMessage: false,
        collections: role === 'accountant', recordCash: false, received: true, reviewPurchases: false, history: role === 'accountant', compare: false, acknowledge: false, invoices: true, profile: true, customers: true, products: true, editProfile: false, editCustomers: false,
        editProducts: false, draft: false, issue: false, send: false, manages: false, owner: false,
      });
    }
  });
});

describe('fixed document table sorting', () => {
  const values = [10, 2, 1].map(n => ({
    number: 'FT-' + n, clientName: n === 10 ? 'Bianchi' : 'Alba', status: 'draft' as const, date: '2026-03-01', totalCents: n * 100,
  }));
  it('uses numeric order, stable ties, additive Shift sorting and reset without changing query results', () => {
    const byName = nextSort([], 'clientName', false);
    const numbers = (sort: typeof byName) => ordered(values, sort, 'it').map(row => row.number);
    expect(numbers(byName)).toEqual(['FT-2', 'FT-1', 'FT-10']);
    const thenNumber = nextSort(byName, 'number', true);
    expect(numbers(thenNumber)).toEqual(['FT-1', 'FT-2', 'FT-10']);
    const reverse = nextSort(thenNumber, 'number', true);
    expect(numbers(reverse)).toEqual(numbers(byName));
    expect(nextSort(reverse, 'number', true)).toEqual(byName);
    const byMoney = nextSort(reverse, 'totalCents', false);
    expect(byMoney).toEqual([{ column: 'totalCents', descending: true }]);
    expect(numbers(byMoney)).toEqual(['FT-10', 'FT-2', 'FT-1']);
    expect(ordered(values, [], 'en')).toBe(values);
    expect(values[0]?.number).toBe('FT-10');
  });
});
