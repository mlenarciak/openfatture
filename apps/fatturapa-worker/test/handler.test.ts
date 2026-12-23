import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createPresetProfile, createSyntheticIdentifiers, derive, IT_RULE_PACKS } from '@openfatture/domain';
import { sampleDelivery } from './delivery-example.js';
import { bundleWorker } from '../src/bundle.js';
import { MAX_REPORTED_ISSUES } from '../src/contract.js';
import { handle } from '../src/handler.js';

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../packages/fatturapa/test/fixtures');
const golden = readFileSync(path.join(fixtures, 'golden/srl-22.xml'));
const checked = { schemas: ['fatturapa-1.2.3', 'fatturapa-1.2.4'], reception_date: '2026-12-07' };

describe('validate', () => {
  it('validates a file given as text or as exact bytes, and reports a probe file as 00200 with the element', async () => {
    expect(await handle({ op: 'validate', xml: golden.toString('utf8'), ...checked })).toMatchObject({ ok: true, op: 'validate', report: { valid: true, issues: [], truncated: false, file_bytes: golden.byteLength } });
    const latin1 = Buffer.from(golden.toString('utf8').replace('encoding="UTF-8"', 'encoding="ISO-8859-1"'), 'latin1');
    expect(await handle({ op: 'validate', xml_base64: latin1.toString('base64'), ...checked })).toMatchObject({ ok: true, report: { valid: true } });
    const probe = await handle({ op: 'validate', xml: readFileSync(path.join(fixtures, 'schema/raw-apostrophe.xml'), 'utf8'), ...checked });
    expect(probe.ok && probe.op === 'validate' && probe.report.issues[0]).toMatchObject({ code: '00200', layer: 'L0', fatturapa_path: expect.stringMatching(/Denominazione$/), detail: { en: expect.any(String), it: expect.any(String) } });
  });

  it('applies an alternate schema list only to simplified XML and refuses invalid alternate lists', async () => {
    const xml = readFileSync(path.join(fixtures, 'fsm/rf19-over-400.xml'), 'utf8');
    const request = { op: 'validate', xml, ...checked };
    // A caller asking for explicit XSDs, without an alternate list, still gets exactly those checks.
    expect(await handle(request)).toMatchObject({ ok: true, report: { valid: false, schemas: checked.schemas.map(schema => ({ schema, valid: false })) } });
    expect(await handle({ ...request, simplified_schemas: ['fsm-1.0.2'] })).toMatchObject({
      ok: true, report: { valid: true, format: 'FSM10', schemas: [{ schema: 'fsm-1.0.2', valid: true }] },
    });
    for (const simplified_schemas of [[], ['fatturapa-1.2.3'], ['receipts-b2b-1.0'], ['unknown']]) {
      expect(await handle({ ...request, simplified_schemas })).toEqual({ ok: false, op: 'validate', error: 'invalid_request' });
    }
  });

  it('caps the issues it reports, so a pathological file cannot overflow the 6 MB response', async () => {
    const lines = Array.from({ length: 400 }, (_, index) => `<DettaglioLinee><NumeroLinea>${index + 1}</NumeroLinea><Descrizione>x</Descrizione><PrezzoUnitario>1.00</PrezzoUnitario><PrezzoTotale>9.00</PrezzoTotale><AliquotaIVA>22.00</AliquotaIVA></DettaglioLinee>`).join('');
    const xml = golden.toString('utf8').replace(/<DettaglioLinee>[\s\S]*<\/DettaglioLinee>/, lines);
    const response = await handle({ op: 'validate', xml, ...checked });
    expect(response.ok && response.op === 'validate' && response.report).toMatchObject({ valid: false, truncated: true, issues: { length: MAX_REPORTED_ISSUES } });
  });

  it('refuses a malformed request, and answers not_implemented for the operations later PRs fill', async () => {
    expect(await handle({ op: 'validate', xml: '<a/>', xml_base64: 'PGEvPg==', ...checked })).toEqual({ ok: false, op: 'validate', error: 'invalid_request' });
    expect(await handle({ op: 'validate', xml: '<a/>', schemas: ['fatturapa-9'], reception_date: '2026-12-07' })).toEqual({ ok: false, op: 'validate', error: 'invalid_request' });
    expect(await handle({ op: 'scan' })).toEqual({ ok: false, op: 'unknown', error: 'invalid_request' });
    expect(await handle(null)).toEqual({ ok: false, op: 'unknown', error: 'invalid_request' });
    expect(await handle({ op: 'parse' })).toEqual({ ok: false, op: 'parse', error: 'invalid_request' });
    expect(await handle({ op: 'unwrap' })).toEqual({ ok: false, op: 'unwrap', error: 'not_implemented' });
  });
});

describe('render_check', () => {
  const issuer = createPresetProfile('srl');
  const customer = { type: 'it_business', name: 'Cliente Sandbox SRL', vat_number: createSyntheticIdentifiers(77).partitaIva(), address: { street: 'Via di Prova', street_number: '7', postal_code: '20121', city: 'Milano', province: 'MI' }, delivery: { recipient_code: 'SBX0000' } };
  const { invoice } = derive({ customer, date: '2026-12-07', lines: [{ description: 'Consulenza', unit_price: '100.00' }] }, { profile: issuer, rules: IT_RULE_PACKS, today: '2026-12-07' });

  it('renders a derived invoice and validates the result, with pointers into the invoice', async () => {
    const response = await handle({ op: 'render_check', invoice, issuer, number: '7', mode: 'test', ...checked });
    expect(response).toMatchObject({ ok: true, op: 'render_check', report: { valid: true, issues: [] } });
    expect(response.ok && response.op === 'render_check' && response.xml).toContain('<Numero>7</Numero>');
  });

  it('rechecks the chosen activity in the supplied mode profile before returning XML', async () => {
    const profile = { ...issuer, ordinario: { ...issuer.ordinario!, additional_tax_regimes: ['RF11' as const] } };
    const sale = derive({
      customer, date: checked.reception_date, operation_regime: 'RF11',
      lines: [{ description: 'Pacchetto di prova', unit_price: '221.05', vat: { rate: '0.00', nature: 'N5', legal_reference: 'Art. 74-ter DPR 633/1972' } }],
    }, { profile, rules: IT_RULE_PACKS, today: '2026-12-07' });
    expect(sale.errors).toEqual([]);
    const request = { op: 'render_check', invoice: sale.invoice, number: 'VI-1', ...checked };
    const sandbox = await handle({ ...request, issuer: profile, mode: 'test' });
    expect(sandbox).toMatchObject({ ok: true, report: { valid: true, issues: [] }, xml: expect.stringContaining('<RegimeFiscale>RF11</RegimeFiscale>') });
    const disabled = await handle({ ...request, issuer, mode: 'live' });
    expect(disabled).toMatchObject({ ok: false, error: 'render_failed', errors: [expect.objectContaining({ code: 'render.regime_mismatch' })] });
    expect(disabled).not.toHaveProperty('xml');
  });

  it('returns the renderer errors when the invoice cannot be rendered, and renders nothing', async () => {
    const response = await handle({ op: 'render_check', invoice, issuer, number: 'ABC', mode: 'test', ...checked });
    expect(response).toMatchObject({ ok: false, op: 'render_check', error: 'render_failed', errors: [expect.objectContaining({
      code: 'render.number_invalid', pointer: '/number', source_url: expect.stringContaining('Elenco-Controlli-versione-2.0.pdf'),
    })] });
    expect(response).not.toHaveProperty('xml');
  });
});

describe('the Lambda bundle', () => {
  it('loads libxml2 and the embedded schemas, and validates as the handler does', async () => {
    const outdir = mkdtempSync(path.join(os.tmpdir(), 'fatturapa-worker-bundle-'));
    try {
      bundleWorker(outdir);
      const { handler } = await import(pathToFileURL(path.join(outdir, 'index.mjs')).href) as { handler: (event: unknown) => Promise<unknown> };
      expect(await handler({ op: 'validate', xml: golden.toString('utf8'), ...checked })).toMatchObject({ ok: true, report: { valid: true } });
      const xml = readFileSync(path.join(fixtures, 'fsm/rf21.xml'), 'utf8');
      expect(await handler({ op: 'validate', xml, schemas: ['fsm-1.0.3', 'fsm-1.0.2'], reception_date: '2027-01-10' })).toMatchObject({
        ok: true, report: {
          valid: false, schemas: [{ schema: 'fsm-1.0.3', valid: true }, { schema: 'fsm-1.0.2', valid: false }],
          issues: [expect.objectContaining({ code: '00200', source_url: expect.stringContaining('Schema_VFSM10v_1.0.2.xsd') })],
        },
      });
      expect(await handler({ op: 'validate', xml, schemas: ['fatturapa-1.2.4'], simplified_schemas: ['fsm-1.0.3'], reception_date: '2027-01-11' })).toMatchObject({
        ok: true, report: { valid: true, format: 'FSM10', schemas: [{ schema: 'fsm-1.0.3', valid: true }], issues: [] },
      });
      expect(await handler({ op: 'pdf' })).toEqual({ ok: false, op: 'pdf', error: 'invalid_request' });
      const issuer = createPresetProfile('srl');
      const customer = { type: 'it_business', name: 'Cliente Sandbox SRL', vat_number: createSyntheticIdentifiers(77).partitaIva(),
        address: { street: 'Via di Prova', postal_code: '20121', city: 'Milano', province: 'MI' }, delivery: { recipient_code: 'SBX0000' } };
      const { invoice } = derive({ customer, date: '2026-12-07', lines: [{ description: 'Consulenza', unit_price: '100.00' }] }, { profile: issuer, rules: IT_RULE_PACKS, today: '2026-12-07' });
      expect(await handler({ op: 'pdf', locale: 'it', status: 'draft', mode: 'test', updated: '2026-12-07T10:00:00Z', invoice, issuer }))
        .toMatchObject({ ok: true, op: 'pdf', base64: expect.stringMatching(/^JVBERi0/) });
      expect(await handler(sampleDelivery())).toMatchObject({ ok: true, op: 'delivery_pdf', base64: expect.stringMatching(/^JVBERi0/) });
      await expect(handler({ op: 'render_check', invoice: {}, issuer: {}, number: '1', mode: 'test', ...checked })).rejects.toThrow(/^fatturapa-worker failed \(TypeError\)$/);
    } finally {
      rmSync(outdir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('bounded XML inspection', () => {
  it('keeps invoice body indexes, summary and payment dates, excluding line and attachment contents', async () => {
    const source = golden.toString('utf8');
    const body = source.match(/<FatturaElettronicaBody>[\s\S]+?<\/FatturaElettronicaBody>/)![0]!;
    const extra = body.replace('FV-12/2026', 'FV-13/2026').replace('</FatturaElettronicaBody>', [
      '<DatiPagamento><CondizioniPagamento>TP02</CondizioniPagamento><DettaglioPagamento>',
      '<ModalitaPagamento>MP05</ModalitaPagamento><DataScadenzaPagamento>2026-12-10</DataScadenzaPagamento>',
      '<ImportoPagamento>1878.80</ImportoPagamento></DettaglioPagamento></DatiPagamento>',
      '<Allegati><NomeAttachment>PRIVATE.pdf</NomeAttachment><Attachment>SGVsbG8=</Attachment></Allegati></FatturaElettronicaBody>',
    ].join(''));
    const request = { ...checked, op: 'parse', xml_base64: Buffer.from(source.replace(body, body + extra)).toString('base64') };
    const response = await handle(request);
    if (!response.ok || response.op !== 'parse') throw new Error('inspection failed');
    expect(response.inspection).toMatchObject({
      root: 'FatturaElettronica', format: 'FPR12', signed: false, body_count: 2, truncated: false, tax_regime: 'RF01',
      bodies: [
        { index: 1, number: 'FV-12/2026', summary_total: '1878.80', taxable: '1540.00', tax: '338.80', attachment_count: 0 },
        { index: 2, number: 'FV-13/2026', due_date: '2026-12-10', payable: '1878.80', attachment_count: 1 },
      ],
    });
    expect(JSON.stringify(response.inspection)).not.toMatch(/PRIVATE|SGVsbG8/);
  });
  it('never promotes an invalid envelope or oversized set of bodies to a complete description', async () => {
    for (const xml of ['not XML', '<!DOCTYPE x><x/>']) {
      expect(await handle({ ...checked, op: 'parse', xml })).toMatchObject({ ok: true, inspection: null, report: { valid: false } });
    }
    const xml = '<FatturaElettronica>' + '<FatturaElettronicaBody/>'.repeat(51) + '</FatturaElettronica>';
    const result = await handle({ ...checked, op: 'parse', xml });
    expect(result).toMatchObject({ ok: true, inspection: { body_count: 51, truncated: true }, report: { valid: false } });
    if (result.ok && result.op === 'parse') expect(result.inspection?.bodies).toHaveLength(50);
  });
});
