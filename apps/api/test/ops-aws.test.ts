import { DescribeCertificateCommand } from '@aws-sdk/client-acm';
import { GetCostAndUsageCommand, GetCostForecastCommand, ListCostAllocationTagsCommand } from '@aws-sdk/client-cost-explorer';
import { ListSubscriptionsByTopicCommand, PublishCommand } from '@aws-sdk/client-sns';
import { describe, expect, it } from 'vitest';
import { awsOpsClients, opsHandler, type OpsSdk } from '../src/ops/aws.js';
import { costFilter } from '../src/ops/cost.js';
import { OpsCheckError } from '../src/ops/daily.js';

// Synthetic identifiers only: account 111111111111, reserved example.invalid endpoints never appear in the report.
const TOPIC = 'arn:aws:sns:eu-south-1:111111111111:openfatture-prod-alarms';
const CLOUDFRONT = 'arn:aws:acm:us-east-1:111111111111:certificate/12345678-1234-1234-1234-123456789abc';
const SDI = 'arn:aws:acm:eu-south-1:111111111111:certificate/87654321-4321-4321-4321-cba987654321';
const PIN = 'ab'.repeat(32);
const env = {
  STAGE: 'prod', ALARM_TOPIC_ARN: TOPIC, COST_BUDGET_USD: '100', METRIC_NAMESPACE: 'OpenFatture', ALARM_SUBSCRIPTION_EXPECTED: 'true',
  COST_TAG_KEY: 'Application', COST_TAG_VALUE: 'openfatture', COST_STAGE_TAG_KEY: 'Environment', COST_ACCOUNT_ID: '111111111111',
  EXPIRY_CHECKS: JSON.stringify({
    certificates: [{ arn: CLOUDFRONT, label: 'example.com (CloudFront, us-east-1)' }, { arn: SDI, label: 'sdi.example.com (SdI TEST server)' }],
    pins: [{ sha256: PIN, notAfter: '2026-12-05T10:24:02Z', label: `SdI TEST peer pin ${PIN.slice(0, 12)}` }],
  }),
};
const filter = costFilter({ tagKey: 'Application', tagValue: 'openfatture', stageTagKey: 'Environment', stage: 'prod', accountId: '111111111111' });
const sdkError = (name: string) => Object.assign(new Error(`${name} for arn:aws:iam::111111111111:role/x`), { name });

/** A fake SDK: each `send` records the command class and input, and answers per command. */
function fakeSdk(answers: { forecast?: () => unknown; tags?: (token?: string) => unknown; subscriptions?: (token?: string) => unknown } = {}) {
  const sent: Array<{ client: string; command: string; input: any }> = [];
  const client = (name: string) => ({
    async send(command: any) {
      sent.push({ client: name, command: command.constructor.name, input: command.input });
      if (command instanceof DescribeCertificateCommand) return { Certificate: { NotAfter: new Date(command.input.CertificateArn === CLOUDFRONT ? '2027-05-29T23:59:59Z' : '2029-11-11T10:00:00Z'), Status: 'ISSUED', Type: 'IMPORTED', RenewalEligibility: 'INELIGIBLE' } };
      if (command instanceof GetCostAndUsageCommand) return { ResultsByTime: [{ Total: { UnblendedCost: { Amount: '12.345', Unit: 'USD' } } }] };
      if (command instanceof GetCostForecastCommand) return answers.forecast ? answers.forecast() : { Total: { Amount: '30', Unit: 'USD' } };
      if (command instanceof ListCostAllocationTagsCommand) return answers.tags ? answers.tags(command.input.NextToken) : { CostAllocationTags: [{ TagKey: 'Application', Type: 'UserDefined', Status: 'Active' }, { TagKey: 'Environment', Type: 'UserDefined', Status: 'Active' }] };
      if (command instanceof ListSubscriptionsByTopicCommand) return answers.subscriptions ? answers.subscriptions(command.input.NextToken) : { Subscriptions: [{ SubscriptionArn: `${TOPIC}:00000000-0000-4000-8000-000000000001`, Protocol: 'email', Endpoint: 'alarms@example.invalid', TopicArn: TOPIC }] };
      if (command instanceof PublishCommand) return { MessageId: 'm-1' };
      throw new Error(`unexpected ${command.constructor.name}`);
    },
  });
  const acm = new Map<string, ReturnType<typeof client>>();
  const sdk: OpsSdk = { acm: region => acm.get(region) ?? acm.set(region, client(`acm:${region}`)).get(region)!, costExplorer: client('ce'), sns: client('sns') };
  return { sdk, sent };
}
const scheduled = { 'detail-type': 'Scheduled Event', source: 'aws.events', time: '2026-11-30T06:00:00Z', detail: {} };
const silent = { log: () => {}, error: () => {} };

describe('ops Lambda AWS adapter', () => {
  it('sends the expected requests: ACM per Region, Cost Explorer for this stage and account, Publish to the topic', async () => {
    const { sdk, sent } = fakeSdk();
    const emitted: string[] = [];
    const report = await opsHandler(awsOpsClients(sdk, env, line => emitted.push(line)), env, silent)(scheduled);
    expect(report.errors).toEqual([]);
    expect(sent.map(({ client, command }) => `${client} ${command}`)).toEqual([
      'acm:us-east-1 DescribeCertificateCommand', 'acm:eu-south-1 DescribeCertificateCommand',
      'ce GetCostAndUsageCommand', 'ce GetCostForecastCommand', 'ce ListCostAllocationTagsCommand',
      'sns ListSubscriptionsByTopicCommand', 'sns PublishCommand',
    ]);
    const input = (command: string) => sent.find(entry => entry.command === command)!.input;
    expect(input('DescribeCertificateCommand')).toEqual({ CertificateArn: CLOUDFRONT });
    expect(input('GetCostAndUsageCommand')).toEqual({ TimePeriod: { Start: '2026-11-01', End: '2026-11-30' }, Granularity: 'MONTHLY', Metrics: ['UnblendedCost'], Filter: filter });
    expect(input('GetCostForecastCommand')).toEqual({ TimePeriod: { Start: '2026-11-30', End: '2026-12-01' }, Granularity: 'MONTHLY', Metric: 'UNBLENDED_COST', Filter: filter });
    expect(input('ListCostAllocationTagsCommand')).toEqual({ TagKeys: ['Application', 'Environment'], Type: 'UserDefined' });
    expect(input('ListSubscriptionsByTopicCommand')).toEqual({ TopicArn: TOPIC });
    expect(input('PublishCommand')).toMatchObject({ TopicArn: TOPIC, Subject: '[OpenFatture prod] Scadenza/Expiry: 1 elemento/item, 5 giorni/days' });
    expect(report.alarmSubscriptions).toEqual({ confirmed: 1, pending: 0, confirmedEmail: 1, pendingEmail: 0, inboxConfirmed: false });
    expect(JSON.stringify(report)).not.toContain('example.invalid');
    expect(JSON.parse(emitted[0])).toMatchObject({ Stage: 'prod', CostMonthToDateUsd: 12.35, CostForecastUsd: 42.35 });
  });

  it('maps DataUnavailableException to a note and fails on any other forecast error', async () => {
    const unavailable = fakeSdk({ forecast: () => { throw sdkError('DataUnavailableException'); } });
    const report = await opsHandler(awsOpsClients(unavailable.sdk, env, () => {}), env, silent)({ dryRun: true, now: '2026-11-30T06:00:00Z' });
    expect(report.cost).toEqual({ monthStart: '2026-11-01', monthToDateUsd: 12.35, budgetUsd: 100, note: 'forecast unavailable (not enough cost history)' });
    expect(report.errors).toEqual([]);

    const denied = fakeSdk({ forecast: () => { throw sdkError('AccessDeniedException'); } });
    const logged: string[] = [];
    const error = await opsHandler(awsOpsClients(denied.sdk, env, () => {}), env, { log: () => {}, error: line => logged.push(line) })(scheduled).catch(caught => caught);
    expect(error).toBeInstanceOf(OpsCheckError);
    expect((error as OpsCheckError).report.errors).toEqual(['Cost Explorer forecast: AccessDeniedException']);
    // SDK messages can carry account details: only error class names reach the logs.
    expect(logged.join('')).not.toContain('arn:aws:iam');
  });

  it('reports inactive cost allocation tags and counts only confirmed subscriptions, across pages', async () => {
    const { sdk } = fakeSdk({
      tags: token => (token ? { CostAllocationTags: [{ TagKey: 'Environment', Status: 'Inactive' }] } : { CostAllocationTags: [{ TagKey: 'Application', Status: 'Active' }], NextToken: 'p2' }),
      subscriptions: token => (token
        ? { Subscriptions: [{ SubscriptionArn: 'PendingConfirmation', TopicArn: TOPIC, Protocol: 'email', Endpoint: 'b@example.invalid' }] }
        : { Subscriptions: [{ SubscriptionArn: 'Deleted', TopicArn: TOPIC, Protocol: 'email', Endpoint: 'a@example.invalid' }], NextToken: 'p2' }),
    });
    const clients = awsOpsClients(sdk, env, () => {});
    expect(await clients.inactiveCostTags(['Application', 'Environment'])).toEqual(['Environment']);
    expect(await clients.alarmSubscriptions()).toEqual({ confirmed: 0, pending: 1, confirmedEmail: 0, pendingEmail: 1, inboxConfirmed: false });
    await expect(awsOpsClients(sdk, {}, () => {}).publish('s', 'm')).rejects.toThrow(/ALARM_TOPIC_ARN/);
  });

  it('checks the exact queue independently of email and suppresses endpoint details across pages', async () => {
    const inbox = 'arn:aws:sqs:eu-south-1:111111111111:ops-inbox';
    const configured = { ...env, ALARM_INBOX_ARN: inbox };
    const check = async (target: string, addressConfirmed: boolean) => {
      const { sdk } = fakeSdk({ subscriptions: token => token ? {
        Subscriptions: [
          { TopicArn: TOPIC, Protocol: 'sqs', Endpoint: target, SubscriptionArn: TOPIC + ':queue' },
          { TopicArn: TOPIC, Protocol: 'sqs', Endpoint: inbox, SubscriptionArn: 'Deleted' },
          { TopicArn: TOPIC, Protocol: 'lambda', Endpoint: inbox, SubscriptionArn: TOPIC + ':function' },
          { TopicArn: TOPIC + '-other', Protocol: 'sqs', Endpoint: inbox, SubscriptionArn: TOPIC + '-other:queue' },
        ],
      } : {
        Subscriptions: [{ TopicArn: TOPIC, Protocol: 'email', Endpoint: 'private@example.invalid',
          SubscriptionArn: addressConfirmed ? TOPIC + ':email' : 'PendingConfirmation' }], NextToken: 'next',
      } });
      const logged: string[] = [];
      const report = await opsHandler(awsOpsClients(sdk, configured, () => {}), configured, {
        log: line => logged.push(line), error: line => logged.push(line),
      })({ dryRun: true, now: '2026-11-30T06:00:00Z' });
      expect(logged.join('')).not.toMatch(/ops-inbox|example\.invalid|:queue|:email/);
      return report;
    };
    const healthy = await check(inbox, true);
    expect(healthy.errors).toEqual([]);
    expect(healthy.alarmSubscriptions).toEqual({ confirmed: 3, pending: 0, confirmedEmail: 1, pendingEmail: 0, inboxConfirmed: true });
    const pending = await check(inbox, false);
    expect(pending.alarmSubscriptions).toEqual({ confirmed: 2, pending: 1, confirmedEmail: 0, pendingEmail: 1, inboxConfirmed: true });
    expect(pending.errors).toEqual(['Alarms topic: no confirmed email subscription (1 pending confirmation)']);
    const missing = await check(inbox + '-other', true);
    expect(missing.errors).toEqual(['Alarms topic: the configured inbox queue has no confirmed subscription']);
    expect((await check(inbox + '-other', false)).errors).toEqual([...pending.errors, ...missing.errors]);
  });

  it('rejects an incomplete subscription listing instead of reporting partial results', async () => {
    const { sdk, sent } = fakeSdk({ subscriptions: () => ({ NextToken: 'again' }) });
    await expect(awsOpsClients(sdk, env).alarmSubscriptions()).rejects.toThrow(/page limit/);
    expect(sent).toHaveLength(10);
  });

  it('rejects an unrecognised payload before any AWS request', async () => {
    const { sdk, sent } = fakeSdk();
    await expect(opsHandler(awsOpsClients(sdk, env, () => {}), env, silent)({ dryRun: 'true' })).rejects.toThrow(/Nothing was checked, published or emitted/);
    expect(sent).toEqual([]);
  });
});
