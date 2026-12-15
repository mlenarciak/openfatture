import { afterEach, describe, expect, it } from 'vitest';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { harness, pathF } from './support/companies.js';

const apps: ReturnType<typeof harness>[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(entry => entry.app.close())); });

const ids = createSyntheticIdentifiers(1214);
const address = { street: 'Via Esempio', postal_code: '20100', city: 'Milano', province: 'MI' };
const business = { type: 'it_business', name: 'Cliente di prova SRL', vat_number: ids.partitaIva(), address, delivery: { recipient_code: 'RC00000' } };
const person = { type: 'it_individual', first_name: 'Eva', last_name: 'Esempio', tax_code: ids.codiceFiscale({ sex: 'F', birth_date: '1984-05-04' }), address };
const eu = { type: 'foreign_business', name: 'Example GmbH', country: 'DE', tax_id: '123456789', address: { country: 'DE', street: 'Teststrasse', city: 'Berlin' } };
const inpsOff = { inps_recharge: { enabled: false }, stamp_duty_policy: 'charge_customer' };
const trader = { activity_kind: 'business', social_security: { scheme: 'artigiani_commercianti' }, forfettario: inpsOff };

async function setup(profile: Record<string, unknown> = {}) {
  const app = harness(undefined, { worker: handle });
  apps.push(app);
  const company = await app.create('owner', pathF({ profile }));
  const headers = app.as('owner', { 'openfatture-mode': 'test', 'openfatture-company': company.id, 'openfatture-version': '2026-12-01' });
  return (url: string, payload?: object) => app.call({ headers, method: payload ? 'POST' : 'GET', url: '/v1/invoices' + url, ...(payload ? { payload } : {}) });
}

describe('RF19 choices through the HTTP contract and the FatturaPA renderer', () => {
  it.each([
    { fee: '60.00', profile: {}, surcharge: '2.40', duty: false, charged: false, total: '62.40' },
    { fee: '75.00', profile: {}, surcharge: '3.00', duty: true, charged: true, total: '80.00' },
    { fee: '77.47', profile: { forfettario: inpsOff }, surcharge: '0.00', duty: false, charged: false, total: '77.47' },
    { fee: '77.48', profile: { forfettario: inpsOff }, surcharge: '0.00', duty: true, charged: true, total: '79.48' },
    { fee: '1000.00', profile: { forfettario: { inps_recharge: { enabled: true }, stamp_duty_policy: 'absorb' } }, surcharge: '40.00', duty: true, charged: false, total: '1040.00' },
    { fee: '1500.00', profile: {}, surcharge: '60.00', duty: true, charged: true, total: '1562.00' },
    { fee: '1500.00', profile: { forfettario: inpsOff }, surcharge: '0.00', duty: true, charged: true, total: '1502.00' },
    { fee: '1000.00', profile: { forfettario: { ...inpsOff, stamp_duty_policy: 'absorb' } }, surcharge: '0.00', duty: true, charged: false, total: '1000.00' },
    { fee: '1000.00', profile: trader, surcharge: '0.00', duty: true, charged: true, total: '1002.00' },
    { fee: '1000.00', profile: { social_security: { scheme: 'cassa', cassa: 'TC04' }, forfettario: { ...inpsOff, cassa: { type: 'TC04', rate: '4.00' } } }, surcharge: '40.00', duty: true, charged: true, total: '1042.00' },
  ])('preview and XML agree at €$fee → €$total', async ({ fee, profile, surcharge, duty, charged, total }) => {
    const call = await setup(profile);
    const input = { customer: business, lines: [{ description: 'Prova', unit_price: fee }] };
    const preview = await call('/preview', input);
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({
      livemode: false, stamp_duty: { applies: duty, charged_to_customer: charged },
      totals: { social_security: surcharge, document_total: total, amount_payable: total, vat: '0.00', withholding: '0.00' },
    });
    if (fee === '75.00') expect(preview.json().warnings).toContainEqual(expect.objectContaining({ code: 'stamp_duty.social_security_decisive' }));
    const check = (await call('/validate', input)).json();
    expect(check.valid, JSON.stringify(check.errors)).toBe(true);
    expect(check.xml).toContain('<ImportoTotaleDocumento>' + total + '</ImportoTotaleDocumento>');
    expect(check.xml.includes('<BolloVirtuale>SI</BolloVirtuale>')).toBe(duty);
    expect(check.xml).toContain('<Natura>N2.2</Natura>');
    expect(check.xml.match(/<Causale>/g)?.length).toBeGreaterThanOrEqual(2);
    if (fee === '1500.00') {
      const solved = await call('/preview', { ...input, lines: [{ description: 'Prova', unit_price: '0.00' }], target_total: total });
      expect(solved.json()).toMatchObject({ target_total: { target: total, unit_price: fee }, totals: { document_total: total } });
    }
    if (surcharge !== '0.00') expect(check.xml).toContain('<TipoCassa>' + ('social_security' in profile ? 'TC04' : 'TC22') + '</TipoCassa>');
    expect((await call('')).json().data).toEqual([]);
  });

  it.each([
    { customer: person, code: '0000000' },
    { customer: eu, code: 'XXXXXXX' },
    { customer: { ...business, delivery: { pec: 'prova@example.invalid' } }, code: '0000000' },
  ])('renders the agreed channel for $customer.type ($code)', async ({ customer, code }) => {
    const call = await setup();
    const input = { customer, lines: [{ description: 'Servizio', unit_price: '100.00' }] };
    const preview = (await call('/preview', input)).json();
    expect(preview).toMatchObject({ delivery: { recipient_code: code }, sdi_blocked: false });
    const check = (await call('/validate', input)).json();
    expect(check.valid, JSON.stringify(check.errors)).toBe(true);
    expect(check.xml).toContain('<CodiceDestinatario>' + code + '</CodiceDestinatario>');
    if (customer.type === 'foreign_business') expect(check.xml).toContain('Inversione contabile');
    if ('delivery' in customer) expect(check.xml).toContain('<PECDestinatario>prova@example.invalid</PECDestinatario>');
  });

  it('refuses unsupported EU business defaults for a trader', async () => {
    const call = await setup(trader);
    const result = await call('/preview', { customer: eu, lines: [{ description: 'Prova', unit_price: '100.00' }] });
    expect(result.statusCode).toBe(422);
    expect(result.json().errors).toContainEqual(expect.objectContaining({ pointer: '/customer', code: 'derivation.feature_pending' }));
  });

  it('never sends or numbers a private health invoice, including a direct send request', async () => {
    const call = await setup({ social_security: { scheme: 'cassa', cassa: 'TC09' }, health_professional: true, forfettario: inpsOff });
    const input = { customer: person, lines: [{ description: 'Prova', unit_price: '100.00' }] };
    const draft = (await call('', input)).json();
    expect(draft).toMatchObject({ document_channel: 'paper_health', sdi_blocked: true, number: null });
    const checked = (await call('/validate', input)).json();
    expect(checked.valid).toBe(false);
    expect(checked.errors).toContainEqual(expect.objectContaining({ code: 'render.sdi_blocked' }));
    for (const [action, payload] of [['finalize', {}], ['send', { finalize: true }]] as const) {
      const result = await call('/' + draft.id + '/' + action, payload);
      expect(result.statusCode, result.body).toBe(422);
      expect(result.json().errors).toContainEqual(expect.objectContaining({ code: 'render.sdi_blocked' }));
    }
    expect((await call('/' + draft.id)).json()).toMatchObject({ status: 'draft', number: null });
    expect((await call('/' + draft.id + '/transmissions')).json().data).toEqual([]);
  });
});
