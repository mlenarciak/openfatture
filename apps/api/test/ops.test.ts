import { describe, expect, it } from 'vitest';
import { checkCost, monthWindow } from '../src/ops/cost.js';
import { costMetrics, noticeSubject, OpsCheckError, runDailyChecks, type OpsClients } from '../src/ops/daily.js';
import { daysLeft, expiryLevel, shouldNotify, type ExpiryChecks } from '../src/ops/expiry.js';

// Synthetic identifiers only: account 111111111111 and an all-"ab" pin.
const PIN = 'ab'.repeat(32);
const CLOUDFRONT = 'arn:aws:acm:us-east-1:111111111111:certificate/12345678-1234-1234-1234-123456789abc';
const SDI = 'arn:aws:acm:eu-south-1:111111111111:certificate/87654321-4321-4321-4321-cba987654321';
const checks: ExpiryChecks = {
  certificates: [{ arn: CLOUDFRONT, label: 'example.com (CloudFront, us-east-1)' }, { arn: SDI, label: 'sdi.example.com (SdI TEST server, imported)' }],
  pins: [{ sha256: PIN, notAfter: '2026-12-05T10:24:02Z', label: `SdI TEST peer pin ${PIN.slice(0, 12)}` }],
};
const env = { STAGE: 'prod', EXPIRY_CHECKS: JSON.stringify(checks), COST_BUDGET_USD: '100', METRIC_NAMESPACE: 'OpenFatture' };

function fakeClients(overrides: Partial<OpsClients> = {}) {
  const published: Array<{ subject: string; message: string }> = [];
  const emitted: string[] = [];
  const regions: string[] = [];
  const clients: OpsClients = {
    async describeCertificate(arn, region) {
      regions.push(region);
      return arn === CLOUDFRONT
        ? { notAfter: new Date('2027-05-29T23:59:59Z'), status: 'ISSUED', type: 'AMAZON_ISSUED', renewalEligibility: 'ELIGIBLE' }
        : { notAfter: new Date('2029-11-11T10:00:00Z'), status: 'ISSUED', type: 'IMPORTED', renewalEligibility: 'INELIGIBLE' };
    },
    costBetween: async () => 12.345,
    forecastBetween: async () => 30,
    publish: async (subject, message) => { published.push({ subject, message }); },
    emit: line => { emitted.push(line); },
    ...overrides,
  };
  return { clients, published, emitted, regions };
}

describe('expiry schedule', () => {
  it('notifies at 30 days, weekly until 7 days, then daily and after expiry', () => {
    const notified = Array.from({ length: 45 }, (_, index) => 40 - index).filter(shouldNotify);
    expect(notified).toEqual([30, 23, 16, 9, 7, 6, 5, 4, 3, 2, 1, 0, -1, -2, -3, -4]);
    expect([31, 30, 8, 7, 0, -1].map(expiryLevel)).toEqual(['ok', 'warning', 'warning', 'critical', 'critical', 'expired']);
  });

  it('counts whole days left from the daily run time', () => {
    const notAfter = new Date('2026-12-05T10:24:02Z');
    expect(daysLeft(notAfter, new Date('2026-11-30T06:00:00Z'))).toBe(5);
    expect(daysLeft(notAfter, new Date('2026-12-05T06:00:00Z'))).toBe(0);
    expect(daysLeft(notAfter, new Date('2026-12-06T06:00:00Z'))).toBe(-1);
  });
});

describe('daily ops run', () => {
  it('dry run reports the SdI TEST pin expiry and both ACM certificates without publishing or emitting', async () => {
    const { clients, published, emitted, regions } = fakeClients();
    const report = await runDailyChecks({ dryRun: true, now: '2026-11-30T06:00:00Z' }, env, clients);
    expect(report.dryRun).toBe(true);
    expect(report.expiry.find(item => item.kind === 'sdi-test-peer-pin')).toMatchObject({ id: PIN, notAfter: '2026-12-05T10:24:02Z', daysLeft: 5, level: 'critical', notify: true });
    expect(report.expiry.filter(item => item.kind === 'acm-certificate').map(item => item.level)).toEqual(['ok', 'ok']);
    expect(regions.sort()).toEqual(['eu-south-1', 'us-east-1']);
    expect(report.cost).toEqual({ monthStart: '2026-11-01', monthToDateUsd: 12.35, forecastUsd: 42.35, budgetUsd: 100 });
    expect(published).toEqual([]);
    expect(emitted).toEqual([]);
    expect(report.published).toBe(false);
  });

  it('publishes one bilingual notice for the due items and emits the cost metrics', async () => {
    const { clients, published, emitted } = fakeClients();
    const report = await runDailyChecks({}, env, clients, () => new Date('2026-11-30T06:00:00Z'));
    expect(report.published).toBe(true);
    expect(published).toHaveLength(1);
    expect(published[0].subject).toBe('[OpenFatture prod] Scadenza/Expiry: 1 item(s), 5 day(s) left');
    expect(published[0].message).toContain('[CRITICO/CRITICAL] SdI TEST peer pin abababababab: 2026-12-05T10:24:02Z (tra 5 giorni / in 5 day(s))');
    expect(published[0].message).not.toContain(CLOUDFRONT);
    const metrics = JSON.parse(emitted[0]);
    expect(metrics).toMatchObject({ Stage: 'prod', CostMonthToDateUsd: 12.35, CostForecastUsd: 42.35 });
    expect(metrics._aws.CloudWatchMetrics[0]).toEqual({ Namespace: 'OpenFatture', Dimensions: [['Stage']], Metrics: [{ Name: 'CostMonthToDateUsd', Unit: 'None' }, { Name: 'CostForecastUsd', Unit: 'None' }] });
  });

  it('ignores "now" outside a dry run and stays quiet when nothing is due', async () => {
    const { clients, published } = fakeClients();
    const report = await runDailyChecks({ now: '2026-11-30T06:00:00Z' }, env, clients, () => new Date('2026-10-01T06:00:00Z'));
    expect(report.now).toBe('2026-10-01T06:00:00.000Z');
    expect(report.expiry.find(item => item.kind === 'sdi-test-peer-pin')!.daysLeft).toBe(65);
    expect(published).toEqual([]);
  });

  it('treats an unusable certificate as critical and an unreadable one as an error after the other checks ran', async () => {
    const revoked = fakeClients({ describeCertificate: async () => ({ notAfter: new Date('2028-01-01T00:00:00Z'), status: 'REVOKED' }) });
    const report = await runDailyChecks({ dryRun: true, now: '2026-11-30T06:00:00Z' }, env, revoked.clients);
    expect(report.expiry.filter(item => item.kind === 'acm-certificate').map(item => [item.level, item.notify])).toEqual([['critical', true], ['critical', true]]);

    const denied = Object.assign(new Error('denied'), { name: 'AccessDeniedException' });
    const failing = fakeClients({ describeCertificate: async () => { throw denied; } });
    const error = await runDailyChecks({}, env, failing.clients, () => new Date('2026-11-30T06:00:00Z')).catch(caught => caught);
    expect(error).toBeInstanceOf(OpsCheckError);
    expect((error as OpsCheckError).report.errors).toEqual([
      'example.com (CloudFront, us-east-1): DescribeCertificate in us-east-1 failed (AccessDeniedException)',
      'sdi.example.com (SdI TEST server, imported): DescribeCertificate in eu-south-1 failed (AccessDeniedException)',
    ]);
    expect(failing.published).toHaveLength(1);
    expect(failing.emitted).toHaveLength(1);
  });

  it('rejects malformed check configuration and invalid dry-run clocks', async () => {
    const { clients } = fakeClients();
    await expect(runDailyChecks({ dryRun: true, now: 'tomorrow' }, env, clients)).rejects.toThrow(/ISO-8601/);
    const bad = { ...env, EXPIRY_CHECKS: JSON.stringify({ ...checks, pins: [{ sha256: 'not-a-pin', notAfter: '2026-12-05', label: 'x' }] }) };
    await expect(runDailyChecks({ dryRun: true }, bad, clients)).rejects.toThrow();
  });
});

describe('cost budget metrics', () => {
  it('uses UTC month boundaries and skips the month-to-date read on the 1st', async () => {
    expect(monthWindow(new Date('2026-12-31T23:30:00Z'))).toEqual({ start: '2026-12-01', today: '2026-12-31', next: '2027-01-01' });
    const calls: string[] = [];
    const report = await checkCost(new Date('2026-12-01T06:00:00Z'), { costBetween: async (start, end) => { calls.push(`${start}..${end}`); return 5; }, forecastBetween: async () => undefined }, 100);
    expect(calls).toEqual([]);
    expect(report).toEqual({ monthStart: '2026-12-01', monthToDateUsd: 0, budgetUsd: 100, note: 'forecast unavailable (not enough cost history)' });
    expect(JSON.parse(costMetrics('OpenFatture', 'dev', report, new Date(0)))._aws.CloudWatchMetrics[0].Metrics).toEqual([{ Name: 'CostMonthToDateUsd', Unit: 'None' }]);
  });

  it('keeps the expiry notices flowing when Cost Explorer fails', async () => {
    const failing = fakeClients({ costBetween: async () => { throw Object.assign(new Error('x'), { name: 'LimitExceededException' }); } });
    const error = await runDailyChecks({}, env, failing.clients, () => new Date('2026-11-30T06:00:00Z')).catch(caught => caught);
    expect((error as OpsCheckError).report.errors).toEqual(['Cost Explorer: LimitExceededException']);
    expect(failing.published).toHaveLength(1);
    expect(failing.emitted).toEqual([]);
    expect(noticeSubject('prod', [{ kind: 'acm-certificate', label: 'x', id: 'x', notAfter: '2026-01-01T00:00:00Z', daysLeft: -3, level: 'expired', notify: true }])).toBe('[OpenFatture prod] Scadenza/Expiry: 1 item(s), expired');
  });
});
