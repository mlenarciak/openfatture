import { expect, it } from 'vitest';
import { checkedPreference, type Preference } from '@/features/developers/alert-preference';

const owner = { company: 'cmp_01H00000000000000000000000', subject: 'owner', live: false };
const choice = { enabled: true, version: 0, locale: 'it' as const };
const response: Preference = {
  object: 'webhook_notification', company: owner.company, livemode: false, available: true, enabled: true,
  locale: 'it', version: 1, updated: '2026-12-01T10:00:00.000Z', renewal_required: false, verification_pending: false,
  last_attempted_at: null, last_result: null, last_checked_at: null,
};

it('requires a consistent owner alert preference for the requested business and mode', () => {
  expect(checkedPreference(owner, response)).toEqual(response);
  for (const change of [{ company: 'wrong' }, { livemode: true }, { enabled: 0 }, { updated: 'today' }, { version: 0 },
    { renewal_required: true }, { locale: 'xx' }, { last_attempted_at: response.updated }, { last_result: 'accepted' }]) {
    expect(() => checkedPreference(owner, { ...response, ...change } as Preference)).toThrow();
  }
});

it('matches a saved choice to its exact version and does not infer a delivery from an acknowledgement', () => {
  expect(checkedPreference(owner, response, choice)).toMatchObject({ last_result: null });
  for (const change of [{ enabled: false }, { version: 2 }, { locale: 'en' as const }]) {
    expect(() => checkedPreference(owner, { ...response, ...change }, choice)).toThrow();
  }
  expect(checkedPreference(owner, { ...response, last_result: 'unconfirmed', last_attempted_at: response.updated,
    last_checked_at: response.updated })).toMatchObject({ last_result: 'unconfirmed' });
});
