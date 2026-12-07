import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyEvent, applyOperatorDecision, applyReconcile, applySubmitOutcome, AttemptEventMismatchError, AttemptTransitionError, canSendAgain, deriveTransmission, duplicateOf, newAttempt, nextAction,
  type AttemptState, type ProviderEvent, type SdiError, type TransmissionAttempt,
} from '../src/index.js';

const NOW = new Date('2026-12-01T09:00:00Z');
const SHA = '0'.repeat(64);
const XML = { key: 'k', sha256: SHA, bytes: 1, content_type: 'application/xml' };
const FILE = 'IT01879020517_abc12.xml';
const queued = (number = 1) => newAttempt({ invoice_id: 'inv_1', number, adapter: 'aruba', now: NOW });
const ref = { adapter: 'aruba' as const, file_name: FILE };
const message = (type: 'RC' | 'MC' | 'NS' | 'NE', key: string, errors?: SdiError[], extra: { sdi_id?: string; file_name?: string; hash?: string } = {}): ProviderEvent => ({
  type: 'outbound.message', dedupe_key: key, adapter: 'aruba', occurred_at: NOW.toISOString(), ref,
  message: { type, file_name: extra.file_name ?? `IT01879020517_abc12_${type}_001.xml`, sdi_id: extra.sdi_id ?? '123456789012', xml: XML, ...(extra.hash ? { hash: extra.hash } : {}), ...(errors ? { errors } : {}), ...(type === 'MC' ? { available_at: '2026-12-01' } : {}) },
});
const ns404: SdiError = { code: '00404', description: 'Fattura duplicata', hint: { it: '', en: '' }, origin: 'validator' };
const inState = (state: AttemptState, number: number, extra: Partial<TransmissionAttempt> = {}): TransmissionAttempt => ({ ...queued(number), state, ...extra });
const live = { mode: 'live' } as const;

describe('attempt transitions and the reconciling rule (SEC-06)', () => {
  it('accepted → in flight, then the SdI messages; stale and repeated events are ignored', () => {
    let attempt = applySubmitOutcome(queued(), { kind: 'accepted', ref, accepted_at: NOW.toISOString() }, NOW);
    expect(attempt).toMatchObject({ state: 'in_flight', file_name: FILE });
    attempt = applyEvent(attempt, { type: 'outbound.state', dedupe_key: 's', adapter: 'aruba', occurred_at: NOW.toISOString(), ref: { ...ref, sdi_id: '123456789012' }, state: 'submitted', provider_status: 'Inviata' });
    expect(attempt).toMatchObject({ state: 'submitted', sdi_id: '123456789012' });
    attempt = applyEvent(attempt, message('RC', 'rc'));
    expect(attempt.state).toBe('delivered');
    expect(applyEvent(attempt, message('NS', 'ns', [ns404]))).toBe(attempt);
    expect(applyEvent(attempt, message('RC', 'rc'))).toBe(attempt);
  });

  it('keeps notifications that do not change a final state (PA follow-ups arrive with v1.1)', () => {
    const delivered = applyEvent(inState('submitted', 1, { file_name: FILE }), message('RC', 'rc'));
    const after = applyEvent(delivered, message('NE', 'ne'));
    expect(after.state).toBe('delivered');
    expect(after.notifications.map(entry => entry.type)).toEqual(['RC', 'NE']);
  });

  it('refuses an event that belongs to another file: adapter, file name, IdSdI, receipt name or Hash', () => {
    const attempt = inState('submitted', 1, { file_name: FILE, sdi_id: '123456789012', prepared: XML });
    const field = (event: ProviderEvent) => {
      try {
        applyEvent(attempt, event);
      } catch (error) {
        return error instanceof AttemptEventMismatchError ? error.field : 'other';
      }
      return 'applied';
    };
    expect(field({ ...message('RC', 'a'), adapter: 'sandbox' })).toBe('adapter');
    expect(field({ ...message('RC', 'b'), ref: { ...ref, file_name: 'IT01879020517_zzzzz.xml' } })).toBe('file_name');
    expect(field(message('RC', 'c', undefined, { sdi_id: '999999999999' }))).toBe('sdi_id');
    expect(field(message('RC', 'd', undefined, { file_name: 'IT01879020517_zzzzz_RC_001.xml' }))).toBe('receipt_name');
    expect(field(message('RC', 'e', undefined, { hash: 'f'.repeat(64) }))).toBe('hash');
    expect(field(message('RC', 'f', undefined, { hash: SHA }))).toBe('applied');
  });

  it('unknown → reconcile once; a miss keeps it reconciling with an operator alarm, and it is never resubmitted automatically', () => {
    let attempt = applySubmitOutcome(queued(), { kind: 'unknown', reason: 'timeout' }, NOW);
    expect([attempt.state, nextAction(attempt, NOW)]).toEqual(['reconciling', 'reconcile']);
    attempt = applyReconcile(attempt, { found: null, confidence: 'none' }, NOW);
    expect([attempt.state, attempt.operator_alarm, nextAction(attempt, NOW)]).toEqual(['reconciling', true, 'await_operator']);
    expect(() => applySubmitOutcome(attempt, { kind: 'accepted', ref, accepted_at: '' }, NOW)).toThrow(AttemptTransitionError);
    expect(canSendAgain([attempt], live)).toEqual({ ok: false, reason: 'awaiting_operator' });
    expect(deriveTransmission([attempt])).toMatchObject({ status: 'submitting', phase: 'reconciling', operator_alarm: true, fiscal_issuance: 'pending' });
  });

  it('the operator resubmits the same bytes under the same key, or marks the attempt failed', () => {
    const waiting = applyReconcile(applySubmitOutcome(queued(), { kind: 'unknown', reason: 'timeout' }, NOW), { found: null, confidence: 'none' }, NOW);
    const again = applyOperatorDecision(waiting, 'resubmit_same_bytes', NOW);
    expect(again).toMatchObject({ state: 'queued', idempotency_key: 'inv_1:1', number: 1, operator_alarm: false });
    const failed = applyOperatorDecision(waiting, 'mark_failed', NOW);
    expect(failed).toMatchObject({ state: 'failed', failure: 'operator_marked_failed' });
    expect(canSendAgain([failed], live)).toEqual({ ok: true });
    expect(() => applyOperatorDecision(queued(), 'mark_failed', NOW)).toThrow(AttemptTransitionError);
  });

  it('a certain reconcile match resumes the attempt with the provider\'s file name; a probable one waits for the operator', () => {
    const duplicate = applySubmitOutcome(queued(), { kind: 'duplicate' }, NOW);
    expect([duplicate.state, nextAction(duplicate, NOW)]).toEqual(['reconciling', 'reconcile']);
    expect(applyReconcile(duplicate, { found: { ...ref, sdi_id: '9' }, confidence: 'certain' }, NOW)).toMatchObject({ state: 'in_flight', sdi_id: '9', file_name: FILE, reconcile_attempts: 1 });
    const probable = applyReconcile(duplicate, { found: ref, confidence: 'probable' }, NOW);
    expect(probable).toMatchObject({ state: 'reconciling', operator_alarm: true, candidate: ref });
    expect(nextAction(probable, NOW)).toBe('await_operator');
    expect(() => applyOperatorDecision(probable, 'resubmit_same_bytes', NOW)).toThrow(AttemptTransitionError);
    expect(applyOperatorDecision(probable, 'confirm_candidate', NOW)).toMatchObject({ state: 'in_flight', file_name: FILE, operator_alarm: false });
    expect(applyOperatorDecision(probable, 'reject_candidate', NOW)).toMatchObject({ state: 'reconciling', operator_alarm: true, candidate: undefined });
  });

  it('a deferral waits for retry_at; one only a person can fix waits for the operator', () => {
    const later = applySubmitOutcome(queued(), { kind: 'deferred', reason: 'rate_limited', retry_after_ms: 60_000 }, NOW);
    expect(later).toMatchObject({ state: 'queued', retry_at: '2026-12-01T09:01:00.000Z', defer_reason: 'rate_limited' });
    expect(nextAction(later, NOW)).toBe('wait');
    expect(nextAction(later, new Date('2026-12-01T09:01:00Z'))).toBe('submit');
    const binding = applySubmitOutcome(queued(), { kind: 'deferred', reason: 'binding_inactive' }, NOW);
    expect(nextAction(binding, NOW)).toBe('await_operator');
    expect(nextAction(applyOperatorDecision(binding, 'resume', NOW), NOW)).toBe('submit');
    expect(() => applyOperatorDecision(later, 'resume', NOW)).toThrow(AttemptTransitionError);
  });

  it('rejected fails; a dry run is never an attempt; an asynchronous provider failure clears the alarm', () => {
    expect(applySubmitOutcome(queued(), { kind: 'rejected', issues: [] }, NOW)).toMatchObject({ state: 'failed', failure: 'provider_rejected' });
    expect(() => applySubmitOutcome(queued(), { kind: 'validated', issues: [] }, NOW)).toThrow(AttemptTransitionError);
    const alarmed = inState('reconciling', 1, { operator_alarm: true, reconcile_attempts: 1 });
    expect(applyEvent(alarmed, { type: 'outbound.state', dedupe_key: 'tf', adapter: 'aruba', occurred_at: NOW.toISOString(), ref, state: 'transmission_failed', provider_status: 'Errore elaborazione' }))
      .toMatchObject({ state: 'failed', failure: 'provider_failed', operator_alarm: false });
  });

  it('an RC for a file the operator marked failed still wins: SdI evidence over the provider side', () => {
    const marked = inState('failed', 1, { failure: 'operator_marked_failed' });
    expect(applyEvent(marked, message('RC', 'rc')).state).toBe('delivered');
  });

  it('allows a new attempt after a rejection or a failure; an issued invoice again only in test mode with a test_scenario', () => {
    expect(canSendAgain([], live)).toEqual({ ok: true });
    expect(canSendAgain([inState('rejected', 1)], live)).toEqual({ ok: true });
    expect(canSendAgain([inState('in_flight', 1)], live)).toEqual({ ok: false, reason: 'open_attempt' });
    expect(canSendAgain([inState('delivered', 1)], live)).toEqual({ ok: false, reason: 'already_issued' });
    expect(canSendAgain([inState('delivered', 1)], { mode: 'test' })).toEqual({ ok: false, reason: 'already_issued' });
    expect(canSendAgain([inState('delivered', 1)], { mode: 'test', test_scenario: { outcome: 'NS', errors: ['00404'] } })).toEqual({ ok: true });
  });
});

describe('the NS 00404 duplicate classification', () => {
  it('is a duplicate only on a resubmission with an earlier attempt that may have reached SdI', () => {
    const rejected404 = inState('rejected', 2, { errors: [ns404] });
    expect(duplicateOf(rejected404, [inState('delivered', 1), rejected404])).toBe(1);
    expect(duplicateOf(inState('rejected', 1, { errors: [ns404] }), [])).toBeUndefined();
    // SdI ignores rejected files for 00404, and a provider-refused file never reached SdI: a real rejection.
    expect(duplicateOf(rejected404, [inState('rejected', 1), rejected404])).toBeUndefined();
    expect(duplicateOf(rejected404, [inState('failed', 1, { failure: 'provider_rejected' }), rejected404])).toBeUndefined();
    // A failure reported after the provider accepted the file may have reached SdI.
    expect(duplicateOf(rejected404, [inState('failed', 1, { failure: 'provider_failed' }), rejected404])).toBe(1);
  });

  it('looks up an earlier attempt whose outcome is unknown once; a miss waits for the operator, who may rule a plain rejection', () => {
    const attempts = [inState('failed', 1, { failure: 'operator_marked_failed' }), inState('rejected', 2, { errors: [ns404] })];
    expect(deriveTransmission(attempts)).toMatchObject({ status: 'submitting', phase: 'reconciling', lookup: [1], operator_alarm: false, duplicates: [{ attempt: 2, of: 1 }] });
    expect(canSendAgain(attempts, live)).toEqual({ ok: false, reason: 'open_attempt' });
    expect(applyReconcile(attempts[0]!, { found: ref, confidence: 'certain' }, NOW).state).toBe('in_flight');
    const missed = [applyReconcile(attempts[0]!, { found: null, confidence: 'none' }, NOW), attempts[1]!];
    expect(missed[0]).toMatchObject({ state: 'failed', lookup_missed: true });
    expect(deriveTransmission(missed)).toMatchObject({ status: 'submitting', lookup: [], operator_alarm: true });
    expect(canSendAgain(missed, live)).toEqual({ ok: false, reason: 'awaiting_operator' });
    const dismissed = [missed[0]!, applyOperatorDecision(missed[1]!, 'dismiss_duplicate', NOW)];
    expect(deriveTransmission(dismissed)).toMatchObject({ status: 'rejected', duplicates: [], operator_alarm: false });
    expect(canSendAgain(dismissed, live)).toEqual({ ok: true });
  });
});

// ---------------------------------------------------------------------------------------------
// Property tests: best-attempt monotonicity
// ---------------------------------------------------------------------------------------------

const STATES: AttemptState[] = ['queued', 'in_flight', 'reconciling', 'submitted', 'delivered', 'not_delivered', 'rejected', 'failed'];
const FAILURES = ['provider_rejected', 'provider_failed', 'operator_marked_failed'] as const;
const attemptArb = (number: number) => fc.record({
  state: fc.constantFrom(...STATES), dup: fc.boolean(), failure: fc.constantFrom(...FAILURES),
}).map(({ state, dup, failure }) => inState(state, number, {
  ...(state === 'rejected' ? { errors: dup ? [ns404] : [{ ...ns404, code: '00423' }] } : {}),
  ...(state === 'failed' ? { failure } : {}),
}));
const attemptsArb = fc.integer({ min: 1, max: 6 }).chain(count => fc.tuple(...Array.from({ length: count }, (_, index) => attemptArb(index + 1))));
const RANK = { delivered: 7, not_delivered: 6, submitted: 5, submitting: 4, rejected: 2, transmission_failed: 1 } as const;
const rankOf = (attempts: readonly TransmissionAttempt[]) => {
  const derived = deriveTransmission(attempts)!;
  return derived.status === 'submitting' && derived.phase === 'reconciling' && derived.duplicates.some(entry => entry.attempt === derived.best_attempt) ? 3 : RANK[derived.status];
};

describe('best-attempt derivation: properties', () => {
  it('does not depend on the order of the attempts', () => {
    fc.assert(fc.property(attemptsArb, fc.integer(), (attempts, seed) => {
      const shuffled = [...attempts].sort((a, b) => ((a.number * 7919 + seed) % 13) - ((b.number * 7919 + seed) % 13));
      expect(deriveTransmission(shuffled)).toEqual(deriveTransmission(attempts));
    }));
  });

  it('never lowers the best rank when an attempt is added', () => {
    fc.assert(fc.property(attemptsArb, fc.constantFrom(...STATES), fc.boolean(), fc.constantFrom(...FAILURES), (attempts, state, dup, failure) => {
      const added = inState(state, attempts.length + 1, state === 'rejected' && dup ? { errors: [ns404] } : state === 'failed' ? { failure } : {});
      expect(rankOf([...attempts, added])).toBeGreaterThanOrEqual(rankOf(attempts));
    }));
  });

  it('an NS on any attempt never overrides an RC or MC on another', () => {
    fc.assert(fc.property(attemptsArb, (attempts) => {
      const issued = attempts.some(attempt => attempt.state === 'delivered' || attempt.state === 'not_delivered');
      const derived = deriveTransmission(attempts)!;
      if (issued) expect(['delivered', 'not_delivered']).toContain(derived.status);
      if (issued) expect(derived.fiscal_issuance).toBe('issued');
    }));
  });

  it('never lowers the best rank when an attempt moves forward on the success path', () => {
    const path: AttemptState[] = ['queued', 'in_flight', 'submitted', 'delivered'];
    fc.assert(fc.property(attemptsArb, fc.integer({ min: 0, max: 2 }), (attempts, step) => {
      const target = attempts[attempts.length - 1]!;
      if (!path.includes(target.state) || path.indexOf(target.state) !== step) return;
      const moved = [...attempts.slice(0, -1), { ...target, state: path[step + 1]! }];
      expect(rankOf(moved)).toBeGreaterThanOrEqual(rankOf(attempts));
    }));
  });
});
