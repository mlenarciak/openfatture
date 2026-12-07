import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyEvent, applyOperatorDecision, applyReconcile, applySubmitOutcome, AttemptTransitionError, canSendAgain, deriveTransmission, duplicateOf, newAttempt, nextAction,
  type AttemptState, type ProviderEvent, type SdiError, type TransmissionAttempt,
} from '../src/index.js';

const NOW = new Date('2026-12-01T09:00:00Z');
const XML = { key: 'k', sha256: '0'.repeat(64), bytes: 1, content_type: 'application/xml' };
const queued = (number = 1) => newAttempt({ invoice_id: 'inv_1', number, adapter: 'aruba', now: NOW });
const ref = { adapter: 'aruba' as const, file_name: 'IT01879020517_abc12.xml' };
const message = (type: 'RC' | 'MC' | 'NS', key: string, errors?: SdiError[]): ProviderEvent => ({
  type: 'outbound.message', dedupe_key: key, adapter: 'aruba', occurred_at: NOW.toISOString(), ref,
  message: { type, file_name: `x_${type}_001.xml`, sdi_id: '123456789012', xml: XML, ...(errors ? { errors } : {}), ...(type === 'MC' ? { available_on: '2026-12-01' } : {}) },
});
const ns404: SdiError = { code: '00404', description: 'Fattura duplicata', hint: '' };
const inState = (state: AttemptState, number: number, extra: Partial<TransmissionAttempt> = {}): TransmissionAttempt => ({ ...queued(number), state, ...extra });

describe('attempt transitions and the reconciling rule (SEC-06)', () => {
  it('accepted → in flight, then the SdI messages; stale and repeated events are ignored', () => {
    let attempt = applySubmitOutcome(queued(), { kind: 'accepted', ref, accepted_at: NOW.toISOString() }, NOW);
    expect(attempt).toMatchObject({ state: 'in_flight', file_name: ref.file_name });
    attempt = applyEvent(attempt, { type: 'outbound.state', dedupe_key: 's', adapter: 'aruba', occurred_at: NOW.toISOString(), ref: { ...ref, sdi_id: '1' }, state: 'submitted', provider_status: 'Inviata' });
    expect(attempt).toMatchObject({ state: 'submitted', sdi_id: '1' });
    attempt = applyEvent(attempt, message('RC', 'rc'));
    expect(attempt.state).toBe('delivered');
    expect(applyEvent(attempt, message('NS', 'ns', [ns404]))).toBe(attempt);
    expect(applyEvent(attempt, message('RC', 'rc'))).toBe(attempt);
  });

  it('unknown → reconcile once; a miss keeps it reconciling with an operator alarm, and it is never resubmitted automatically', () => {
    let attempt = applySubmitOutcome(queued(), { kind: 'unknown', reason: 'timeout' }, NOW);
    expect([attempt.state, nextAction(attempt)]).toEqual(['reconciling', 'reconcile']);
    attempt = applyReconcile(attempt, { found: null, confidence: 'none' }, NOW);
    expect([attempt.state, attempt.operator_alarm, nextAction(attempt)]).toEqual(['reconciling', true, 'await_operator']);
    expect(() => applySubmitOutcome(attempt, { kind: 'accepted', ref, accepted_at: '' }, NOW)).toThrow(AttemptTransitionError);
    expect(canSendAgain([attempt])).toBe(false);
    expect(deriveTransmission([attempt])).toMatchObject({ status: 'submitting', phase: 'reconciling', operator_alarm: true, fiscal_issuance: 'pending' });
  });

  it('the operator resubmits the same bytes under the same key, or marks the attempt failed', () => {
    const waiting = applyReconcile(applySubmitOutcome(queued(), { kind: 'unknown', reason: 'timeout' }, NOW), { found: null, confidence: 'none' }, NOW);
    const again = applyOperatorDecision(waiting, 'resubmit_same_bytes', NOW);
    expect(again).toMatchObject({ state: 'queued', idempotency_key: 'inv_1:1', number: 1, operator_alarm: false });
    const failed = applyOperatorDecision(waiting, 'mark_failed', NOW);
    expect(failed).toMatchObject({ state: 'failed', failure: 'operator_marked_failed' });
    expect(canSendAgain([failed])).toBe(true);
    expect(() => applyOperatorDecision(queued(), 'mark_failed', NOW)).toThrow(AttemptTransitionError);
  });

  it('a reconcile hit resumes the attempt; Aruba 0034 (duplicate) also reconciles first', () => {
    const duplicate = applySubmitOutcome(queued(), { kind: 'duplicate' }, NOW);
    expect([duplicate.state, nextAction(duplicate)]).toEqual(['reconciling', 'reconcile']);
    expect(applyReconcile(duplicate, { found: { ...ref, sdi_id: '9' }, confidence: 'certain' }, NOW)).toMatchObject({ state: 'in_flight', sdi_id: '9', reconcile_attempts: 1 });
  });

  it('deferred stays queued with a retry time; rejected fails; a dry run is never an attempt', () => {
    expect(applySubmitOutcome(queued(), { kind: 'deferred', reason: 'rate_limited', retry_after_ms: 60_000 }, NOW)).toMatchObject({ state: 'queued', retry_at: '2026-12-01T09:01:00.000Z', defer_reason: 'rate_limited' });
    expect(applySubmitOutcome(queued(), { kind: 'rejected', issues: [] }, NOW)).toMatchObject({ state: 'failed', failure: 'provider_rejected' });
    expect(() => applySubmitOutcome(queued(), { kind: 'validated', issues: [] }, NOW)).toThrow(AttemptTransitionError);
  });

  it('an RC for a file the operator marked failed still wins: SdI evidence over the provider side', () => {
    const marked = inState('failed', 1, { failure: 'operator_marked_failed' });
    expect(applyEvent(marked, message('RC', 'rc')).state).toBe('delivered');
  });
});

describe('the NS 00404 duplicate classification', () => {
  it('is a duplicate only on a resubmission with an earlier attempt that may have reached SdI', () => {
    const rejected404 = inState('rejected', 2, { errors: [ns404] });
    expect(duplicateOf(rejected404, [inState('delivered', 1), rejected404])).toBe(1);
    expect(duplicateOf(inState('rejected', 1, { errors: [ns404] }), [])).toBeUndefined();
    // SdI ignores rejected files for 00404, and a provider-rejected file never reached SdI: a real rejection.
    expect(duplicateOf(rejected404, [inState('rejected', 1), rejected404])).toBeUndefined();
    expect(duplicateOf(rejected404, [inState('failed', 1, { failure: 'provider_rejected' }), rejected404])).toBeUndefined();
  });

  it('points a lookup at an earlier attempt whose outcome is unknown, and keeps the invoice submitting', () => {
    const attempts = [inState('failed', 1, { failure: 'operator_marked_failed' }), inState('rejected', 2, { errors: [ns404] })];
    expect(deriveTransmission(attempts)).toMatchObject({ status: 'submitting', phase: 'reconciling', lookup: [1], duplicates: [{ attempt: 2, of: 1 }] });
    expect(canSendAgain(attempts)).toBe(false);
    expect(applyReconcile(attempts[0]!, { found: ref, confidence: 'certain' }, NOW).state).toBe('in_flight');
  });
});

// ---------------------------------------------------------------------------------------------
// Property tests: best-attempt monotonicity
// ---------------------------------------------------------------------------------------------

const STATES: AttemptState[] = ['queued', 'in_flight', 'reconciling', 'submitted', 'delivered', 'not_delivered', 'rejected', 'failed'];
const attemptArb = (number: number) => fc.record({
  state: fc.constantFrom(...STATES), dup: fc.boolean(), operator: fc.boolean(),
}).map(({ state, dup, operator }) => inState(state, number, {
  ...(state === 'rejected' ? { errors: dup ? [ns404] : [{ code: '00423', description: '', hint: '' }] } : {}),
  ...(state === 'failed' ? { failure: operator ? 'operator_marked_failed' as const : 'provider_rejected' as const } : {}),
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
    fc.assert(fc.property(attemptsArb, fc.constantFrom(...STATES), fc.boolean(), (attempts, state, dup) => {
      const added = inState(state, attempts.length + 1, state === 'rejected' && dup ? { errors: [ns404] } : state === 'failed' ? { failure: 'provider_rejected' } : {});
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
