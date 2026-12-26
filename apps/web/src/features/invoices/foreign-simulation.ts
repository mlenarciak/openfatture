import type { components } from '@/api/v1-schema';
import { unnumberExample } from '@openfatture/domain/self-invoice-example';
import { unwrap } from '@/api/v1-client';
import { byteDigest, checksum } from '@/lib/checksum';
import type { Commercial, Operator } from './commercial-workspace';
import { fingerprint, invalid, validDraft, type Draft } from './foreign-model';

export type Trial = components['schemas']['SelfInvoiceSimulation'];
export type History = components['schemas']['SelfInvoiceSimulationHistory'];
export type Outcome = Trial['outcome'];
export const outcomes = ['NS', 'RC', 'MC'] as const;
export const url = '/v1/test_helpers/self_invoices/{id}/simulations';
export const xml = '/v1/test_helpers/self_invoices/{id}/simulations/{attempt}/xml';

function match(record: History | Trial, draft: Draft) {
  if (!validDraft(draft.id) || record.self_invoice !== draft.id || record.foreign_purchase !== draft.foreign_purchase ||
      !fingerprint(record.review_sha256) || record.review_sha256 !== draft.review_sha256 || record.company !== draft.company ||
      record.livemode !== false || draft.livemode !== false || draft.status !== 'draft' || draft.number !== null) throw invalid();
}
async function inspectTrial(record: Trial, draft: Draft, attempt: number) {
  match(record, draft);
  const { simulation_sha256, ...terms } = record;
  if (record.object !== 'self_invoice_simulation' || record.simulated !== true || record.attempt !== attempt || !Number.isInteger(attempt) || attempt < 1 || attempt > 20 ||
      record.test_year !== Number(draft.date.slice(0, 4)) || !/^TEST-AF\/[1-9]\d{0,8}$/.test(record.test_number) ||
      !outcomes.includes(record.outcome) || !record.actor.id || !Number.isFinite(Date.parse(record.created)) ||
      !record.xml.test_marker || !fingerprint(record.xml.sha256) || !Number.isSafeInteger(record.xml.bytes) ||
      record.xml.bytes <= 0 || record.xml.bytes > 320 * 1024 || !record.xml.schemas.length ||
      simulation_sha256 !== await checksum(terms)) throw invalid();
}
export async function inspectHistory(record: History, draft: Draft) {
  match(record, draft);
  if (record.object !== 'self_invoice_simulations' || record.data.length > 20 ||
      record.next_attempt !== (record.data.length === 20 ? null : record.data.length + 1)) throw invalid();
  let previous = 0;
  for (const [index, trial] of record.data.entries()) {
    await inspectTrial(trial, draft, index + 1);
    const sequence = Number(trial.test_number.slice('TEST-AF/'.length));
    if (sequence <= previous) throw invalid();
    previous = sequence;
  }
  return record;
}

function check(workspace: Commercial, draft: Draft) {
  if (workspace.live || draft.livemode || !workspace.rights.foreign || draft.company !== workspace.company) throw invalid();
}
export async function load(workspace: Commercial, draft: Draft, signal: AbortSignal) {
  check(workspace, draft);
  return inspectHistory(await unwrap(workspace.api.GET(url, { params: { path: { id: draft.id } }, signal })), draft);
}
export async function simulate(workspace: Commercial, owner: Operator, draft: Draft, history: History, outcome: Outcome, signal: AbortSignal) {
  check(workspace, draft);
  await inspectHistory(history, draft);
  const attempt = history.next_attempt;
  if (!attempt || !workspace.rights.recordForeign || !outcomes.includes(outcome)) throw invalid();
  await workspace.operator(signal, owner);
  const trial = await unwrap(workspace.api.POST(url, {
    params: { path: { id: draft.id } }, body: { review_sha256: draft.review_sha256, attempt, outcome, simulation_only: true }, signal,
  }));
  await inspectTrial(trial, draft, attempt);
  if (trial.outcome !== outcome || trial.actor.type !== 'user' || trial.actor.id !== owner.subject) throw invalid();
  const result = await load(workspace, draft, signal);
  if (result.data[attempt - 1]?.simulation_sha256 !== trial.simulation_sha256 ||
      history.data.some((item, index) => item.simulation_sha256 !== result.data[index]?.simulation_sha256)) throw invalid();
  return result;
}

export async function verifyFile(blob: Blob, draft: Draft, trial: Trial) {
  await inspectTrial(trial, draft, trial.attempt);
  if (blob.type.split(';')[0] !== 'application/xml' || blob.size !== trial.xml.bytes ||
      await byteDigest(await blob.arrayBuffer()) !== trial.xml.sha256) throw invalid();
  const original = unnumberExample(await blob.text(), trial.test_number);
  if (!original || await byteDigest(new TextEncoder().encode(original)) !== draft.example.sha256) throw invalid();
}
export async function download(workspace: Commercial, owner: Operator, draft: Draft, trial: Trial, signal: AbortSignal) {
  check(workspace, draft);
  await workspace.operator(signal, owner);
  const blob = await unwrap(workspace.api.GET(xml, { params: { path: { id: draft.id, attempt: String(trial.attempt) } },
    parseAs: 'blob', redirect: 'error', signal }));
  await verifyFile(blob, draft, trial);
  return { blob, name: 'TEST-' + draft.id + '-' + trial.attempt + '.xml' };
}
