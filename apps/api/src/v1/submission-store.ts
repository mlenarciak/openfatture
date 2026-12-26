/** Test-only ledger. No call to the invoice dispatcher, adapter, queue, or live transmitter profile. */
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import { todayInRome } from '@openfatture/domain';
import { when, type Item } from '@openfatture/storage';
import type { ArtifactStore } from '../artifacts.js';
import { counterKey, keys, stampOf, takeNumberOps, UnitOfWorkConflict, type Storage } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { author, digestOf } from './commercial.js';
import { ulid } from './context.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { sha256, sourceBytes } from './invoice-files.js';
import { compareSubmission } from './invoice-submissions.js';
import { fenceNumber } from './numbering-history.js';
import { assertTrial, conflict, damaged, readTrial, trialFile } from './submission-read.js';
import { fields, type Command } from './submission-schemas.js';

export type Services = { storage: Storage; worker?: FatturapaWorker | undefined; artifacts: ArtifactStore; now: () => Date };
export async function rehearse({ storage, worker, artifacts, now }: Services, access: CompanyAccess, data: Command, locale: Locale) {
  assertTrial(access);
  const { scope } = access;
  const repo = storage.repository;
  const bytes = sourceBytes(data);
  const source = sha256(bytes);
  if (source !== data.expected.source_sha256 || (data.xml !== undefined && data.xml !== bytes.toString('utf8')) ||
      (data.xml_base64 !== undefined && data.xml_base64 !== bytes.toString('base64'))) throw conflict();
  const fileKey = keys.submissionSource(scope, source);
  const reference = keys.submissionReference(scope, sha256(data.client_reference_id));
  const actor = author(access);
  const { corrects, client_reference_id, series, expected, outcome } = data;
  const intent = digestOf({ actor, corrects, client_reference_id, series, expected, outcome });
  async function replay() {
    const saved = await repo.read(scope, fileKey);
    if (!saved) return;
    if (saved.intent !== intent) throw conflict();
    if (typeof saved.id !== 'string') throw damaged();
    const trial = await readTrial(storage, scope, saved.id);
    if (trial.source_sha256 !== source || trial.simulation_sha256 !== saved.simulation_sha256) throw damaged();
    return { data: trial, created: false };
  }
  const recovered = await replay();
  if (recovered) return recovered;
  const stamp = now();
  // Repeat comparison against the same source, actor's company, active profile, imported claims and annual register.
  // If a concurrent caller commits first, a number, NS correction or reference can become unavailable while parsing.
  const attempt = async () => {
    const { review, register, counter, read, previous } = await compareSubmission(storage, worker, access, data, stamp, locale);
    if (!review.matches || !register || register.numbering_authority !== 'erp' || register.default || register.code !== series ||
        !counter || !review.supplier?.vat_number || !review.documents[0]?.document_total ||
        (previous && client_reference_id !== previous.client_reference_id)) throw conflict();
    if (!review.test_marker) throw new ProblemError('validation_failed', { errors: [{
      code: 'invoice_submission.test_marker_required', pointer: data.xml === undefined ? '/xml_base64' : '/xml',
      detail: locale === 'it' ? 'Usa un file di prova con la causale di test OpenFatture.' : 'Use a synthetic file with the OpenFatture test marker in Causale.',
    }] });
    const sequence = previous?.sequence ?? counter.next_invoice_number;
    if (!sequence || (!previous && (read?.opening_id || read?.opening_pending)) || typeof register.version !== 'number') throw conflict();
    const existing = await repo.read(scope, reference);
    if (previous ? existing?.id !== previous.first_attempt : !!existing) throw conflict();
    const id = 'ers_' + ulid(stamp.getTime());
    const year = counter.year;
    const terms = fields.parse({
      object: 'invoice_submission_simulation', id, company: scope.company, livemode: false, simulated: true, dispatch_allowed: false,
      actor, created: stamp.toISOString(), profile_version: review.profile_version, client_reference_id, corrects: corrects ?? null,
      first_attempt: previous?.first_attempt ?? id, attempt: (previous?.attempt ?? 0) + 1, outcome, series, series_id: register.id,
      year, sequence, numbering_authority: 'erp', supplier_vat_number: review.supplier.vat_number, ...expected,
      document_total: review.documents[0].document_total, currency: 'EUR', document_type: 'TD01', test_marker: true,
      simulated_file_sha256: source, bytes: bytes.length, transformation: 'none', schemas: review.schemas,
    });
    const trial = { ...terms, simulation_sha256: digestOf(terms) };
    // A single immutable content address holds both views because their bytes must be identical.
    if (!artifacts.putEvidence) throw damaged();
    try { await artifacts.putEvidence({ company: scope.company, livemode: false, sha256: source }, bytes); }
    catch { throw damaged(); }
    const stored = await trialFile(artifacts, trial);
    if (stored.content_base64 !== bytes.toString('base64')) throw damaged();

    const unit = repo.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
    const tenant = stampOf(scope);
    unit.check(keys.company(scope), when.eq('version', access.company.version), 'company');
    unit.check(keys.profile(scope), when.eq('version', review.profile_version), 'profile');
    unit.check(keys.entity(scope, 'SER', register.id), when.and(when.eq('version', register.version),
      when.eq('code', series), when.eq('numbering_authority', 'erp')), 'writer');
    fenceNumber(unit, scope, trial.supplier_vat_number, year, trial.number);
    if (!previous) {
      unit.include(takeNumberOps(scope, {
        series: register.id, year, sequence, id, date: trial.date, read: read && { next: read.next, ...(read.last_date ? { last_date: read.last_date } : {}) },
      }), 'number');
      unit.put({ ...reference, tenant, id }, { when: when.itemAbsent, label: 'reference' });
    } else {
      if (!read?.last_date) throw conflict();
      unit.check(reference, when.eq('id', previous.first_attempt), 'reference');
      unit.check(keys.numberGuard(scope, register.id, year, sequence), when.eq('owner', previous.first_attempt), 'number');
      unit.check(keys.entity(scope, 'ERP', previous.id), when.and(when.eq('outcome', 'NS'),
        when.eq('simulation_sha256', previous.simulation_sha256)), 'previous');
      unit.check(counterKey(scope, register.id, year), when.and(when.eq('next', read.next), when.eq('last_date', read.last_date),
        when.notExists('opening_pending'), when.notExists('opening_id')), 'counter');
      unit.put({ ...keys.submissionCorrection(scope, previous.id), tenant, id }, { when: when.itemAbsent, label: 'correction' });
    }
    unit.put({ ...keys.entity(scope, 'ERP', id), tenant, ...trial } as Item, { when: when.itemAbsent, label: 'simulation' });
    unit.put({ ...fileKey, tenant, id, intent, simulation_sha256: trial.simulation_sha256 }, { when: when.itemAbsent, label: 'file' });
    if (todayInRome(now()) !== review.reviewed_on) throw conflict();
    await unit.commit({ event: { type: 'invoice_submission.simulated', object: { id } },
      audit: { action: 'test_helper.invoice_submission', target: id,
        details: { outcome, attempt: trial.attempt, simulation_sha256: trial.simulation_sha256 } } });
    return { data: trial, created: true };
  };
  try { return await attempt(); }
  catch (error) {
    if (!(error instanceof UnitOfWorkConflict || error instanceof ProblemError)) throw error;
    const won = await replay();
    if (won) return won;
    if (error instanceof UnitOfWorkConflict) throw conflict();
    throw error;
  }
}
