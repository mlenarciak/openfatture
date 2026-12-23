import { afterEach, expect, it, vi } from 'vitest';
import { deadlineClock, remainingAccess } from '../src/features/access/access-clock';
import { initialTerm, romeInstant, termDecision } from '../src/features/access/term';
import type { Me } from '../src/features/access/rights';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const end = '2030-07-01T10:00:00.000Z';
const cutoff = Date.parse(end);

it('checks Rome wall times including midnight, daylight saving gaps and the repeated hour', () => {
  expect(romeInstant('2030-07-01T12:00')).toBe(end);
  expect(romeInstant('2030-07-01T00:00')).toBe('2030-06-30T22:00:00.000Z');
  expect(romeInstant('2030-01-01T00:00')).toBe('2029-12-31T23:00:00.000Z');
  expect(romeInstant('2028-02-29T11:00')).toBe('2028-02-29T10:00:00.000Z');
  for (const value of ['2026-03-29T02:05', '2026-10-25T02:10', '2027-02-29T11:00', '2030-00-31T00:00', '2030-01-01T24:00', '', 'n/a']) {
    expect(romeInstant(value), value).toBeUndefined();
  }
});

it('does not renew expired access or remove a deadline on a role change without review', () => {
  const starts = initialTerm(end);
  expect(termDecision(starts, end, false, 0)).toMatchObject({ end, refused: false });
  expect(termDecision(starts, end, false, cutoff)).toMatchObject({ problem: 'renew', refused: true });
  expect(termDecision(starts, end, true, 0)).toMatchObject({ problem: 'manager', refused: true });
  expect(termDecision(initialTerm(), end, false, cutoff)).toMatchObject({ confirm: true, refused: true });
  expect(termDecision({ ...initialTerm(), confirmed: true }, end, false, cutoff)).toMatchObject({ refused: false, end: undefined });
  expect(termDecision({ ...starts, kind: 'fixed', wall: '2030-07-01T12:00' }, undefined, false, cutoff)).toMatchObject({ problem: 'past', refused: true });
});

it('removes just one company from a multi-company session and rejects malformed deadlines', () => {
  const me = { memberships: { companies: [
    { id: 'ongoing' }, { id: 'ends', access_expires_at: end }, { id: 'bad', access_expires_at: 'unknown' },
  ] } } as Me;
  const before = remainingAccess(me, cutoff - 1);
  expect(before.memberships?.companies.map(c => c.id)).toEqual(['ongoing', 'ends']);
  const after = remainingAccess(before, cutoff);
  expect(after.memberships?.companies.map(c => c.id)).toEqual(['ongoing']);
  expect(remainingAccess(after, cutoff)).toBe(after);
  expect(me.memberships?.companies).toHaveLength(3);
});

it('wakes on the boundary, re-arms long timers, handles a sleeping tab and cleans up subscriptions', () => {
  const window = new EventTarget();
  const document = new EventTarget();
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.useFakeTimers({ now: cutoff - 2_500_000_000 });
  const later = new Date(cutoff + 8_000).toISOString();
  const clock = deadlineClock([later, end, 'invalid']);
  const observed: number[] = [];
  const clear = clock.subscribe(() => observed.push(clock.read()));
  vi.advanceTimersByTime(2_499_999_999);
  expect(clock.read()).toBe(0);
  vi.advanceTimersByTime(1);
  expect(observed.at(-1)).toBe(cutoff);
  vi.setSystemTime(cutoff + 8_500);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(observed.at(-1)).toBe(cutoff + 8_000);
  clear();
  const count = observed.length;
  window.dispatchEvent(new Event('pageshow'));
  expect(observed).toHaveLength(count);
  expect(vi.getTimerCount()).toBe(0);
});
