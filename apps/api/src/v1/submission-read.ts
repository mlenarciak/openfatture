import type { Item } from '@openfatture/storage';
import type { ArtifactStore } from '../artifacts.js';
import { keys, type Storage, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { digestOf } from './commercial.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';
import { fields, simulationFields, type Simulation } from './submission-schemas.js';

export const conflict = () => new ProblemError('invoice_submission_conflict');
export const damaged = () => new ProblemError('service_unavailable');
export function assertTrial(access: CompanyAccess) {
  if (access.scope.mode !== 'test') throw new ProblemError('route_not_found');
  const subject = access.subject;
  if (subject.kind === 'key' && (subject.agent || subject.owner !== 'company' || !subject.scopes)) {
    throw new ProblemError('permission_denied');
  }
}

export function asTrial(scope: TenantScope, raw: Item) {
  const result = simulationFields.safeParse(raw);
  if (!result.success) throw damaged();
  const trial = result.data;
  if (scope.mode !== 'test' || trial.company !== scope.company || raw.sk !== keys.entity(scope, 'ERP', trial.id).sk ||
      trial.simulation_sha256 !== digestOf(fields.parse(trial)) || trial.source_sha256 !== trial.simulated_file_sha256 ||
      trial.year !== Number(trial.date.slice(0, 4)) || trial.number.split('/')[1] !== trial.series ||
      trial.sequence !== Number(trial.number.split('/')[0]) || (trial.attempt === 1) !== (trial.corrects === null) ||
      (trial.first_attempt === trial.id) !== (trial.attempt === 1)) throw damaged();
  return trial;
}

export async function readTrial(storage: Storage, scope: TenantScope, id: string) {
  const raw = await storage.repository.entity(scope, 'ERP', id);
  if (!raw) throw new ProblemError('resource_not_found');
  return asTrial(scope, raw);
}

export async function rejection(storage: Storage, access: CompanyAccess, id: string) {
  assertTrial(access);
  const old = await readTrial(storage, access.scope, id);
  if (old.outcome !== 'NS' || await storage.repository.read(access.scope, keys.submissionCorrection(access.scope, id))) throw conflict();
  return old;
}

export async function trialFile(store: ArtifactStore, trial: Simulation) {
  if (!store.readEvidence) throw damaged();
  let bytes;
  try { bytes = await store.readEvidence({ company: trial.company, livemode: false, sha256: trial.source_sha256 }); }
  catch { throw damaged(); }
  if (!bytes || bytes.length !== trial.bytes || sha256(bytes) !== trial.simulated_file_sha256) throw new ProblemError('evidence_unavailable');
  return { object: 'invoice_submission_file' as const, id: trial.id, company: trial.company, livemode: false as const,
    bytes: trial.bytes, source_sha256: trial.source_sha256, simulated_file_sha256: trial.simulated_file_sha256,
    content_base64: bytes.toString('base64') };
}
