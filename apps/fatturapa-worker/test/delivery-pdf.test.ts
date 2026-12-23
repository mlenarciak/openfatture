import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import type { DeliveryPdfRequest } from '../src/contract.js';
import { handle } from '../src/handler.js';
import { sampleDelivery } from './delivery-example.js';

async function pages(request: DeliveryPdfRequest) {
  const result = await handle(request);
  if (!result.ok || result.op !== 'delivery_pdf') throw new Error('Missing DDT');
  const input = Buffer.from(result.base64, 'base64');
  expect(input.toString('latin1')).not.toMatch(/\/(?:URI|JavaScript|Launch|EmbeddedFile)\b/);
  return execFileSync('pdftotext', ['-layout', '-', '-'], { input, encoding: 'utf8' }).trim()
    .split('\f').map(page => page.replace(/\s+/gu, ' '));
}

it('prints the goods and both addresses in Italian and English, including local time and room to sign', async () => {
  const sample = sampleDelivery();
  const test = await pages(sample);
  expect(test).toHaveLength(1);
  for (const field of ['TEST', 'Non usare per il trasporto', 'Documento di trasporto'.toUpperCase(), sample.reference, sample.number!, '07/12/2026',
    sample.terms_sha256, sample.issuer.vat_number, sample.issuer.tax_code, sample.issuer.name, sample.buyer.vat_number,
    'Via degli Esempi 3', 'Via del Magazzino 37/B', '14:15:00 (Roma)', sample.shipping.carrier!.vat_number,
    'Colli 8', '17,2 kg', 'Porto assegnato', 'Scatole di cartone', 'Q-A4-15', '23,5', 'FIRME PER LA CONSEGNA',
    'Data e ora di ricezione', 'Vettore o conducente', 'Pagina 1 / 1']) expect(test[0]).toContain(field);
  const [live] = await pages({ ...sample, mode: 'live', status: 'dispatched', locale: 'en' });
  expect(live).not.toMatch(/Do not use|TEST|cancelled|invoice/i);
  for (const field of ['Dispatch recorded', 'DELIVERY NOTE', '07 Dec 2026', '14:15:00 (Rome)', 'Freight collect', 'Packages 8', '23.5',
    'HANDOVER SIGNATURES', 'Carrier or driver', 'Page 1 / 1']) expect(live).toContain(field);
});

it('carries shipment references, page count and invalidation on every page, even under the largest goods list', async () => {
  const sample = sampleDelivery();
  const lines = Array.from({ length: 50 }, (_, index) => ({
    ...sample.lines[0]!, item_code: 'ITEM-' + index + '-OK', description: 'Merce ' + index + ' ' + 'X'.repeat(300),
  }));
  for (const [mode, status, number, warning] of [
    ['test', 'issued', sample.number, 'TEST'],
    ['live', 'draft', null, 'BOZZA'],
    ['live', 'cancelled', sample.number, 'ANNULLATO'],
    ['live', 'cancelled', null, 'ANNULLATO'],
  ] as const) {
    const all = await pages({ ...sample, mode, status, number, lines });
    expect(all.length).toBeGreaterThan(2);
    for (const [i, page] of all.entries()) {
      expect(page).toContain(warning);
      expect(page).toContain('Non usare per il trasporto');
      expect(page).toContain('Pagina ' + (i + 1) + ' / ' + all.length);
      expect(page).toContain(number ?? 'Senza numero');
      expect(page).toContain(sample.terms_sha256);
      if (!number) expect(page).not.toContain('OF-DDT-');
      if (page.includes('ITEM-')) expect(page).toContain('Quantità');
    }
    const joined = all.join(' ');
    for (const { item_code } of lines) expect(joined.split(item_code)).toHaveLength(2);
  }
}, 15000);

it('rejects mixed or overbroad worker input and ambiguous dispatch state before layout', async () => {
  const doc = sampleDelivery();
  for (const changes of [{ number: null }, { status: 'draft' }, { number: 'OF-DDT-2025-000001' }, { terms_sha256: 'invalid' },
    { evidence_sha256: doc.terms_sha256 }, { invoice: {} }, { buyer: { ...doc.buyer, email: 'private@example.invalid' } },
    { shipping: { ...doc.shipping, starts_at: doc.date + 'T23:15:00Z' } }, { shipping: { ...doc.shipping, carrier: undefined } },
    { lines: [{ ...doc.lines[0], unit_price: '37.50' }] }, { lines: [{ ...doc.lines[0], quantity: '0' }] },
  ]) expect(await handle({ ...doc, ...changes })).toEqual({ ok: false, op: 'delivery_pdf', error: 'invalid_request' });
});
