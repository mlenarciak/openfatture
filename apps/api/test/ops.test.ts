import { describe, expect, it } from 'vitest';
import { checkCost, costFilter, monthWindow, type CostScope } from '../src/ops/cost.js';
import { costMetrics, noticeMessage, noticeSubject, OpsCheckError, OpsEventError, parseOpsEvent, runDailyChecks, type OpsClients } from '../src/ops/daily.js';
import { checkExpiry, daysLeft, expiryLevel, parseExpiryChecks, shouldNotify, type ExpiryChecks } from '../src/ops/expiry.js';

// Synthetic identifiers only: account 111111111111 and an all-"ab" pin.
const PIN = 'ab'.repeat(32);
const CLOUDFRONT = 'arn:aws:acm:us-east-1:111111111111:certificate/12345678-1234-1234-1234-123456789abc';
const SDI = 'arn:aws:acm:eu-south-1:111111111111:certificate/87654321-4321-4321-4321-cba987654321';
const checks: ExpiryChecks = {
  certificates: [{ arn: CLOUDFRONT, label: 'example.com (CloudFront, us-east-1)' }, { arn: SDI, label: 'sdi.example.com (SdI TEST server, imported)' }],
  pins: [{ sha256: PIN, notAfter: '2026-12-05T10:24:02Z', label: `SdI TEST peer pin ${PIN.slice(0, 12)}` }],
};
const env = {
  STAGE: 'prod', EXPIRY_CHECKS: JSON.stringify(checks), COST_BUDGET_USD: '100', METRIC_NAMESPACE: 'OpenFatture',
  COST_TAG_KEY: 'Application', COST_TAG_VALUE: 'openfatture', COST_STAGE_TAG_KEY: 'Environment', COST_ACCOUNT_ID: '111111111111',
  ALARM_SUBSCRIPTION_EXPECTED: 'true',
};
const scope: CostScope = { tagKey: 'Application', tagValue: 'openfatture', stageTagKey: 'Environment', stage: 'prod', accountId: '111111111111' };
/** What EventBridge delivers for cron(0 6 * * ? *): `time` is the scheduled minute. */
const scheduled = (time: string) => ({ version: '0', id: '00000000-0000-4000-8000-000000000000', 'detail-type': 'Scheduled Event', source: 'aws.events', account: '111111111111', time, region: 'eu-south-1', resources: ['arn:aws:events:eu-south-1:111111111111:rule/x'], detail: {} });

function fakeClients(overrides: Partial<OpsClients> = {}) {
  const published: Array<{ subject: string; message: string }> = [];
  const emitted: string[] = [];
  const regions: string[] = [];
  const filters: unknown[] = [];
  const clients: OpsClients = {
    async describeCertificate(arn, region) {
      regions.push(region);
      return arn === CLOUDFRONT
        ? { notAfter: new Date('2027-05-29T23:59:59Z'), status: 'ISSUED', type: 'AMAZON_ISSUED', renewalEligibility: 'ELIGIBLE' }
        : { notAfter: new Date('2029-11-11T10:00:00Z'), status: 'ISSUED', type: 'IMPORTED', renewalEligibility: 'INELIGIBLE' };
    },
    costBetween: async (_start, _end, filter) => { filters.push(filter); return 12.345; },
    forecastBetween: async (_start, _end, filter) => { filters.push(filter); return 30; },
    inactiveCostTags: async () => [],
    alarmSubscriptions: async () => ({ confirmed: 1, pending: 0, confirmedEmail: 1, pendingEmail: 0, inboxConfirmed: false }),
    publish: async (subject, message) => { published.push({ subject, message }); },
    emit: line => { emitted.push(line); },
    ...overrides,
  };
  return { clients, published, emitted, regions, filters };
}
const failure = (run: Promise<unknown>) => run.then(() => { throw new Error('expected the run to fail'); }, (error: unknown) => error as OpsCheckError);

describe('expiry schedule', () => {
  it('notifies at 30 days, weekly until 7 days, then daily and after expiry', () => {
    const notified = Array.from({ length: 45 }, (_, index) => 40 - index).filter(shouldNotify);
    expect(notified).toEqual([30, 23, 16, 9, 7, 6, 5, 4, 3, 2, 1, 0, -1, -2, -3, -4]);
    expect([31, 30, 8, 7, 0, -1].map(days => expiryLevel(days))).toEqual(['ok', 'warning', 'warning', 'critical', 'critical', 'expired']);
  });

  it('counts UTC calendar days, so the hour of the run does not matter', () => {
    const notAfter = new Date('2026-12-05T10:24:02Z');
    expect(daysLeft(notAfter, new Date('2026-11-30T06:00:00Z'))).toBe(5);
    expect(daysLeft(notAfter, new Date('2026-11-30T23:59:59Z'))).toBe(5);
    expect(daysLeft(notAfter, new Date('2026-12-05T06:00:00Z'))).toBe(0);
    expect(daysLeft(notAfter, new Date('2026-12-06T06:00:00Z'))).toBe(-1);
  });

  it('sends the 30-day notice even when consecutive runs start up to a minute apart', async () => {
    // notAfter falls a few seconds after the run time: elapsed-time counting saw 31, 29, 29 here and skipped 30.
    const pin = { sha256: PIN, notAfter: '2027-01-31T06:00:20Z', label: 'pin' };
    const runs = ['2027-01-01T06:00:05Z', '2027-01-02T06:00:40Z', '2027-01-03T06:00:10Z'];
    const seen = await Promise.all(runs.map(async run => (await checkExpiry({ certificates: [], pins: [pin] }, new Date(run), fakeClients().clients)).items[0]));
    expect(seen.map(item => [item.daysLeft, item.notify])).toEqual([[30, true], [29, false], [28, false]]);
    // Forty consecutive days with a different start second each day: every day value appears exactly once.
    const values = Array.from({ length: 40 }, (_, day) => daysLeft(new Date(pin.notAfter), new Date(Date.UTC(2026, 11, 23 + day, 6, 0, (day * 37) % 60))));
    expect(values).toEqual(Array.from({ length: 40 }, (_, day) => 39 - day));
  });

  it('marks an item expired on its last day once notAfter has passed', async () => {
    const at = async (now: string) => (await checkExpiry({ certificates: [], pins: checks.pins }, new Date(now), fakeClients().clients)).items[0];
    expect(await at('2026-12-05T06:00:00Z')).toMatchObject({ daysLeft: 0, level: 'critical', notify: true });
    expect(await at('2026-12-05T12:00:00Z')).toMatchObject({ daysLeft: 0, level: 'expired', notify: true });
  });
});

describe('ops event', () => {
  it('accepts the scheduled event, a dry run and an explicit manual run only', () => {
    expect(parseOpsEvent(scheduled('2026-11-30T06:00:00Z'))).toEqual({ mode: 'scheduled', now: new Date('2026-11-30T06:00:00Z') });
    expect(parseOpsEvent({ dryRun: true })).toEqual({ mode: 'dry-run' });
    expect(parseOpsEvent({ dryRun: true, now: '2026-12-05T06:00:00Z' })).toEqual({ mode: 'dry-run', now: new Date('2026-12-05T06:00:00Z') });
    expect(parseOpsEvent({ run: true })).toEqual({ mode: 'manual' });
  });

  it('rejects mistyped dry runs and unknown payloads without checking, publishing or emitting anything', async () => {
    const payloads: unknown[] = [{ dryRun: 'true' }, { dryrun: true }, { DryRun: true }, { now: '2026-11-30T06:00:00Z' }, { dryRun: true, extra: 1 }, { run: 'true' }, {}, null, 'dryRun', { ...scheduled('2026-11-30T06:00:00Z'), source: 'custom' }];
    for (const payload of payloads) {
      let described = 0;
      const { clients, published, emitted } = fakeClients({ describeCertificate: async () => { described += 1; return {}; } });
      const error = await runDailyChecks(payload, env, clients, () => new Date('2026-11-30T06:00:00Z')).catch(caught => caught);
      expect(error, JSON.stringify(payload)).toBeInstanceOf(OpsEventError);
      expect((error as Error).message).toContain('{"dryRun":true}');
      expect([described, published.length, emitted.length]).toEqual([0, 0, 0]);
    }
    await expect(runDailyChecks({ dryRun: true, now: 'tomorrow' }, env, fakeClients().clients)).rejects.toThrow(/"now" must be an ISO-8601 UTC timestamp/);
    await expect(runDailyChecks({ dryRun: true, now: '2026-12-05T07:00:00+01:00' }, env, fakeClients().clients)).rejects.toThrow(/"now" must be/);
  });
});

describe('daily ops run', () => {
  it('dry run reports the SdI TEST pin expiry and both ACM certificates without publishing or emitting', async () => {
    const { clients, published, emitted, regions } = fakeClients();
    const report = await runDailyChecks({ dryRun: true, now: '2026-11-30T06:00:00Z' }, env, clients);
    expect(report).toMatchObject({ mode: 'dry-run', dryRun: true, alarmSubscriptions: { confirmed: 1, pending: 0 }, errors: [] });
    expect(report.expiry.find(item => item.kind === 'sdi-test-peer-pin')).toMatchObject({ id: PIN, notAfter: '2026-12-05T10:24:02Z', daysLeft: 5, level: 'critical', notify: true });
    expect(report.expiry.filter(item => item.kind === 'acm-certificate').map(item => item.level)).toEqual(['ok', 'ok']);
    expect(regions.sort()).toEqual(['eu-south-1', 'us-east-1']);
    expect(report.cost).toEqual({ monthStart: '2026-11-01', monthToDateUsd: 12.35, forecastUsd: 42.35, budgetUsd: 100 });
    expect(published).toEqual([]);
    expect(emitted).toEqual([]);
    expect(report.published).toBe(false);
  });

  it('the scheduled run uses the scheduled minute, publishes one bilingual notice and emits the cost metrics', async () => {
    const { clients, published, emitted } = fakeClients();
    const report = await runDailyChecks(scheduled('2026-11-30T06:00:00Z'), env, clients, () => new Date('2026-11-30T11:59:00Z'));
    expect(report).toMatchObject({ mode: 'scheduled', now: '2026-11-30T06:00:00.000Z', published: true });
    expect(published).toHaveLength(1);
    expect(published[0].subject).toBe('[OpenFatture prod] Scadenza/Expiry: 1 elemento/item, 5 giorni/days');
    expect(published[0].message).toContain('- [CRITICO/CRITICAL] SdI TEST peer pin abababababab: scade tra 5 giorni, il 2026-12-05 / expires in 5 days, on 2026-12-05\n  notAfter 2026-12-05T10:24:02Z, ' + PIN);
    expect(published[0].message).toContain('IT: pin in SDI_TEST_PEER_SHA256, ruotalo seguendo infra/SDI-TEST-GATEWAY.md');
    expect(published[0].message).toContain('Cosa fare: rinnova o ruota prima della scadenza');
    expect(published[0].message).not.toContain(CLOUDFRONT);
    const metrics = JSON.parse(emitted[0]);
    expect(metrics).toMatchObject({ Stage: 'prod', CostMonthToDateUsd: 12.35, CostForecastUsd: 42.35 });
    expect(metrics._aws.CloudWatchMetrics[0]).toEqual({ Namespace: 'OpenFatture', Dimensions: [['Stage']], Metrics: [{ Name: 'CostMonthToDateUsd', Unit: 'None' }, { Name: 'CostForecastUsd', Unit: 'None' }] });
  });

  it('a manual {"run":true} is a real run on the current clock and stays quiet when nothing is due', async () => {
    const { clients, published, emitted } = fakeClients();
    const report = await runDailyChecks({ run: true }, env, clients, () => new Date('2026-10-01T06:00:00Z'));
    expect(report).toMatchObject({ mode: 'manual', dryRun: false, now: '2026-10-01T06:00:00.000Z', published: false });
    expect(report.expiry.find(item => item.kind === 'sdi-test-peer-pin')!.daysLeft).toBe(65);
    expect(published).toEqual([]);
    expect(emitted).toHaveLength(1);
  });

  it('pins the notice copy for 1 day, the expiry day and after expiry', async () => {
    const notice = async (time: string) => {
      const { clients, published } = fakeClients();
      await runDailyChecks(scheduled(time), { ...env, EXPIRY_CHECKS: JSON.stringify({ certificates: [], pins: checks.pins }) }, clients);
      return published[0];
    };
    const tomorrow = await notice('2026-12-04T06:00:00Z');
    expect(tomorrow.subject).toBe('[OpenFatture prod] Scadenza/Expiry: 1 elemento/item, 1 giorno/day');
    expect(tomorrow.message).toContain(': scade domani, 2026-12-05 alle 10:24 UTC / expires tomorrow, 2026-12-05 at 10:24 UTC\n');
    const today = await notice('2026-12-05T06:00:00Z');
    expect(today.subject).toBe('[OpenFatture prod] Scadenza/Expiry: 1 elemento/item, scade oggi/expires today');
    expect(today.message).toContain(': scade oggi alle 10:24 UTC / expires today at 10:24 UTC\n');
    expect(today.message.split('\n')[0]).toBe('OpenFatture prod: certificati e pin in scadenza / expiring certificates and pins');
    const after = await notice('2026-12-06T06:00:00Z');
    expect(after.subject).toBe('[OpenFatture prod] Scadenza/Expiry: 1 elemento/item, SCADUTO/EXPIRED');
    expect(after.message).toContain('- [SCADUTO/EXPIRED] SdI TEST peer pin abababababab: scaduto il 2026-12-05 alle 10:24 UTC / expired on 2026-12-05 at 10:24 UTC\n');
    expect(after.message.split('\n')[0]).toBe('OpenFatture prod: certificati e pin scaduti o in scadenza / expired or expiring certificates and pins');
    expect(after.message).toContain('Cosa fare subito: ruota o sostituisci ora');
    expect(after.message).toContain('What to do now: rotate or replace');
    for (const { subject } of [tomorrow, today, after]) expect(subject).toMatch(/^[\x20-\x7e]{1,99}$/);
  });

  it('treats an unusable certificate as critical and names its status, and an unreadable one as an error after the other checks ran', async () => {
    const revoked = fakeClients({ describeCertificate: async () => ({ notAfter: new Date('2028-06-01T00:00:00Z'), status: 'REVOKED' }) });
    const report = await runDailyChecks({ dryRun: true, now: '2026-11-30T06:00:00Z' }, env, revoked.clients);
    const certificates = report.expiry.filter(item => item.kind === 'acm-certificate');
    expect(certificates.map(item => [item.level, item.notify, item.problem])).toEqual([['critical', true, 'REVOKED'], ['critical', true, 'REVOKED']]);
    expect(noticeSubject('prod', certificates)).toBe('[OpenFatture prod] Scadenza/Expiry: 2 elementi/items, STATO/STATUS REVOKED');
    expect(noticeMessage('prod', certificates)).toContain('stato ACM REVOKED: certificato inutilizzabile / ACM status REVOKED: the certificate is unusable');

    const denied = Object.assign(new Error('denied'), { name: 'AccessDeniedException' });
    const failing = fakeClients({ describeCertificate: async () => { throw denied; } });
    const error = await failure(runDailyChecks(scheduled('2026-11-30T06:00:00Z'), env, failing.clients));
    expect(error).toBeInstanceOf(OpsCheckError);
    expect(error.report.errors).toEqual([
      'example.com (CloudFront, us-east-1): DescribeCertificate in us-east-1 failed (AccessDeniedException)',
      'sdi.example.com (SdI TEST server, imported): DescribeCertificate in eu-south-1 failed (AccessDeniedException)',
    ]);
    expect(failing.published).toHaveLength(1);
    expect(failing.emitted).toHaveLength(1);
  });

  it('one malformed EXPIRY_CHECKS entry is an error, and the pin notice still goes out', async () => {
    const bad = { ...env, EXPIRY_CHECKS: JSON.stringify({ ...checks, certificates: [{ arn: CLOUDFRONT.replace('12345678', '1CD10045'), label: 'upper-case' }, checks.certificates[1]] }) };
    const { clients, published } = fakeClients();
    const error = await failure(runDailyChecks(scheduled('2026-11-30T06:00:00Z'), bad, clients));
    expect(error.report.errors).toEqual(['EXPIRY_CHECKS certificates[0] is invalid (arn)']);
    expect(error.report.expiry.map(item => item.label)).toEqual([`SdI TEST peer pin ${PIN.slice(0, 12)}`, 'sdi.example.com (SdI TEST server, imported)']);
    expect(published).toHaveLength(1);
    expect(parseExpiryChecks('not json').errors).toEqual(['EXPIRY_CHECKS is not JSON']);
    expect(parseExpiryChecks(JSON.stringify({ ...checks, extra: [] })).errors).toEqual(['EXPIRY_CHECKS has an unknown key "extra"']);
    expect(parseExpiryChecks(JSON.stringify({ certificates: [], pins: [{ sha256: 'not-a-pin', notAfter: '2026-12-05', label: 'x' }] })).errors).toEqual(['EXPIRY_CHECKS pins[0] is invalid (sha256, notAfter)']);
  });

  it('reports a missing email confirmation even when the queue subscription is active', async () => {
    const pending = fakeClients({ alarmSubscriptions: async () => ({ confirmed: 1, pending: 1, confirmedEmail: 0, pendingEmail: 1, inboxConfirmed: true }) });
    const error = await failure(runDailyChecks(scheduled('2026-11-30T06:00:00Z'), env, pending.clients));
    expect(error.report.errors).toEqual(['Alarms topic: no confirmed email subscription (1 pending confirmation)']);
    expect(pending.published).toHaveLength(1);
    const dev = fakeClients({ alarmSubscriptions: async () => ({ confirmed: 0, pending: 0, confirmedEmail: 0, pendingEmail: 0, inboxConfirmed: false }) });
    await expect(runDailyChecks(scheduled('2026-11-30T06:00:00Z'), { ...env, ALARM_SUBSCRIPTION_EXPECTED: 'false' }, dev.clients)).resolves.toMatchObject({ errors: [] });
    const throttled = fakeClients({ alarmSubscriptions: async () => { throw Object.assign(new Error('x'), { name: 'ThrottledException' }); } });
    expect((await failure(runDailyChecks(scheduled('2026-11-30T06:00:00Z'), env, throttled.clients))).report.errors).toEqual(['Alarms topic: ListSubscriptionsByTopic failed (ThrottledException)']);
  });
});

describe('cost budget metrics', () => {
  it('scopes Cost Explorer to this stage and this account', async () => {
    expect(costFilter(scope)).toEqual({ And: [
      { Tags: { Key: 'Application', Values: ['openfatture'], MatchOptions: ['EQUALS'] } },
      { Tags: { Key: 'Environment', Values: ['prod'], MatchOptions: ['EQUALS'] } },
      { Dimensions: { Key: 'LINKED_ACCOUNT', Values: ['111111111111'], MatchOptions: ['EQUALS'] } },
    ] });
    const { clients, filters } = fakeClients();
    await runDailyChecks({ dryRun: true, now: '2026-11-30T06:00:00Z' }, env, clients);
    expect(filters).toEqual([costFilter(scope), costFilter(scope)]);
    const missing = await failure(runDailyChecks(scheduled('2026-11-30T06:00:00Z'), { ...env, COST_ACCOUNT_ID: undefined }, fakeClients().clients));
    expect(missing.report.errors).toEqual(['Cost Explorer: cost scope incomplete: COST_ACCOUNT_ID']);
  });

  it('uses UTC month boundaries and skips the month-to-date read on the 1st', async () => {
    expect(monthWindow(new Date('2026-12-31T23:30:00Z'))).toEqual({ start: '2026-12-01', today: '2026-12-31', next: '2027-01-01' });
    const calls: string[] = [];
    const { report, errors } = await checkCost(new Date('2026-12-01T06:00:00Z'), { ...fakeClients().clients, costBetween: async (start, end) => { calls.push(`${start}..${end}`); return 5; }, forecastBetween: async () => undefined }, 100, scope);
    expect(calls).toEqual([]);
    expect(errors).toEqual([]);
    expect(report).toEqual({ monthStart: '2026-12-01', monthToDateUsd: 0, budgetUsd: 100, note: 'forecast unavailable (not enough cost history)' });
    expect(JSON.parse(costMetrics('OpenFatture', 'dev', report, new Date(0)))._aws.CloudWatchMetrics[0].Metrics).toEqual([{ Name: 'CostMonthToDateUsd', Unit: 'None' }]);
  });

  it('a forecast that fails for any reason but missing history fails the run, and month-to-date is still emitted', async () => {
    const failing = fakeClients({ forecastBetween: async () => { throw Object.assign(new Error('x'), { name: 'AccessDeniedException' }); } });
    const error = await failure(runDailyChecks(scheduled('2026-11-30T06:00:00Z'), env, failing.clients));
    expect(error).toBeInstanceOf(OpsCheckError);
    expect(error.report.errors).toEqual(['Cost Explorer forecast: AccessDeniedException']);
    expect(error.report.cost).toEqual({ monthStart: '2026-11-01', monthToDateUsd: 12.35, budgetUsd: 100 });
    const metrics = JSON.parse(failing.emitted[0]);
    expect(metrics.CostMonthToDateUsd).toBe(12.35);
    expect(metrics).not.toHaveProperty('CostForecastUsd');
    expect(failing.published).toHaveLength(1);
  });

  it('inactive cost allocation tags fail the run: Cost Explorer would read 0 and the budget alarms stay blind', async () => {
    const inactive = fakeClients({ inactiveCostTags: async keys => keys.filter(key => key === 'Environment') });
    expect((await failure(runDailyChecks(scheduled('2026-11-30T06:00:00Z'), env, inactive.clients))).report.errors).toEqual(['Cost Explorer: cost allocation tag(s) not active, costs read as 0: Environment']);
  });

  it('keeps the expiry notices flowing when Cost Explorer fails', async () => {
    const failing = fakeClients({ costBetween: async () => { throw Object.assign(new Error('x'), { name: 'LimitExceededException' }); } });
    const error = await failure(runDailyChecks(scheduled('2026-11-30T06:00:00Z'), env, failing.clients));
    expect(error.report.errors).toEqual(['Cost Explorer: LimitExceededException']);
    expect(failing.published).toHaveLength(1);
    expect(failing.emitted).toEqual([]);
  });
});
