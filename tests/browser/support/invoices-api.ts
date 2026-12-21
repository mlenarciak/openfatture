import type { BrowserContext, Page, Route } from '@playwright/test';
import { createPresetProfile, createSyntheticIdentifiers, derive, IT_RULE_PACKS, type Party } from '@openfatture/domain';
import { consentStatus } from './session';

/**
 * The `/v1` API of the invoice workspace (PR-40), in memory, for the browser specs: customers, VIES, the profile, and
 * invoices from draft to the sandbox's answer. Drafts and previews are derived with the domain engine itself (the
 * API's `derive()`), so the totals, the stamp duty and the INPS surcharge the page shows are the real ones. The
 * transmission advances one step each time the page reads the invoice: queued, in flight, received, then the outcome
 * of the send's `test_scenario`, else of the recipient code (RC00000 or another code delivers, none: not delivered).
 * Every identifier is synthetic.
 */
export const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
export const COMPANY = { id: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD', account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCD', display_name: 'Mario Xx', live_status: 'inactive', role: 'owner', sandbox_only: false };
export const CUSTOMER_VAT = createSyntheticIdentifiers(4141).partitaIva();
export const IBAN = 'IT60X0542811101000000123456';
const ME = { object: 'me', credential: { type: 'session' }, user: { subject: 'synthetic-subject' }, locale: 'it', memberships: { accounts: [{ id: COMPANY.account, name: 'Mario Xx', kind: 'standard', role: 'account_owner' }], companies: [COMPANY] } };
const profile = (() => { const base = createPresetProfile('forfettario_professional') as Record<string, unknown> & { forfettario: Record<string, unknown> }; return { ...base, forfettario: { ...base.forfettario, inps_recharge: { enabled: true, rate: '4.00' } }, bank_accounts: [{ iban: IBAN, default: true }] }; })();
const SDI_ERROR = { code: '00305', description: '1.4.1.1.2 <IdCodice> non valido', fatturapa_path: 'FatturaElettronicaHeader/CessionarioCommittente/DatiAnagrafici/IdFiscaleIVA/IdCodice', source_url: 'https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/', origin: 'test_scenario' };
const SDI_TEXT = { it: { summary: 'La partita IVA del cliente non risulta in Anagrafe Tributaria.', hint: 'Controlla la partita IVA con il cliente, correggi e invia di nuovo.' }, en: { summary: 'The customer’s VAT number is not in the tax registry.', hint: 'Check the VAT number with the customer, correct it and send again.' } };

type Attempt = { number: number; state: 'queued' | 'in_flight' | 'submitted' | 'delivered' | 'not_delivered' | 'rejected' | 'failed'; outcome: string; test_scenario: Record<string, unknown> | null; created: string };
type Stored = { id: string; status: string; number: string | null; version: number; revision: number; input: Record<string, unknown>; created: string; finalized_at: string | null; attempts: Attempt[]; frozen?: boolean };
export type InvoicesApi = { customers: Record<string, unknown>[]; invoices: Stored[]; requests: { method: string; path: string; body: unknown; ifMatch?: string | null }[] };

const now = () => new Date().toISOString();
let sequence = 0;
const id = (prefix: string) => `${prefix}_01JF9B6Z3V8Q4W2N7R5T${String(++sequence).padStart(6, '0')}`;
const mergePatch = (target: unknown, patch: unknown): unknown => {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return patch;
  const out: Record<string, unknown> = typeof target === 'object' && target !== null && !Array.isArray(target) ? { ...target as Record<string, unknown> } : {};
  for (const [key, value] of Object.entries(patch)) { if (value === null) delete out[key]; else out[key] = mergePatch(out[key], value); }
  return out;
};
const STATUS: Record<Attempt['state'], string> = { queued: 'submitting', in_flight: 'submitting', submitted: 'submitted', delivered: 'delivered', not_delivered: 'not_delivered', rejected: 'rejected', failed: 'transmission_failed' };
const NEXT: Partial<Record<Attempt['state'], (attempt: Attempt) => Attempt['state']>> = {
  queued: attempt => (attempt.outcome === 'TF' ? 'failed' : 'in_flight'), in_flight: () => 'submitted',
  submitted: attempt => (attempt.outcome === 'RC' ? 'delivered' : attempt.outcome === 'MC' ? 'not_delivered' : 'rejected'),
};

export async function mockInvoicesApi(target: Page | BrowserContext, options: { seed?: (api: InvoicesApi) => void; role?: 'owner' | 'viewer'; direct?: boolean } = {}): Promise<InvoicesApi> {
  // The direct fixture intercepts only live requests, with an independent, in-memory store.
  const livemode = options.direct === true;
  const adapter = livemode ? 'sdi-direct' : 'sandbox';
  const api: InvoicesApi = { customers: [], invoices: [], requests: [] };
  options.seed?.(api);
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: status >= 400 ? 'application/problem+json' : 'application/json', body: JSON.stringify(body) });
  const problem = (route: Route, status: number, code: string, detail: string, errors?: unknown[]) => json(route, { type: `https://openfatture.com/problems/${code}`, title: code, status, code, detail, retryable: false, request_id: 'req_synthetic', ...(errors ? { errors } : {}) }, status);
  const partyOf = (customer: unknown) => (typeof customer === 'string' ? api.customers.find(item => item.id === customer) : customer) as Record<string, unknown> | undefined;
  const derived = (input: Record<string, unknown>, locale: 'it' | 'en') => {
    const party = partyOf(input.customer);
    const { object: _o, id: _i, livemode: _l, created: _c, updated: _u, client_reference_id: _r, ...customer } = party ?? {};
    const result = derive(input, { profile: profile as never, ...(typeof input.customer === 'string' ? { customer: customer as unknown as Party } : {}), rules: IT_RULE_PACKS, today: TODAY as `${number}-${number}-${number}` });
    return { result, document: result.invoice && { ...result.invoice, customer: input.customer, defaults_applied: result.defaults_applied.map(entry => ({ ...entry, explanation: entry.explanation[locale] })), warnings: [] } };
  };
  const sdiOf = (stored: Stored, locale: 'it' | 'en') => {
    if (!stored.attempts.length) return null;
    const best = stored.attempts.at(-1)!;
    return {
      phase: best.state === 'queued' || best.state === 'in_flight' ? best.state : null, scheduled_for: null, best_attempt: best.number, attempts: stored.attempts.length, adapter,
      file_name: `IT${'0'.repeat(11)}_0000${best.number}.xml`, sdi_id: best.state === 'queued' || best.state === 'in_flight' || best.state === 'failed' ? null : `9000${best.number}`,
      delivered_at: best.state === 'delivered' ? now() : null, available_at: best.state === 'not_delivered' ? TODAY : null,
      errors: best.state === 'rejected' ? [{ ...SDI_ERROR, ...SDI_TEXT[locale] }] : [], issues: best.state === 'failed' ? [{ code: 'test_scenario', message: locale === 'it' ? 'Trasmissione non riuscita, simulata dalla sandbox.' : 'Transmission failed, simulated by the sandbox.' }] : [],
      operator_alarm: false, sent_at: stored.attempts[0]!.created,
    };
  };
  const present = (stored: Stored, locale: 'it' | 'en') => {
    const { document } = derived(stored.input, locale);
    const finalized = stored.status !== 'draft';
    return {
      object: 'invoice', id: stored.id, livemode, status: stored.status, number: stored.number, version: stored.version, revision: stored.revision, created: stored.created, updated: now(),
      finalized_at: stored.finalized_at, exported_at: null, fiscal_issuance: ['delivered', 'not_delivered'].includes(stored.status) ? 'issued' : ['submitting', 'submitted'].includes(stored.status) ? 'pending' : 'not_issued',
      sdi: sdiOf(stored, locale), ...document, derivation_stale: false, artifacts: { canonical: finalized ? { sha256: 'a'.repeat(64), bytes: 2048, created: stored.finalized_at, downloaded_at: null } : null },
    };
  };
  const refused = (route: Route, errors: readonly { code: string; pointer: string }[]) => problem(route, 422, 'validation_failed', 'Alcuni dati non sono validi.', errors.map(error => ({ pointer: error.pointer, code: error.code, detail: `${error.code} (${error.pointer})` })));
  const finalize = (stored: Stored) => {
    if (!stored.number) stored.number = String(api.invoices.filter(item => item.number).length + 1);
    stored.input = { ...stored.input, date: stored.input.date ?? TODAY };
    stored.status = 'finalized'; stored.finalized_at = now(); stored.version += 1;
  };
  const handler = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (livemode && (request.headers()['openfatture-mode'] !== 'live' || !/^\/v1\/(customers|invoices)(\/|$)/.test(url.pathname))) return route.fallback();
    const method = request.method();
    if (livemode && request.headers()['openfatture-company'] !== COMPANY.id) return problem(route, 403, 'wrong_company', 'Unexpected company');

    const locale = (await request.headerValue('accept-language')) === 'en' ? 'en' : 'it';
    const body = request.postData() ? request.postDataJSON() as Record<string, unknown> : undefined;
    const parts = url.pathname.replace(/^\/v1\//, '').split('/');
    api.requests.push({ method, path: url.pathname + url.search, body, ifMatch: await request.headerValue('if-match') });
    if (url.pathname === '/v1/me/consents') return json(route, consentStatus(true));
    if (url.pathname === '/v1/me/invitations') return json(route, { object: 'invitation_inbox', data: [] });
    if (url.pathname === '/v1/me') return json(route, options.role ? { ...ME, memberships: { accounts: [], companies: [{ ...COMPANY, role: options.role }] } } : ME);
    if (url.pathname === '/v1/company/profile') return json(route, { object: 'fiscal_profile', company: COMPANY.id, livemode, pending_cockpit_cards: [], profile });
    if (url.pathname === '/v1/lookups/vat') return json(route, { object: 'vat_lookup', country: 'IT', vat_number: body!.vat_number, result: 'valid', name: 'CLIENTE SINTETICO SRL', address: 'VIA DEGLI ESEMPI 3\n20100 MILANO MI', message: null, checked_at: now(), cached: false, source_url: 'https://ec.europa.eu/taxation_customs/vies/' });
    if (parts[0] === 'customers') {
      if (method === 'GET' && parts[1]) { const found = api.customers.find(item => item.id === parts[1]); return found ? json(route, found) : problem(route, 404, 'resource_not_found', 'Not found'); }
      if (method === 'GET') { const q = (url.searchParams.get('q') ?? '').toLowerCase(); return json(route, { object: 'list', data: api.customers.filter(item => String(item.name ?? `${item.first_name} ${item.last_name}`).toLowerCase().startsWith(q)), has_more: false, next_cursor: null }); }
      // A PATCH is a JSON Merge Patch, as the API's: objects merge, `null` removes.
      const saved = mergePatch({ object: 'customer', id: parts[1] ?? id('cus'), livemode, client_reference_id: null, created: now(), updated: now(), ...(parts[1] ? api.customers.find(item => item.id === parts[1]) : {}) }, body) as Record<string, unknown>;
      api.customers = [...api.customers.filter(item => item.id !== saved.id), saved];
      return json(route, saved, parts[1] ? 200 : 201);
    }
    if (parts[0] !== 'invoices') return route.fallback();
    if (parts[1] === 'summary') return json(route, { object: 'invoice_summary', livemode, year: Number(TODAY.slice(0, 4)), count: 0, document_total: '0.00', complete: true, by_status: [] });
    if (parts[1] === 'preview' || parts[1] === 'validate') {
      const { result, document } = derived(body!, locale);
      if (parts[1] === 'validate') return json(route, { object: 'invoice_validation', livemode, valid: !!document, errors: result.errors.map(error => ({ pointer: error.pointer, code: error.code, detail: error.code })), warnings: [], xsd_version: '1.2.3', rule_set: 'sdi-1.8.4', xml: `<?xml version="1.0" encoding="UTF-8"?>\n<p:FatturaElettronica versione="FPR12">\n  <Causale>DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI</Causale>\n  <ImportoTotaleDocumento>${document?.totals.document_total}</ImportoTotaleDocumento>\n</p:FatturaElettronica>` });
      return document ? json(route, { object: 'invoice_preview', livemode, ...document }) : refused(route, result.errors);
    }
    if (!parts[1]) {
      if (method === 'GET') return json(route, { object: 'list', data: api.invoices.map(stored => { const full = present(stored, locale) as Record<string, any>; return { ...full, customer_name: full.customer_details.name ?? `${full.customer_details.first_name} ${full.customer_details.last_name}`, series: null, client_reference_id: null }; }), has_more: false, next_cursor: null });
      const { result } = derived(body!, locale);
      if (!result.invoice) return refused(route, result.errors);
      const stored: Stored = { id: id('inv'), status: 'draft', number: null, version: 1, revision: 1, input: body!, created: now(), finalized_at: null, attempts: [] };
      api.invoices.push(stored);
      return json(route, present(stored, locale), 201);
    }
    const stored = api.invoices.find(item => item.id === parts[1]);
    if (!stored) return problem(route, 404, 'resource_not_found', 'Not found');
    const action = parts[2];
    if (!action && method === 'GET') {
      const best = stored.attempts.at(-1);
      const next = best && NEXT[best.state];
      if (best && next && !stored.frozen) { best.state = next(best); stored.status = STATUS[best.state]; stored.version += 1; }
      return json(route, present(stored, locale));
    }
    if (action === 'transmissions') return json(route, { object: 'list', has_more: false, next_cursor: null, data: stored.attempts.map(attempt => ({ object: 'transmission', invoice: stored.id, number: attempt.number, livemode, adapter, state: attempt.state, file_name: `IT${'0'.repeat(11)}_0000${attempt.number}.xml`, sdi_id: attempt.state === 'failed' ? null : `9000${attempt.number}`, provider_state: null, prepared: null, test_scenario: attempt.test_scenario, retry_at: null, defer_reason: null, delivered_at: null, available_at: null, errors: attempt.state === 'rejected' ? [{ ...SDI_ERROR, ...SDI_TEXT[locale] }] : [], issues: [], notifications: [], operator_alarm: false, hash_mismatch: false, created: attempt.created, updated: attempt.created })) });
    if (action === 'xml') return json(route, { object: 'artifact_link', artifact: 'canonical', url: `${url.origin}/__e2e/files/${stored.id}.xml`, file_name: `FV-${stored.number}.xml`, expires_at: new Date(Date.now() + 300_000).toISOString() });
    if (request.headers()['if-match'] && request.headers()['if-match'] !== `"${stored.version}"`) return problem(route, 412, 'precondition_failed', 'precondition_failed');
    if (!action && method === 'PATCH') {
      if (stored.status !== 'draft') return problem(route, 409, 'invoice_not_draft', 'invoice_not_draft');
      const input = mergePatch(stored.input, body) as Record<string, unknown>;
      if (stored.attempts.length && input.date !== stored.input.date) return problem(route, 422, 'validation_failed', 'numbering.date_held', [{ pointer: '/date', code: 'numbering.date_held', detail: 'numbering.date_held' }]);
      const { result } = derived(input, locale);
      if (!result.invoice) return refused(route, result.errors);
      stored.input = input; stored.version += 1;
      return json(route, present(stored, locale));
    }
    // `expected_total` is checked before a number is taken (PR-35a/#41): a different total is `422 total_mismatch`.
    const computed = derived(stored.input, locale).document?.totals.document_total;
    if ((action === 'finalize' || (action === 'send' && body?.finalize)) && body?.expected_total !== undefined && body.expected_total !== computed) {
      return problem(route, 422, 'validation_failed', 'Alcuni dati non sono validi.', [{ pointer: '/expected_total', code: 'total_mismatch', detail: `Il totale calcolato è ${computed}, non ${String(body.expected_total)}.` }]);
    }
    if (action === 'finalize') { finalize(stored); return json(route, present(stored, locale)); }
    if (action === 'reopen') { stored.status = 'draft'; stored.version += 1; stored.revision += 1; return json(route, present(stored, locale)); }
    if (action === 'send') {
      if (stored.status === 'draft' && body?.finalize) finalize(stored);
      if (!['finalized', 'rejected', 'transmission_failed'].includes(stored.status)) return problem(route, 409, 'invoice_not_finalized', 'invoice_not_finalized');
      const scenario = body?.test_scenario as { outcome: string } | undefined;
      const party = partyOf(stored.input.customer) as { delivery?: { recipient_code?: string; pec?: string } } | undefined;
      const auto = party?.delivery?.recipient_code === 'MC00000' ? 'MC' : party?.delivery?.recipient_code || party?.delivery?.pec ? 'RC' : 'MC';
      stored.attempts.push({ number: stored.attempts.length + 1, state: 'queued', outcome: scenario?.outcome ?? auto, test_scenario: scenario ?? null, created: now() });
      stored.status = 'submitting'; stored.version += 1;
      return json(route, { object: 'invoice_send', invoice: stored.id, livemode, status: stored.status, transmission: { number: stored.attempts.length, state: 'queued' } });
    }
    return route.fallback();
  };
  await target.route(/\/v1\/(?:me|company|customers|lookups|invoices)(?:[/?]|$)/, handler);
  await target.route('**/api/companies', route => route.fulfill({ json: [] }));
  await target.route('**/__e2e/files/*', route => route.fulfill({ status: 200, headers: { 'Content-Type': 'application/xml', 'Content-Disposition': 'attachment; filename="FV-1.xml"' }, body: '<?xml version="1.0"?><p:FatturaElettronica/>' }));
  return api;
}

/** A stored invoice in `status`, for the status pages (each status in both languages). */
export function seedInvoice(api: InvoicesApi, status: string, outcome = 'RC') {
  const customer = { object: 'customer', id: id('cus'), livemode: false, type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: CUSTOMER_VAT, address: { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI', country: 'IT' }, delivery: { recipient_code: 'RC00000' }, courtesy_copy: false, is_withholding_agent: true, client_reference_id: null, created: now(), updated: now() };
  api.customers.push(customer);
  const state = (Object.entries(STATUS).find(([, value]) => value === status)?.[0] ?? 'queued') as Attempt['state'];
  const stored: Stored = {
    id: id('inv'), status, number: status === 'draft' ? null : String(api.invoices.length + 1), version: 1, revision: 1, created: now(), finalized_at: status === 'draft' ? null : now(),
    input: { customer: customer.id, date: TODAY, lines: [{ description: 'Consulenza di dicembre', unit_price: '1000.00' }] },
    attempts: ['draft', 'finalized'].includes(status) ? [] : [{ number: 1, state, outcome, test_scenario: null, created: now() }], frozen: true,
  };
  api.invoices.push(stored);
  return stored;
}
