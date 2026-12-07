/**
 * Test-mode renders for the sandbox tests: a forfettario issuer (developer preset, synthetic identity) invoicing a
 * synthetic business or private customer. Every identity is synthetic and every address fictional.
 */
import { createPresetProfile, createSyntheticIdentifiers, derive, partySchema, rulePackFor, type PartyInput } from '@openfatture/domain';
import { renderInvoice } from '@openfatture/fatturapa';
import { idempotencyKey, MemoryArtifactStore, MemorySandboxRegistry, sandboxProvider, type SandboxContext, type Submission } from '../src/index.js';

export const TODAY = '2026-12-01' as const;
export const RECEIVED = new Date('2026-12-01T09:00:00Z');
const ids = createSyntheticIdentifiers(2201);
export const CUSTOMER_VAT = ids.partitaIva();
export const PRIVATE_TAX_CODE = ids.codiceFiscale({ sex: 'F', birth_date: '1990-03-04' });
const ADDRESS = { street: 'Via del Collaudo', street_number: '3', postal_code: '20121', city: 'Milano', province: 'MI' } as const;

export const business = (extra: Partial<PartyInput> = {}) => partySchema.parse({ type: 'it_business', name: 'Cliente Sandbox SRL', vat_number: CUSTOMER_VAT, address: ADDRESS, delivery: { recipient_code: 'RC00000' }, ...extra });
export const privatePerson = (tax_code = PRIVATE_TAX_CODE) => partySchema.parse({ type: 'it_individual', first_name: 'Giulia', last_name: 'Sandbox', tax_code, address: ADDRESS });

/** A FPR12 render for `customer`: test mode (the SEC-02 marker included) unless `mode` says live. */
export function render(customer = business(), options: { readonly number?: string; readonly date?: typeof TODAY; readonly unit_price?: string; readonly mode?: 'test' | 'live' } = {}): Uint8Array {
  const profile = createPresetProfile('forfettario_professional', { seed: 22 });
  const input = { customer: 'cus_01SANDBOX', date: options.date ?? TODAY, lines: [{ description: 'Consulenza di prova', unit_price: options.unit_price ?? '500.00' }] };
  const derived = derive(input, { profile, customer, rules: rulePackFor(TODAY), today: options.date ?? TODAY });
  if (!derived.invoice) throw new Error(JSON.stringify(derived.errors));
  const result = renderInvoice({ invoice: derived.invoice, issuer: profile, number: options.number ?? '7', mode: options.mode ?? 'test' });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return new TextEncoder().encode(result.xml);
}

export const COMPANY = 'cmp_01SANDBOX';

export function context(extra: Partial<SandboxContext> = {}): SandboxContext & { artifacts: MemoryArtifactStore; sandbox: { registry: MemorySandboxRegistry } } {
  return { mode: 'test', clock: () => RECEIVED, artifacts: new MemoryArtifactStore(), sandbox: { company: COMPANY, registry: new MemorySandboxRegistry() }, ...extra } as never;
}

/** prepare(), store the prepared bytes, and the submission the core would build. */
export async function prepared(ctx: SandboxContext, canonical: Uint8Array, invoice_id = 'inv_01SANDBOX', attempt = 1): Promise<Submission> {
  const file = await sandboxProvider.prepare({ invoice_id, attempt, canonical }, ctx);
  const ref = await ctx.artifacts.put(file.bytes, 'application/xml');
  return { invoice_id, attempt, idempotency_key: idempotencyKey(invoice_id, attempt), prepared: ref, ...(file.file_name ? { file_name: file.file_name } : {}) };
}
