import { afterEach, expect, it } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { assess, type Regime, type Selection } from '../../docs/src/invoice-decision.js';
import { validPolicy } from '../src/repo/credential-policy.js';
import { supportModel } from '../src/v1/invoice-support.js';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { harness } from './support/companies.js';

const support = supportModel();
const base: Selection = { role: 'owner', document: 'TD01', regime: 'RF01', mode: 'test',
  active: false, bound: false, scopes: [], savedCustomer: false };
const decide = (id: string, partial: Partial<Selection> = {}) => {
  const action = support.actions.find(row => row.id === id)!;
  return assess(support.regimes, action, { ...base, ...partial });
};
const enabled = ['RF11', 'RF18'];
const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

it.each(Object.keys(support.regimes) as Regime[])('checks every advertised %s combination against the actual preview, validation and draft routes', async regime => {
  const t = harness(undefined, { worker: handle });
  apps.push(t.app);
  const profile = createPresetProfile(regime === 'RF19' ? 'forfettario_professional' : 'srl');
  const company = await t.create('owner', { profile: regime === 'RF19' ? profile :
    { ...profile, ordinario: { ...profile.ordinario, additional_tax_regimes: enabled } } });
  const headers = t.as('owner', { 'openfatture-company': company.id, 'openfatture-mode': 'test' });
  const isOperation = enabled.includes(regime);
  for (const { code } of support.documents) {
    const linked = code === 'TD04' || code === 'TD05';
    const payload = {
      ...EXAMPLE_INPUT, document_type: code,
      ...(linked && { type: code === 'TD04' ? 'credit_note' : 'debit_note', related_document: { number: '1', date: '2026-12-01' } }),
      ...(isOperation && {
        operation_regime: regime, lines: [{ description: 'Prova', unit_price: '50.00', vat: {
          rate: '0.00', nature: regime === 'RF11' ? 'N5' : 'N4', legal_reference: 'Riferimento di prova',
        } }],
      }),
    };
    const call = (path: string) => t.call({ method: 'POST', url: '/v1/invoices' + path, headers, payload });
    const target = { document: code, regime };
    const preview = await call('/preview');
    expect(preview.statusCode, code + ' ' + preview.body.slice(0, 360)).toBe(decide('preview', target).allowed ? 200 : 422);
    const validation = await call('/validate');
    expect(validation.json().valid, code + ' ' + validation.body.slice(0, 360)).toBe(decide('validate', target).allowed);
    const draft = await call('');
    expect(draft.statusCode, code + ' ' + draft.body.slice(0, 360)).toBe(decide('create', target).allowed ? 201 : 422);
    if (draft.statusCode === 201) expect(draft.json()).toMatchObject({ number: null, document_type: code, tax_regime: regime });
  }
}, 30_000);

it('models direct roles, live side effects and read-only callers independently', () => {
  expect(support.actions).toHaveLength(21);
  for (const mode of support.modes) {
    for (const role of support.company_roles) {
      const writable = !['viewer', 'accountant'].includes(role);
      const selection = { role, mode, bound: true, active: true };
      for (const id of ['preview', 'validate', 'read', 'pdf', 'proforma', 'xml', 'transmissions']) {
        expect(decide(id, selection).allowed).toBe(true);
      }
      for (const id of ['create', 'compare', 'update', 'reopen', 'void', 'finalize', 'send', 'finalizeSend']) {
        expect(decide(id, selection).allowed).toBe(writable);
      }
      expect(decide('firstXml', selection).allowed).toBe(mode === 'test' || writable);
      expect(decide('credit', { ...selection, document: 'TD04' }).allowed).toBe(writable);
      for (const id of ['historicalCredit', 'updateHistoricalCredit']) {
        expect(decide(id, { ...selection, document: 'TD04' }).allowed).toBe(['owner', 'admin'].includes(role));
        expect(decide(id, { ...selection, document: 'TD04', regime: 'RF19' }).allowed).toBe(false);
      }
      expect(decide('debit', { ...selection, document: 'TD05' }).allowed).toBe(writable);
    }
    for (const action of support.actions) expect(decide(action.id, { mode, role: 'management' }).allowed).toBe(false);
  }
  expect(decide('send', { mode: 'live' }).reasons).toEqual(['activate', 'bind']);
  expect(decide('send', { mode: 'live', active: true }).reasons).toEqual(['bind']);
  expect(decide('finalize', { mode: 'live', active: true }).allowed).toBe(true);
  expect(decide('validate', { mode: 'live' }).allowed).toBe(true);
});

it('requires every permission group, including conditional customer, note and XML access', () => {
  for (const role of ['employee', 'key']) {
    const draft = { role, scopes: ['invoices:write'] };
    expect(decide('create', draft).allowed).toBe(true);
    expect(decide('create', { ...draft, savedCustomer: true }).missing).toEqual([['customers:read', 'customers:write']]);
    expect(decide('create', { role, savedCustomer: true, scopes: [...draft.scopes, 'customers:write'] }).allowed).toBe(true);
    expect(decide('credit', { ...draft, document: 'TD04' }).missing).toEqual([['invoices:send']]);
    expect(decide('updateNote', { role, document: 'TD05', scopes: ['invoices:write', 'invoices:send'] }).allowed).toBe(true);
    expect(decide('firstXml', { ...draft, mode: 'live' }).missing).toEqual([['invoices:issue']]);
    expect(decide('firstXml', { role, mode: 'live', scopes: ['invoices:issue'] }).allowed).toBe(true);
    expect(decide('compare', draft).missing).toEqual([['invoice_submissions:read']]);
    const sender = { role, scopes: ['invoices:send'] };
    expect(decide('read', sender).allowed).toBe(false);
    expect(decide('send', sender).allowed).toBe(true);
    expect(decide('finalizeSend', sender).allowed).toBe(false);
    expect(decide('finalizeSend', { role, scopes: ['invoices:issue', 'invoices:send'] }).allowed).toBe(true);
  }
  const credit = { role: 'key', document: 'TD04', scopes: ['invoices:write', 'invoices:send'] };
  expect(decide('historicalCredit', credit).missing).toEqual([['exports:read']]);
  expect(decide('historicalCredit', { ...credit, scopes: [...credit.scopes, 'exports:read'] }).allowed).toBe(true);
  const scopes = ['invoices:issue', 'invoices:send', 'invoices:write'] as const;
  for (const scope of scopes) {
    const valid = validPolicy({ kind: 'operational', agent: true, mode: 'test', scopes: [scope],
      grantable_scopes: [], grantable_modes: [] }, false);
    const op = scope === 'invoices:issue' ? 'finalize' : scope === 'invoices:send' ? 'send' : 'create';
    expect(decide(op, { role: 'agent', scopes: [scope] }).allowed).toBe(valid);
  }
  expect(decide('read', { role: 'agent', scopes: ['invoices:issue'] }).allowed).toBe(false);
});
