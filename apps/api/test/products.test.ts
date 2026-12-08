import { afterEach, describe, expect, it } from 'vitest';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';
import { harness } from './support/companies.js';

// PR-28: products (§2.1.6), a catalogue of line defaults with the invoice line's checks and product.* events.
const apps: Array<ReturnType<typeof harness>> = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(entry => entry.app.close())); });
const problem = (response: { statusCode: number; json: () => any }, code: keyof typeof PROBLEM_CATALOG) => {
  expect({ status: response.statusCode, code: response.json().code }).toEqual({ status: PROBLEM_CATALOG[code].status, code });
  return response.json();
};

describe('products', () => {
  it('creates, lists oldest first, patches, deletes, with the line checks and an event per write', async () => {
    const h = harness();
    apps.push(h);
    const company = await h.create('owner');
    const headers = (mode = 'test', sub = 'owner') => h.as(sub, { 'openfatture-company': company.id, 'openfatture-mode': mode });
    const post = (payload: object, mode = 'test', sub = 'owner') => h.call({ method: 'POST', url: '/v1/products', headers: headers(mode, sub), payload });
    const hour = await post({ name: 'Consulenza (ora)', unit_price: '60.00', unit: 'ora' });
    expect(hour.statusCode).toBe(201);
    expect(hour.json()).toEqual({ object: 'product', id: expect.stringMatching(/^prd_/), livemode: false, name: 'Consulenza (ora)', unit_price: '60.00', unit: 'ora', created: expect.any(String), updated: expect.any(String) });
    const exempt = (await post({ name: 'Corso', unit_price: '0.12345678', vat: { rate: '0.00', nature: 'N4' }, item_code: 'SKU-1' })).json();
    expect(exempt.vat).toEqual({ rate: '0.00', nature: 'N4' });
    // The invoice line's own checks: up to 8 decimals, a Natura with a zero rate (00400), decimal strings only.
    expect(problem(await post({ name: 'x', unit_price: '1.123456789' }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/unit_price' });
    expect(problem(await post({ name: 'x', unit_price: '1.00', vat: { rate: '0.00' } }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/vat/nature', code: 'vat.nature_required' });
    problem(await post({ name: 'x', unit_price: 1 }), 'validation_failed');
    // By ID: creation time (the harness clock is fixed, so this test's IDs share their time part).
    const list = (await h.call({ url: '/v1/products?limit=1', headers: headers() }));
    expect(list.json()).toMatchObject({ data: [{ id: [hour.json().id, exempt.id].sort()[0] }], has_more: true });
    expect(list.headers.link).toMatch(/^<\/v1\/products\?limit=1&cursor=/);
    expect((await h.call({ url: '/v1/products', headers: headers('live') })).json().data).toEqual([]);
    const patched = await h.call({ method: 'PATCH', url: `/v1/products/${exempt.id}`, headers: headers(), payload: { ...exempt, vat: null, unit_price: '0.50', unit: 'pz' } });
    expect(patched.json()).toMatchObject({ unit_price: '0.50', unit: 'pz', item_code: 'SKU-1' });
    expect(patched.json()).not.toHaveProperty('vat');
    expect((await h.call({ method: 'PATCH', url: `/v1/products/${exempt.id}`, headers: headers(), payload: patched.json() })).json().updated).toBe(patched.json().updated);
    expect((await h.call({ method: 'DELETE', url: `/v1/products/${exempt.id}`, headers: headers() })).json()).toEqual({ object: 'product', id: exempt.id, livemode: false, deleted: true });
    problem(await h.call({ url: `/v1/products/${exempt.id}`, headers: headers() }), 'resource_not_found');
    expect(h.kv.snapshot().filter(item => item.sk.startsWith('EVT#') && String(item.type).startsWith('product.')).map(item => item.type).sort())
      .toEqual(['product.created', 'product.created', 'product.deleted', 'product.updated']);
    await h.join(company, 'as-viewer', 'viewer');
    expect((await h.call({ url: `/v1/products/${hour.json().id}`, headers: headers('test', 'as-viewer') })).statusCode).toBe(200);
    problem(await post({ name: 'y', unit_price: '1.00' }, 'test', 'as-viewer'), 'permission_denied');
  });
});
