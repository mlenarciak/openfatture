import { when, type Item } from '@openfatture/storage';
import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa/test-mode';
import { keys, stampOf, UnitOfWorkConflict, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { author, digestOf } from './commercial.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { damaged, preparePurchase, type Services } from './foreign-review.js';
import type { Draft } from './foreign-schemas.js';
import { readDraft, readSource } from './foreign-store.js';
import { sha256 } from './invoice-files.js';
import { MAX_SIMULATIONS, page, trialFields, type Command, type History, type Simulation } from './self-invoice-schemas.js';

const conflict = () => new ProblemError('self_invoice_simulation_conflict');
function assertSandbox(scope: TenantScope) {
  if (scope.mode !== 'test') throw new ProblemError('route_not_found');
}

function checkHistory(draft: Draft, raw: Item | undefined): History {
  const links = { company: draft.company, foreign_purchase: draft.foreign_purchase, self_invoice: draft.id, review_sha256: draft.review_sha256 };
  if (!raw) return { object: 'self_invoice_simulations', ...links, livemode: false, next_attempt: 1, data: [] };
  const result = page.safeParse(raw);
  if (!result.success || raw.history_sha256 !== digestOf(result.data)) throw damaged();
  const saved = result.data;
  const count = saved.data.length;
  if (!count || saved.next_attempt !== (count === MAX_SIMULATIONS ? null : count + 1)) throw damaged();
  for (const [k, value] of Object.entries(links)) {
    const field = k as keyof typeof links;
    if (saved[field] !== value || saved.data.some(trial => trial[field] !== value)) throw damaged();
  }
  let previous = 0;
  for (const [i, trial] of saved.data.entries()) {
    const sequence = Number(trial.test_number.slice('TEST-AF/'.length));
    if (trial.attempt !== i + 1 || trial.test_year !== Number(draft.date.slice(0, 4)) || previous >= sequence ||
        trial.simulation_sha256 !== digestOf(trialFields.parse(trial))) throw damaged();
    previous = sequence;
  }
  return saved;
}
async function read(services: Services, scope: TenantScope, draft: Draft) {
  const raw = await services.storage.repository.read(scope, keys.selfTrialHistory(scope, draft.id));
  return checkHistory(draft, raw);
}
export async function historyFor(services: Services, scope: TenantScope, id: string) {
  assertSandbox(scope);
  return read(services, scope, await readDraft(services.storage, scope, id));
}
async function storedXML(services: Services, scope: TenantScope, trial: Simulation) {
  const repo = services.storage.repository;
  const [raw, claim] = await Promise.all([
    repo.read(scope, keys.selfTrialFile(scope, trial.self_invoice, trial.attempt)),
    repo.read(scope, keys.selfTrialNumber(scope, trial.test_year, Number(trial.test_number.slice('TEST-AF/'.length)))),
  ]);
  if (claim?.simulation_sha256 !== trial.simulation_sha256 || !raw || raw.simulation_sha256 !== trial.simulation_sha256 || typeof raw.xml !== 'string' ||
      Buffer.byteLength(raw.xml) !== trial.xml.bytes || sha256(raw.xml) !== trial.xml.sha256 ||
      !raw.xml.includes('<Causale>' + TEST_MODE_CAUSALE + '</Causale>') ||
      !raw.xml.includes('<Numero>' + trial.test_number + '</Numero>')) throw damaged();
  return raw.xml;
}
export async function trialXML(services: Services, scope: TenantScope, id: string, attempt: number) {
  const current = await historyFor(services, scope, id);
  const trial = current.data[attempt - 1];
  if (!trial) throw new ProblemError('resource_not_found');
  return storedXML(services, scope, trial);
}

// This is an independent sandbox exercise. A rejection or a successful simulation
// can never update the source, claim an AF number or drive the transmission worker.
export async function simulate(services: Services, ctx: CompanyAccess, id: string, body: Command, locale: Locale) {
  const { scope } = ctx;
  assertSandbox(scope);
  const { storage } = services;
  const repo = storage.repository;
  const actor = author(ctx);
  const draft = await readDraft(storage, scope, id);
  if (body.review_sha256 !== draft.review_sha256) throw conflict();
  const current = await read(services, scope, draft);
  async function replay(history: History) {
    const prior = history.data[body.attempt - 1];
    if (!prior || prior.outcome !== body.outcome || digestOf(prior.actor) !== digestOf(actor)) throw conflict();
    await storedXML(services, scope, prior);
    return { data: prior, created: false };
  }
  if (current.next_attempt !== body.attempt) return replay(current);

  const source = await readSource(storage, scope, draft.foreign_purchase);
  const test_year = Number(draft.date.slice(0, 4));
  const counterKey = keys.selfTrialCounter(scope, test_year);
  const historyKey = keys.selfTrialHistory(scope, id);
  const tenant = stampOf(scope);
  // Reproduce the reviewed example with the current profile on the original review day.
  // Never reuse an earlier worker approval for different bytes.
  const prepared = await preparePurchase(services, ctx, source.purchase, new Date(source.recorded.at), locale);
  if (prepared.preview.review_sha256 !== draft.review_sha256) throw conflict();

  for (let retry = 0; retry < 4; retry++) {
    const counter = await repo.read(scope, counterKey);
    const previous = counter ? counter.sequence : 0;
    if (typeof previous !== 'number' || !Number.isSafeInteger(previous) || previous < (counter ? 1 : 0) ||
        (counter && counter.counter_sha256 !== digestOf({ company: draft.company, test_year, sequence: previous }))) throw damaged();
    if (previous < Number(current.data.at(-1)?.test_number.slice('TEST-AF/'.length) ?? 0)) throw damaged();
    if (previous >= 999999999) throw conflict();
    const sequence = previous + 1;
    const { xml, file: { number, ...file } } = await prepared.render(sequence);
    if (file.bytes > 320 * 1024) throw new ProblemError('payload_too_large');
    // Bind the exact original bytes without bringing any XML parser into the API.
    // The neutral progressive is the last ten alphanumerics of TEST-AF/<n>.
    const progressive = ('TESTAF' + sequence).slice(-10);
    const normalized = xml
      .replace('<ProgressivoInvio>' + progressive + '</ProgressivoInvio>', '<ProgressivoInvio>TESTAF0</ProgressivoInvio>')
      .replace('<Numero>' + number + '</Numero>', '<Numero>TEST-AF/0</Numero>');
    if (!xml.includes('<ProgressivoInvio>' + progressive + '</ProgressivoInvio>') ||
        sha256(normalized) !== draft.example.sha256) throw damaged();
    const fields = trialFields.parse({
      object: 'self_invoice_simulation', company: draft.company, livemode: false, self_invoice: id,
      foreign_purchase: draft.foreign_purchase, review_sha256: draft.review_sha256, simulated: true,
      actor, created: services.now().toISOString(), attempt: body.attempt, outcome: body.outcome,
      test_year, test_number: number, xml: file,
    });
    const data = { ...fields, simulation_sha256: digestOf(fields) };
    const next = { ...current, next_attempt: body.attempt === MAX_SIMULATIONS ? null : body.attempt + 1, data: [...current.data, data] };
    const unit = repo.unitOfWork(scope, ctx.actor, ctx.company.sandbox_only ? { sandbox: true } : {});
    unit.check(keys.company(scope), when.eq('version', ctx.company.version), 'company');
    unit.check(keys.profile(scope), when.eq('version', draft.profile_version), 'profile');
    unit.put({ ...counterKey, tenant, sequence, counter_sha256: digestOf({ company: draft.company, test_year, sequence }) },
      { when: counter ? when.eq('sequence', previous) : when.itemAbsent, label: 'counter' });
    unit.put({ ...keys.selfTrialNumber(scope, test_year, sequence), tenant, simulation_sha256: data.simulation_sha256 },
      { when: when.itemAbsent, label: 'trial' });
    unit.put({ ...historyKey, tenant, ...next, history_sha256: digestOf(next) } as Item,
      { when: current.data.length ? when.eq('history_sha256', digestOf(current)) : when.itemAbsent, label: 'history' });
    unit.put({ ...keys.selfTrialFile(scope, id, body.attempt), tenant, simulation_sha256: data.simulation_sha256, xml },
      { when: when.itemAbsent, label: 'file' });
    try {
      await unit.commit({ event: { type: 'self_invoice.simulated', object: { id } }, audit: { action: 'test_helper.self_invoice', target: id,
        details: { attempt: body.attempt, outcome: body.outcome, simulation_sha256: data.simulation_sha256 } } });
      return { data, created: true };
    } catch (error) {
      if (!(error instanceof UnitOfWorkConflict)) throw error;
      const winner = await read(services, scope, draft);
      if (winner.next_attempt !== body.attempt) return replay(winner);
      if (error.labels.includes('trial') && !error.labels.includes('counter')) throw damaged();
      if (!error.labels.includes('counter') || error.labels.some(label => label !== 'counter' && label !== 'trial')) throw conflict();
    }
  }
  throw conflict();
}
