import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { createPresetProfile, createSyntheticIdentifiers, derive, IT_RULE_PACKS } from '@openfatture/domain';
import { useItalian } from './italian';
import { setConfig } from '../src/config';
import { AmountField, formatAmount, parsePrice, parseQuantity, readAsThousands, settled, typed } from '../src/features/invoices/money';
import { bodyOf, canCopy, copyOf, directKeys, keys, downloadable, draftOf, emptyDraft, incomplete, statusKey, statusLabel, type EditorDraft, type Invoice, type Profile } from '../src/features/invoices/model';
import { canConfirm, limitedDraft, sameDecision, sameDocument } from '../src/features/invoices/direct-action';
import { pollEvery } from '../src/features/invoices/routes';
import { prefillOf, requestOf } from '../src/features/invoices/customers';
import { curlOf } from '../src/features/invoices/api-snippet';
import { timelineOf } from '../src/features/invoices/invoice-page';
import { scenarioOf } from '../src/features/invoices/send';
import { exampleInvoice, fees } from '../src/features/invoices/example';

beforeAll(useItalian);
const VAT = createSyntheticIdentifiers(4040).partitaIva();

describe('money input (PR-40: `1.500,00` and `1500.00`)', () => {
  it('reads a unit price in both writings of each language, without rounding', () => {
    expect(parsePrice('1.500,00', 'it')).toEqual({ ok: true, value: '1500.00' });
    expect(parsePrice('1500.00', 'it')).toEqual({ ok: true, value: '1500.00' });
    expect(parsePrice('1.500', 'it')).toEqual({ ok: true, value: '1500.00' });
    expect(parsePrice('1500', 'it')).toEqual({ ok: true, value: '1500.00' });
    expect(parsePrice('12,5', 'it')).toEqual({ ok: true, value: '12.50' });
    expect(parsePrice('0,125', 'it')).toEqual({ ok: true, value: '0.125' });
    expect(parsePrice('€ 1.500,00', 'it')).toEqual({ ok: true, value: '1500.00' });
    expect(parsePrice('1,500.00', 'en')).toEqual({ ok: true, value: '1500.00' });
    expect(parsePrice('1500.00', 'en')).toEqual({ ok: true, value: '1500.00' });
    expect(parsePrice('1,500', 'en')).toEqual({ ok: true, value: '1500.00' });
  });
  it('says why a price cannot be read: empty, not a number, negative', () => {
    expect(parsePrice('  ', 'it')).toEqual({ ok: false, reason: 'empty' });
    expect(parsePrice('mille', 'it')).toEqual({ ok: false, reason: 'invalid' });
    expect(parsePrice('1.50.0', 'it')).toEqual({ ok: false, reason: 'invalid' });
    expect(parsePrice('-5,00', 'it')).toEqual({ ok: false, reason: 'negative' });
  });
  it('asks again for a quantity that could be grouping or a decimal point', () => {
    expect(parseQuantity('1.500', 'it')).toEqual({ ok: false, reason: 'ambiguous' });
    expect(parseQuantity('2,5', 'it')).toEqual({ ok: true, value: '2.50' });
    expect(parseQuantity('-1', 'it')).toEqual({ ok: false, reason: 'negative' });
  });
  it('writes amounts back in the page format on leaving the field, and keeps their value across a language switch', () => {
    expect(settled(typed('1500', 'it', 'price'), 'it', 'price')).toEqual({ text: '1.500,00', value: '1500.00' });
    expect(settled(typed('1500.00', 'it', 'price'), 'it', 'price')).toEqual({ text: '1.500,00', value: '1500.00' });
    expect(formatAmount('1500.00', 'en', 'price')).toBe('1,500.00');
    expect(formatAmount('2.50', 'it', 'quantity')).toBe('2,5');
    expect(formatAmount('1.00', 'it', 'quantity')).toBe('1');
    // A quantity is written back without grouping: `1.500` would read as ambiguous, `1.5000` as 1.5.
    expect(formatAmount('1500.00', 'it', 'quantity')).toBe('1500');
    expect(formatAmount('1500.25', 'en', 'quantity')).toBe('1500.25');
    expect(settled(typed('mille', 'it', 'price'), 'it', 'price')).toEqual({ text: 'mille', problem: 'invalid' });
  });
  it('says how it read a price typed with one thousands separator only (`1.125`), in case 3 decimals were meant', () => {
    expect(readAsThousands('1.125', 'it')).toBe(true);
    expect(readAsThousands('1.125,00', 'it')).toBe(false);
    expect(readAsThousands('1,125', 'en')).toBe(true);
    const html = renderToStaticMarkup(<AmountField kind="price" label="Prezzo" amount={typed('1.125', 'it', 'price')} onAmount={() => undefined} hint="h" />);
    expect(html).toContain('Letto come 1.125,00');
  });
  it('renders a labelled decimal field with the numeric keyboard and its error tied to it', () => {
    const html = renderToStaticMarkup(<AmountField kind="price" label="Prezzo unitario (euro)" amount={{ text: '1.500,00', value: '1500.00' }} onAmount={() => undefined} error="Scrivi il prezzo." />);
    expect(html).toContain('inputMode="decimal"');
    expect(html).toContain('value="1.500,00"');
    expect(html).toMatch(/aria-invalid="true"[^>]*aria-describedby="[^"]*-error"/);
  });
});

/** A synthetic forfettario's draft as the API returns it (the engine's derivation, with the lifecycle members). */
function storedDraft(input: Record<string, unknown>, profile = createPresetProfile('forfettario_professional')): Invoice {
  const result = derive(input as never, { profile, rules: IT_RULE_PACKS, today: '2026-12-08' });
  return { object: 'invoice', id: 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCF', livemode: false, status: 'draft', number: null, version: 3, revision: 1, created: '2026-12-08T09:00:00.000Z', updated: '2026-12-08T09:00:00.000Z', finalized_at: null, exported_at: null, fiscal_issuance: 'not_issued', sdi: null, derivation_stale: false, artifacts: { canonical: null }, ...result.invoice, defaults_applied: [], warnings: [] } as unknown as Invoice;
}

it('keeps every landing-page example in step with the invoice engine', () => {
  for (const fee of Object.keys(fees) as (keyof typeof fees)[]) for (const recharge of [true, false]) for (const charge of [true, false]) {
    const example = exampleInvoice(fee, recharge, charge);
    const invoice = storedDraft({
      customer: { type: 'it_business', name: 'Cliente SRL', vat_number: VAT, address: { street: 'Via Esempio', postal_code: '20100', city: 'Milano', province: 'MI' }, delivery: { recipient_code: 'RC00000' } },
      lines: [{ description: 'Consulenza', unit_price: (example.fee / 100).toFixed(2) }],
      overrides: { stamp_duty: { charge_customer: charge }, social_security: { recharge } },
    });
    expect(invoice.lines[0]!.vat.nature).toBe('N2.2');
    expect(invoice.stamp_duty.applies).toBe(fees[fee].duty > 0);
    expect(invoice.totals).toMatchObject({
      amount_payable: (example.total / 100).toFixed(2), social_security: (example.surcharge / 100).toFixed(2),
      stamp_duty_recharge: (example.duty / 100).toFixed(2), vat: '0.00',
    });
  }
});

describe('the editor body (canonical input and JSON Merge Patch)', () => {
  const lineOf = (draft: EditorDraft, description: string, price: string): EditorDraft => ({ ...draft, customer: 'cus_01JF9B6Z3V8Q4W2N7R5T0YXKCE', customerName: 'Cliente', lines: [{ ...draft.lines[0]!, description, price: typed(price, 'it', 'price') }] });
  it('creates with a saved customer, decimal strings and the profile IBAN on a bank transfer, never a VAT for a forfettario', () => {
    const draft = lineOf(emptyDraft('it'), ' Consulenza di dicembre ', '1.000,00');
    expect(incomplete(emptyDraft('it'))).toBe(true);
    expect(incomplete(draft)).toBe(false);
    expect(bodyOf(draft, { iban: 'IT60X0542811101000000123456' })).toEqual({
      customer: 'cus_01JF9B6Z3V8Q4W2N7R5T0YXKCE', lines: [{ description: 'Consulenza di dicembre', unit_price: '1000.00', quantity: '1.00' }], payment: { method: 'MP05', iban: 'IT60X0542811101000000123456' },
    });
  });
  it('patches with null for what the form cleared, so a stored date, due date or note goes away', () => {
    const draft = { ...lineOf(emptyDraft('it'), 'Consulenza', '100'), method: 'MP01' };
    expect(bodyOf(draft, { patch: true, iban: 'IT60X0542811101000000123456' })).toMatchObject({ date: null, notes: null, payment: { method: 'MP01', due_date: null, iban: null } });
    expect(bodyOf({ ...draft, method: '' }, { patch: true })).toMatchObject({ payment: null });
    // A due date goes only with a method (without one the file has no payment block), and the draft's own IBAN wins.
    expect(bodyOf({ ...draft, method: '', dueDate: '2027-01-31' })).not.toHaveProperty('payment');
    expect(bodyOf({ ...draft, method: 'MP05', iban: 'IT02A0301503200000003517230' }, { iban: 'IT60X0542811101000000123456' })).toMatchObject({ payment: { iban: 'IT02A0301503200000003517230' } });
  });
  it('reads a stored draft back without its derived lines and notes, and a floating date stays floating', () => {
    const invoice = storedDraft({ customer: { type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: VAT, address: { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' }, delivery: { recipient_code: 'RC00000' } }, lines: [{ description: 'Consulenza', unit_price: '1000.00', quantity: '2' }], notes: ['Grazie'] });
    expect(invoice.lines.some(line => line.derived)).toBe(true);
    const draft = draftOf(invoice, 'it');
    expect(draft).toMatchObject({ customerName: 'Cliente Sintetico S.r.l.', date: '', notes: 'Grazie', lines: [{ description: 'Consulenza', price: { text: '1.000,00', value: '1000.00' }, quantity: { text: '2', value: '2.00' } }] });
    const body = bodyOf(draft, { patch: true }) as { lines: Record<string, unknown>[] };
    expect(body.lines).toHaveLength(1);
    expect(body.lines[0]).not.toHaveProperty('amount');
    expect(body.lines[0]).not.toHaveProperty('derived');
    // A defaulted VAT (the regime's) is not sent back: derive() works it out again, so it follows a change of customer.
    expect(body.lines[0]).not.toHaveProperty('vat');
    expect(body.lines[0]).not.toHaveProperty('vat_source');
    // Blanking a saved quantity removes it, so the API can default it to one.
    draft.lines[0]!.quantity = { text: '' };
    expect(bodyOf(draft, { patch: true }).lines[0]).not.toHaveProperty('quantity');
    const withPayment = draftOf({ ...invoice, payment: { amount: '2082.00', terms: 'TP02', method: 'MP05' } }, 'it');
    expect(bodyOf(withPayment).payment).toEqual({ method: 'MP05', terms: 'TP02' });
  });
  it('copies visible line inputs only and rebuilds payment and taxes from current settings', () => {
    const source = storedDraft({
      customer: { type: 'it_business', name: 'Cliente SRL', vat_number: VAT, address: { street: 'Via Esempio', postal_code: '20100', city: 'Milano', province: 'MI' }, delivery: { recipient_code: 'RC00000' } },
      lines: [{ description: 'Consulenza', quantity: '2', unit_price: '1000.00' }],
      payment: { method: 'MP01', due_date: '2027-01-31' }, notes: ['Segreta'], date: '2026-12-01',
      overrides: { stamp_duty: { charge_customer: true } }, metadata: { crm: '123' },
    });
    expect(canCopy(source)).toBe(false); // The API also supports inline customers.
    const copyable = { ...source, customer: 'cus_01JF9B6Z3V8Q4W2N7R5T0YXKCE' };
    expect(canCopy(copyable)).toBe(true);
    expect(canCopy({ ...copyable, livemode: true })).toBe(false);
    expect(canCopy({ ...copyable, document_type: 'TD04' })).toBe(false);
    const copy = copyOf(copyable, 'it');
    expect(copy.lines[0]!.price.text).toBe('1.000,00');
    expect(bodyOf(copy)).toEqual({ customer: copyable.customer, lines: [{ description: 'Consulenza', quantity: '2.00', unit_price: '1000.00' }], payment: { method: 'MP05' } });
    expect(timelineOf(source)).toEqual([]);
    expect(timelineOf({ ...source, status: 'voided' })).toEqual([]);
  });
  it('keeps what a draft written through the API holds and the form does not show, so the preview is the stored invoice', () => {
    const invoice = storedDraft({ customer: { type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: VAT, address: { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' }, delivery: { recipient_code: 'RC00000' } }, lines: [{ description: 'Consulenza', unit_price: '1000.00' }], overrides: { stamp_duty: { charge_customer: false } } });
    const draft = draftOf(invoice, 'it');
    expect(bodyOf(draft)).toMatchObject({ overrides: { stamp_duty: { charge_customer: false } } });
    // A merge patch leaves them as stored.
    expect(bodyOf(draft, { patch: true })).not.toHaveProperty('overrides');
    const derivedAgain = derive(bodyOf(draft) as never, { profile: createPresetProfile('forfettario_professional'), rules: IT_RULE_PACKS, today: '2026-12-08' });
    expect(derivedAgain.invoice?.totals.document_total).toBe(invoice.totals.document_total);
  });
  it('sends no domestic rate on an RF01 line for a customer abroad: the API sets the nature', () => {
    const draft = { ...lineOf(emptyDraft('it'), 'Consulenza', '100'), customerType: 'foreign_business' };
    expect((bodyOf({ ...draft, lines: [{ ...draft.lines[0]!, vat: '22.00' }] }) as { lines: unknown[] }).lines[0]).not.toHaveProperty('vat');
    // A nature set through the API goes back unchanged, in the full body and in the patch (lines go whole).
    const nature = { rate: '0.00', nature: 'N2.1', legal_reference: 'art. 7-ter DPR 633/1972' };
    const stored = { ...draft, lines: [{ ...draft.lines[0]!, vat: '0.00', source: { vat: nature, vat_source: 'input' } }] };
    for (const patch of [false, true]) expect((bodyOf(stored, { patch }) as { lines: unknown[] }).lines[0]).toMatchObject({ vat: nature, vat_source: 'input' });
    // A private person abroad keeps the rate select (derive applies the domestic rate, the B2C rule).
    expect((bodyOf({ ...draft, customerType: 'foreign_individual', lines: [{ ...draft.lines[0]!, vat: '10.00' }] }) as { lines: unknown[] }).lines[0]).toMatchObject({ vat: { rate: '10.00' } });
  });
  it('writes a rate chosen for an RF01 line as explicit, and none as the default', () => {
    const draft = lineOf(emptyDraft('it'), 'Consulenza', '100');
    expect((bodyOf({ ...draft, lines: [{ ...draft.lines[0]!, vat: '22.00' }] }) as { lines: unknown[] }).lines[0]).toMatchObject({ vat: { rate: '22.00' }, vat_source: 'input' });
    expect((bodyOf(draft) as { lines: unknown[] }).lines[0]).not.toHaveProperty('vat');
  });
});

describe('customers', () => {
  it('a pasted partita IVA makes a business, a pasted personal codice fiscale a private customer', () => {
    expect(prefillOf(` IT${VAT} `)).toEqual({ type: 'it_business', vat_number: VAT });
    expect(prefillOf('XXXMRA80A01H501U')).toEqual({ type: 'it_individual', tax_code: 'XXXMRA80A01H501U' });
    expect(prefillOf('Rossi')).toEqual({ name: 'Rossi' });
    // 11 digits from 8 or 9: an entity's numeric codice fiscale (a condominium), not a partita IVA.
    expect(prefillOf('91234567890')).toEqual({ type: 'it_entity', tax_code: '91234567890' });
  });
  it('edits with a merge patch: a cleared field and the channels not chosen are null, so they go away', () => {
    const form = { type: 'it_business', delivery: 'pec', name: 'Cliente', first_name: '', last_name: '', vat_number: VAT, tax_code: '', country: '', tax_id: '', street: 'Via Roma', street_number: '', postal_code: '00100', city: 'Roma', province: 'RM', recipient_code: 'ABC1234', pec: 'cliente@pec.example', email: '' } as const;
    expect(requestOf(form, true)).toMatchObject({ tax_code: null, email: null, address: { street_number: null }, delivery: { recipient_code: null, pec: 'cliente@pec.example', none: null } });
  });
  it('sends a business with no channel as `delivery: { none: true }` (0000000) and normalises identifiers', () => {
    const form = { type: 'it_business', delivery: 'none', name: ' Cliente ', first_name: '', last_name: '', vat_number: ` ${VAT} `, tax_code: '', country: '', tax_id: '', street: 'Via Roma', street_number: '', postal_code: '00100', city: 'Roma', province: 'rm', recipient_code: 'ABC1234', pec: '', email: '' } as const;
    expect(requestOf(form)).toEqual({ type: 'it_business', name: 'Cliente', vat_number: VAT, address: { street: 'Via Roma', postal_code: '00100', city: 'Roma', province: 'RM' }, delivery: { none: true } });
    expect(requestOf({ ...form, delivery: 'recipient_code', recipient_code: 'rc00000' })).toMatchObject({ delivery: { recipient_code: 'RC00000' } });
  });
});

describe('"Vedi come API"', () => {
  it('shows a curl command with a placeholder key, never a session token, and quotes the body for the shell', () => {
    setConfig({ apiBaseUrl: '', apiV1BaseUrl: 'https://api.openfatture.com/v1', auth: { mode: 'cognito', domain: '', clientId: '', redirectUri: '', logoutUri: '' } });
    const command = curlOf({ method: 'POST', path: '/v1/invoices', body: { notes: ["L'ultima"] }, company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD' });
    expect(command).toContain(`curl -X POST 'https://api.openfatture.com/v1/invoices'`);
    expect(command).toContain('-H "Authorization: Bearer $OPENFATTURE_TOKEN"');
    expect(command).toContain(`L'\\''ultima`);
    expect(command).toContain(`-H 'OpenFatture-Mode: test'`);
    expect(command).not.toMatch(/eyJ|Bearer [A-Za-z0-9-_]{20,}/);
    expect(curlOf({ method: 'PATCH', path: '/v1/invoices/inv_1', company: 'cmp_1', headers: { 'If-Match': '"3"' } })).toContain(`-H 'If-Match: "3"'`);
  });
  it('opens an XML link only on the storage (https, AWS) or this origin: never another host or scheme', () => {
    const here = 'https://app.openfatture.com/fatture/inv_1';
    expect(downloadable('https://bucket-1a2b.s3.eu-south-1.amazonaws.com/a.xml?X-Amz-Signature=x', here)?.hostname).toBe('bucket-1a2b.s3.eu-south-1.amazonaws.com');
    expect(downloadable('/v1/files/a.xml', here)?.origin).toBe('https://app.openfatture.com');
    for (const link of ['javascript:alert(1)', 'data:text/html,x', 'http://bucket.s3.eu-south-1.amazonaws.com/a.xml?X-Amz-Signature=x', '//evil.example/a.xml', 'https://evil.example/a.xml',
      'https://amazonaws.com.evil.example/a.xml', 'https://bucket.s3.eu-south-1.amazonaws.com/a.xml', 'https://bucket.s3.eu-south-1.amazonaws.com:8443/a.xml?X-Amz-Signature=x',
      'https://x.s3.eu-south-1.amazonaws.com@evil.example/a.xml?X-Amz-Signature=x', 'https://abc.execute-api.eu-south-1.amazonaws.com/a?X-Amz-Signature=x', 'https://a.elb.amazonaws.com/a?X-Amz-Signature=x']) expect(downloadable(link, here), link).toBeUndefined();
  });
});

describe('the status timeline', () => {
  const invoice = (status: Invoice['status'], sdi: Partial<NonNullable<Invoice['sdi']>> | null, more: object = {}) => ({ status, livemode: false, customer_details: { type: 'it_business' }, finalized_at: '2026-12-08T09:00:00.000Z', sdi: sdi && { phase: null, sent_at: '2026-12-08T09:01:00.000Z', ...sdi }, ...more } as unknown as Invoice);
  const states = (value: Invoice) => timelineOf(value).map(step => `${step.key}:${step.state}`);
  it('follows the best attempt from finalized to the outcome', () => {
    expect(states(invoice('finalized', null))).toEqual(['finalized:done', 'queued:current', 'in_flight:todo', 'submitted:todo', 'outcome:todo']);
    expect(states(invoice('submitting', { phase: 'queued' }))).toEqual(['finalized:done', 'queued:current', 'in_flight:todo', 'submitted:todo', 'outcome:todo']);
    expect(states(invoice('submitting', { phase: 'in_flight' }))).toEqual(['finalized:done', 'queued:done', 'in_flight:current', 'submitted:todo', 'outcome:todo']);
    expect(states(invoice('submitted', {}))).toEqual(['finalized:done', 'queued:done', 'in_flight:done', 'submitted:current', 'outcome:todo']);
    expect(states(invoice('delivered', { delivered_at: '2026-12-08T09:01:05.000Z' }))).toEqual(['finalized:done', 'queued:done', 'in_flight:done', 'submitted:done', 'outcome:done']);
    expect(states(invoice('rejected', {}))).toEqual(['finalized:done', 'queued:done', 'in_flight:done', 'submitted:done', 'outcome:failed']);
    expect(states(invoice('transmission_failed', {}))).toEqual(['finalized:done', 'queued:done', 'in_flight:done', 'outcome:failed']);
  });
  it('says the simulator answered in test mode, and that SdI does not deliver to a customer abroad', () => {
    const outcome = (value: Invoice) => timelineOf(value).at(-1)!.title;
    expect(outcome(invoice('delivered', {}))).toBe('invoices.timeline.test.delivered');
    expect(outcome(invoice('delivered', {}, { livemode: true }))).toBe('invoices.timeline.delivered');
    expect(outcome(invoice('delivered', {}, { customer_details: { type: 'foreign_business' } }))).toBe('invoices.timeline.test.deliveredForeign');
    expect(statusKey('delivered')).toBe('invoices.status.delivered');
    expect(statusKey('on_hold', 'explain')).toBe('invoices.explain.unknown');
    // A sent test invoice's label is the simulator's, with no claim of fiscal issuance.
    expect(statusLabel('not_delivered', false)).toBe('invoices.statusTest.not_delivered');
    expect(statusLabel('not_delivered', true)).toBe('invoices.status.not_delivered');
    expect(statusLabel('delivered', true, true)).toBe('invoices.status.deliveredForeign');
    expect(statusLabel('finalized', false)).toBe('invoices.status.finalized');
  });
  it('reads an invoice in transmission often at first, then less often, and not before a later scheduled send', () => {
    const query = (status: Invoice['status'], reads: number, scheduled: string | null = null) => ({ state: { data: { status, sdi: { scheduled_for: scheduled } }, dataUpdateCount: reads } }) as never;
    expect(pollEvery(query('submitting', 1))).toBe(1500);
    expect(pollEvery(query('submitted', 30))).toBe(5000);
    expect(pollEvery(query('submitted', 100))).toBe(60_000);
    expect(pollEvery(query('delivered', 1))).toBe(false);
    expect(pollEvery(query('submitting', 1, '2026-12-08T10:00:20.000Z'), Date.parse('2026-12-08T10:00:00.000Z'))).toBe(20_000);
  });
  it('a corrected rejection finalized again waits to be sent, whatever its earlier attempts', () => {
    expect(states(invoice('finalized', { best_attempt: 1 }))).toEqual(['finalized:done', 'queued:current', 'in_flight:todo', 'submitted:todo', 'outcome:todo']);
  });
  it('simulates an outcome only when one is chosen; a rejection carries an official SdI code', () => {
    expect(scenarioOf('auto')).toBeUndefined();
    expect(scenarioOf('delayed')).toEqual({ outcome: 'RC', delay: 'PT2H' });
    expect(scenarioOf('RC')).toEqual({ outcome: 'RC' });
    expect(scenarioOf('NS')).toEqual({ outcome: 'NS', errors: ['00305'] });
  });
});

describe('personal live confirmations', () => {
  const draft = { ...storedDraft({
    customer: { type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: '01234567897',
      address: { street: 'Via degli Esempi', postal_code: '20100', city: 'Milano', province: 'MI' },
      delivery: { recipient_code: 'ABC1234' } },
    lines: [{ description: 'Consulenza', unit_price: '1000.00' }],
  }), livemode: true };
  const canonical = { bytes: 1900, sha256: 'a'.repeat(64), created: draft.created, downloaded_at: null };
  const numbered: Invoice = { ...draft, status: 'finalized', number: '1', version: 4, finalized_at: draft.created, artifacts: { canonical } };
  it('only numbers a live draft and only submits a frozen, numbered file', () => {
    expect(canConfirm(draft, 'number')).toBe(true);
    expect(canConfirm(draft, 'send')).toBe(false);
    expect(canConfirm(numbered, 'number')).toBe(false);
    expect(canConfirm(numbered, 'send')).toBe(true);
    expect(sameDecision(numbered, structuredClone(numbered), 'send')).toBe(true);
    expect(canConfirm({ ...numbered, number: null }, 'send')).toBe(false);
    expect(canConfirm({ ...numbered, artifacts: { canonical: null } }, 'send')).toBe(false);
    expect(canConfirm({ ...numbered, artifacts: { canonical: { ...canonical, downloaded_at: numbered.created } } }, 'send')).toBe(false);
  });
  it('refuses submissions outside the direct, ordinary RF19 path', () => {
    const blocked: Partial<Invoice>[] = [
      { livemode: false }, { tax_regime: 'RF01' }, { document_type: 'TD24' }, { type: 'credit_note' },
      { document_channel: 'paper_health' }, { delivery: { ...draft.delivery, channel: 'pa_office' } },
      { sdi_blocked: true }, { derivation_stale: true }, { exported_at: draft.created },
      { customer_tax_ids: {} }, { customer_tax_ids: { vat: { country: 'IT', id: VAT } } },
      { customer_tax_ids: { tax_code: 'XXXTEST' } }, { delivery: { ...draft.delivery, recipient_code: 'RC00000' } },
      { delivery: { ...draft.delivery, recipient_code: 'MC00000' } }, { fiscal_issuance: 'pending' },
      { fiscal_issuance: 'issued' }, { fiscal_issuance: 'contested' },
      ...[{ operator_alarm: true }, { phase: 'reconciling' }, { adapter: 'sandbox' }].map(patch =>
        ({ sdi: { adapter: 'sdi-direct', ...patch } as Invoice['sdi'] })),
    ];
    for (const patch of blocked) {
      expect(canConfirm({ ...draft, ...patch }, 'number')).toBe(false);
      expect(canConfirm({ ...numbered, ...patch }, 'send')).toBe(false);
    }
    for (const status of ['rejected', 'submitted', 'submitting', 'not_delivered', 'delivered', 'voided', 'transmission_failed'] as const) {
      expect(canConfirm({ ...numbered, status }, 'send')).toBe(false);
    }
  });
  it('checks the complete native DDT partition and stable reservation before either production action', () => {
    const fiscal = { livemode: true, profile: createPresetProfile('srl') } as Profile;
    const origin = { id: 'dbi_' + '1'.repeat(26), review_sha256: '5'.repeat(64), draft_review_hash: '6'.repeat(64) };
    const date = '2026-12-24';
    const note = { number: 'OF-DDT-2026-000001', date, lines: [1] };
    const goods = storedDraft({ customer: draft.customer_details, date, document_type: 'TD24', references: { delivery_notes: [note] },
      lines: [{ description: 'Merce', unit_price: '100.00', quantity: '1.00', vat: { rate: '22.00' } }] }, createPresetProfile('srl'));
    const sale: Invoice = { ...goods, livemode: true, customer: 'cus_' + '2'.repeat(26),
      review_hash: 'a'.repeat(64), origin_deliveries: origin };
    expect(limitedDraft(sale)).toBe(true);
    expect(canConfirm(sale, 'number', fiscal)).toBe(true);
    expect(canConfirm(sale, 'number')).toBe(false);
    expect(canConfirm({ ...sale, number: '20', artifacts: { canonical }, status: 'finalized' }, 'send', fiscal)).toBe(true);
    for (const change of [{ origin_deliveries: undefined }, { origin_deliveries: { ...origin, review_sha256: '' } },
      { references: {} }, { date: '2026-12-25' }, { customer: draft.customer }, { lines: [] },
      ...[{ lines: [2] }, { lines: [1, 1] }, { number: 'external' }, { date: '2026-11-24' }].map(patch =>
        ({ references: { delivery_notes: [{ ...note, ...patch }] } }))]) {
      expect(limitedDraft({ ...sale, ...change })).toBe(false);
      expect(canConfirm({ ...sale, ...change }, 'number', fiscal)).toBe(false);
    }
    expect(sameDecision(sale, { ...sale, origin_deliveries: { ...origin, id: 'dbi_' + '2'.repeat(26) } }, 'number', fiscal)).toBe(false);
    expect(sameDocument(sale, { ...sale, references: { delivery_notes: [{ ...note, number: 'OF-DDT-2026-000002' }] } })).toBe(false);
  });
  it('requires an explicit live company, supported document, enabled regime and unique source for an adjustment', () => {
    const ordinary = createPresetProfile('srl');
    const fiscal = { livemode: true, profile: { ...ordinary, ordinario: { ...ordinary.ordinario, additional_tax_regimes: ['RF11'] } } } as Profile;
    const sale: Invoice = { ...draft, tax_regime: 'RF01', review_hash: 'b'.repeat(64) };
    expect(canConfirm(sale, 'number')).toBe(false);
    expect(canConfirm(sale, 'number', { ...fiscal, livemode: false })).toBe(false);
    expect(canConfirm(sale, 'number', fiscal)).toBe(true);
    expect(canConfirm({ ...sale, document_type: 'TD02' }, 'number', fiscal)).toBe(true);
    const margin: Invoice = { ...sale, tax_regime: 'RF11', operation_regime: 'RF11' };
    expect(canConfirm(margin, 'number', fiscal)).toBe(true);
    const origin_import = { id: 'imp_a', sha256: '1'.repeat(64), review_sha256: '2'.repeat(64) };
    const credit: Invoice = { ...sale, type: 'credit_note', document_type: 'TD04',
      related_document: { number: '1/01', date: sale.date, sdi_id: '157' }, origin_import };
    expect(canConfirm(credit, 'number', fiscal)).toBe(true);
    expect(canConfirm({ ...credit, origin_import: undefined, origin_invoice: 'inv_1' }, 'number', fiscal)).toBe(true);
    for (const invalid of [{ ...margin, operation_regime: undefined }, { ...margin, document_type: 'TD02' },
      { ...margin, tax_regime: 'RF18', operation_regime: 'RF18' }, { ...sale, document_type: 'TD24' },
      { ...sale, review_hash: '' }, { ...sale, origin_import }, { ...credit, origin_import: undefined },
      { ...credit, origin_invoice: 'inv_1' }, { ...credit, type: 'debit_note', document_type: 'TD05' },
      { ...credit, related_document: undefined }, { ...sale, sdi_blocked: true }] as const) {
      expect(canConfirm(invalid, 'number', fiscal)).toBe(false);
    }
    expect(sameDecision(sale, { ...sale, review_hash: '0'.repeat(64) }, 'number', fiscal)).toBe(false);
    expect(sameDecision(credit, { ...credit, origin_import: { ...origin_import, id: 'imp_b' } }, 'number', fiscal)).toBe(false);
  });
  it('rejects a stale preview and a changed recipient, date, revision, file or amount', () => {
    expect(sameDocument(draft, { ...draft, derivation_fingerprint: 'new' })).toBe(false);
    const changed: Partial<Invoice>[] = [
      { id: 'inv_another' }, { number: '2' }, { version: 5 }, { revision: 3 }, { date: '2026-12-09' }, { series: 'X' },
      { delivery: { ...draft.delivery, recipient_code: 'NEW4321' } }, { customer_tax_ids: { tax_code: 'RSSMRA85T10A562S' } },
      { artifacts: { canonical: { ...canonical, sha256: 'b'.repeat(64) } } },
      { totals: { ...draft.totals, amount_payable: '57.00' } }, { totals: { ...draft.totals, document_total: '57.00' } },
    ];
    for (const patch of changed) expect(sameDecision(numbered, { ...numbered, ...patch }, 'send')).toBe(false);
  });
  it('keeps test and live caches disjoint for identical IDs, including previews and transmissions', () => {
    const company = 'cmp_1';
    for (const key of ['invoice', 'preview', 'transmissions', 'customer'] as const) {
      expect(directKeys[key](company, 'same')).not.toEqual(keys[key](company, 'same'));
      expect(directKeys[key](company, 'same')).not.toEqual(directKeys[key]('cmp_2', 'same'));
    }
  });
});
