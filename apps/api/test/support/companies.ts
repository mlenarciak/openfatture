import type { FastifyInstance, InjectOptions } from 'fastify';
import { MemoryKV, when, type Key, type KeyValueStore } from '@openfatture/storage';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import type { InvitationMailer } from '../../src/v1/invitation-mail.js';
import type { SessionOptions } from '../../src/v1/session.js';
import { buildApp } from '../../src/app.js';
import { MemoryStore } from '../../src/store.js';
import { CursorCodec, membershipItems, Repository, tenantScope, type CompanyRole, type Mode } from '../../src/repo/index.js';
import { generateApiKey } from '../../src/v1/api-key-format.js';
import { storedApiKeys, type Principal } from '../../src/v1/auth.js';
import { ulid } from '../../src/v1/context.js';
import { viesClient, type ViesClient } from '../../src/vies.js';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import type { ArtifactStore, FiscalArchive } from '../../src/artifacts.js';

/** The clock of the /v1 company tests: a Monday in December 2026, Europe/Rome. */
export const NOW = new Date('2026-12-07T10:00:00.000Z');
const ids = createSyntheticIdentifiers(4242);
/** A synthetic forfettario professional (checksum-valid, never registered) and a fictional address. */
export const PERSON = Object.freeze({ vat_number: ids.partitaIva(), tax_code: ids.codiceFiscale({ sex: 'F', birth_date: '1991-03-15' }), iban: ids.iban() });

/** What onboarding Path F collects (§2.1.2, §7 phase 1 step 2), as the web app sends it. */
export function pathF(overrides: { profile?: Record<string, unknown>; [field: string]: unknown } = {}) {
  const { profile, ...rest } = overrides;
  return {
    profile: {
      segment: 'forfettario', legal_form: 'individual', tax_regime: 'RF19', activity_kind: 'professional',
      identity: { vat_number: PERSON.vat_number, tax_code: PERSON.tax_code, name: { first_name: 'Giulia', last_name: 'Esempio' } },
      seat: { street: 'Via di Prova', street_number: '12', postal_code: '00100', city: 'Roma', province: 'RM', country: 'IT' },
      contacts: { email: 'giulia@example.invalid' },
      social_security: { scheme: 'gestione_separata' },
      // Path F asks the rivalsa and the stamp duty; the server fills the [U] settings it does not ask.
      forfettario: { inps_recharge: { enabled: true }, stamp_duty_policy: 'charge_customer' },
      bank_accounts: [{ iban: PERSON.iban, default: true }],
      ...profile,
    },
    next_invoice_number: 7,
    ...rest,
  };
}

type KeyPrincipal = Extract<Principal, { type: 'api_key' }>;
/** A `/v1` app on MemoryKV (or `store`), with sessions `Bearer user:<sub>` and API keys registered by `key()`. */
/** A VIES client that never reaches the network: every lookup is `unavailable` unless a test passes its own. */
export const offlineVies = () => viesClient({ fetch: async () => { throw new Error('no network in tests'); } });
export function harness<K extends KeyValueStore = MemoryKV>(store?: K, options: { webhookAlerts?: boolean; recurringDrafts?: boolean; webhooks?: import('../../src/v1/events.js').HookOptions; reviewFiles?: import('../../src/review-files.js').ReviewFiles; fiscalArchive?: FiscalArchive; directSdi?: boolean; recipientCode?: string; sendInvitation?: InvitationMailer; session?: SessionOptions; vies?: ViesClient; worker?: FatturapaWorker; artifacts?: ArtifactStore; now?: Date | (() => Date); dispatchJob?: (key: Key) => void } = {}) {
  const clock = typeof options.now === 'function' ? options.now : () => (options.now as Date | undefined) ?? NOW;
  const kv = store ?? new MemoryKV({ clock: () => clock().getTime() });
  const repository = new Repository(kv, { clock: () => clock().getTime() });
  const resolved = new Map<string, KeyPrincipal>();
  const stored = storedApiKeys(repository, clock);
  const app: FastifyInstance = buildApp({
    ...(options.sendInvitation ? { sendInvitation: options.sendInvitation } : {}), ...(options.session ? { session: options.session } : {}),
    ...(options.webhooks ? { webhooks: options.webhooks } : {}),
    ...(options.reviewFiles ? { reviewFiles: options.reviewFiles } : {}),
    ...(options.fiscalArchive ? { fiscalArchive: options.fiscalArchive } : {}), store: new MemoryStore(),
    ...(options.directSdi ? { env: { WEBHOOK_ALERTS_ENABLED: String(options.webhookAlerts === true), RECURRING_DRAFTS_ENABLED: String(options.recurringDrafts === true), AUTH_MODE: 'cognito', SDI_DIRECT_ENABLED: 'true', SDI_STAGE: 'prod', ...(options.recipientCode ? { SDI_RECIPIENT_CODE: options.recipientCode } : {}) }, authenticate: async () => { throw new Error('Legacy auth disabled in direct SdI tests'); } } : { env: { WEBHOOK_ALERTS_ENABLED: String(options.webhookAlerts === true), RECURRING_DRAFTS_ENABLED: String(options.recurringDrafts === true), AUTH_MODE: 'demo' } }),
    now: clock, ...(options.dispatchJob ? { dispatchJob: options.dispatchJob } : {}),
    storage: { repository, cursors: async () => new CursorCodec(Buffer.alloc(32, 9)) },
    vies: options.vies ?? offlineVies(),
    ...(options.worker ? { fatturapaWorker: options.worker } : {}), ...(options.artifacts ? { artifacts: options.artifacts } : {}),
    verifySession: async token => { const match = /^user:([\w-]+)$/.exec(token); if (!match) throw new Error('invalid'); return { subject: match[1]!, ...(match[1] === 'unverified' ? {} : { verifiedEmail: `${match[1]}@example.invalid` }) }; },
    resolveApiKey: async key => resolved.get(key.secret) ?? stored(key),
  });
  let keys = 0;
  /** Registers an API key (as PR-29 will issue them) and returns its secret. */
  const key = (owner: { account: string; company?: string }, mode: Mode, scopes: readonly string[] | null = null, agent = false) => {
    const secret = generateApiKey(mode);
    resolved.set(secret, { type: 'api_key', mode, keyId: `key_${ulid(NOW.getTime() + ++keys)}`, ...owner, scopes, agent });
    return secret;
  };
  const as = (credential: string, headers: Record<string, string> = {}) => ({ authorization: `Bearer ${credential.startsWith('of_') ? credential : `user:${credential}`}`, ...headers });
  const call = (options: InjectOptions) => app.inject(options);
  /** Creates a company as `sub` and returns it. */
  const create = async (sub: string, body: unknown = pathF(), headers: Record<string, string> = {}) => {
    const response = await call({ method: 'POST', url: '/v1/companies', headers: as(sub, headers), payload: body as Record<string, unknown> });
    if (response.statusCode !== 201) throw new Error(`create: ${response.statusCode} ${response.body}`);
    return response.json() as { id: string; account: string; sandbox_only: boolean };
  };
  /** Makes `sub` a member of a company with `role`, as PR-33's invitations will. */
  const join = async (company: { id: string; account: string; sandbox_only?: boolean }, sub: string, role: CompanyRole) => {
    const scope = tenantScope({ account: company.account, company: company.id, mode: company.sandbox_only ? 'test' : 'live' });
    const unit = repository.unitOfWork(scope, { type: 'user', subject: 'synthetic-admin' }, { administer: 'company', ...(company.sandbox_only ? { sandbox: true } : {}) });
    for (const item of membershipItems(scope, sub, role, NOW.toISOString())) unit.put(item, { when: when.itemAbsent });
    await unit.commit({ event: { type: 'company.updated', object: { object: 'company', id: company.id } }, audit: { action: 'member.add', target: sub } });
  };
  return { app, kv: kv as K, repository, key, as, call, create, join };
}
