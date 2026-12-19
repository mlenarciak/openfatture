import { DescribeCertificateCommand, type DescribeCertificateCommandOutput } from '@aws-sdk/client-acm';
import {
  GetCostAndUsageCommand, GetCostForecastCommand, ListCostAllocationTagsCommand,
  type GetCostAndUsageCommandOutput, type GetCostForecastCommandOutput, type ListCostAllocationTagsCommandOutput,
} from '@aws-sdk/client-cost-explorer';
import { ListSubscriptionsByTopicCommand, PublishCommand, type ListSubscriptionsByTopicCommandOutput } from '@aws-sdk/client-sns';
import { OpsConfigError } from './cost.js';
import { OpsCheckError, runDailyChecks, type OpsClients, type OpsEnv } from './daily.js';

/** The SDK clients behind OpsClients: the Lambda passes real ones (lambda.ts), tests pass fakes with the same `send`. */
export interface SdkClient { send(command: unknown): Promise<any> }
export interface OpsSdk {
  /** An ACM client for the certificate's Region (CloudFront certificates live in us-east-1). */
  acm(region: string): SdkClient;
  /** Cost Explorer has a single endpoint, in us-east-1. */
  costExplorer: SdkClient;
  sns: SdkClient;
}

const amount = (value: string | undefined) => { const parsed = Number(value ?? '0'); return Number.isFinite(parsed) ? parsed : 0; };
/** The topic normally has two subscriptions and the tag query two keys. */
const MAX_PAGES = 10;

/**
 * The AWS side of the ops run. IAM (infra/src/operations.ts) allows only DescribeCertificate on the checked ARNs, the
 * Cost Explorer reads, Publish and ListSubscriptionsByTopic on the alarms topic.
 */
export function awsOpsClients(sdk: OpsSdk, env: Pick<OpsEnv, 'ALARM_TOPIC_ARN' | 'ALARM_INBOX_ARN'>, write: (line: string) => void = line => process.stdout.write(`${line}\n`)): OpsClients {
  const topicArn = () => {
    if (!env.ALARM_TOPIC_ARN) throw new OpsConfigError('ALARM_TOPIC_ARN is not set');
    return env.ALARM_TOPIC_ARN;
  };
  return {
    async describeCertificate(arn, region) {
      const { Certificate: certificate }: DescribeCertificateCommandOutput = await sdk.acm(region).send(new DescribeCertificateCommand({ CertificateArn: arn }));
      return { notAfter: certificate?.NotAfter, status: certificate?.Status, type: certificate?.Type, renewalEligibility: certificate?.RenewalEligibility, renewalStatus: certificate?.RenewalSummary?.RenewalStatus };
    },
    async costBetween(start, end, filter) {
      const result: GetCostAndUsageCommandOutput = await sdk.costExplorer.send(new GetCostAndUsageCommand({ TimePeriod: { Start: start, End: end }, Granularity: 'MONTHLY', Metrics: ['UnblendedCost'], Filter: filter }));
      return (result.ResultsByTime ?? []).reduce((sum, period) => sum + amount(period.Total?.UnblendedCost?.Amount), 0);
    },
    async forecastBetween(start, end, filter) {
      try {
        const result: GetCostForecastCommandOutput = await sdk.costExplorer.send(new GetCostForecastCommand({ TimePeriod: { Start: start, End: end }, Granularity: 'MONTHLY', Metric: 'UNBLENDED_COST', Filter: filter }));
        return amount(result.Total?.Amount);
      } catch (error) {
        // The only benign failure: too little cost history to forecast. Anything else fails the run.
        if ((error as Error).name === 'DataUnavailableException') return undefined;
        throw error;
      }
    },
    async inactiveCostTags(keys) {
      const active = new Set<string>();
      let token: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const result: ListCostAllocationTagsCommandOutput = await sdk.costExplorer.send(new ListCostAllocationTagsCommand({ TagKeys: keys, Type: 'UserDefined', ...(token ? { NextToken: token } : {}) }));
        for (const tag of result.CostAllocationTags ?? []) if (tag.Status === 'Active' && tag.TagKey) active.add(tag.TagKey);
        token = result.NextToken;
        if (!token) break;
      }
      return keys.filter(key => !active.has(key));
    },
    async publish(subject, message) {
      await sdk.sns.send(new PublishCommand({ TopicArn: topicArn(), Subject: subject, Message: message }));
    },
    async alarmSubscriptions() {
      const topic = topicArn();
      const counts = { confirmed: 0, pending: 0, confirmedEmail: 0, pendingEmail: 0, inboxConfirmed: false };
      let token: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const result: ListSubscriptionsByTopicCommandOutput = await sdk.sns.send(new ListSubscriptionsByTopicCommand({ TopicArn: topic, ...(token ? { NextToken: token } : {}) }));
        // Compare only the SQS endpoint. No addresses, queue names or subscription ARNs enter the report.
        for (const subscription of result.Subscriptions ?? []) {
          if (subscription.TopicArn !== topic) continue;
          if (subscription.SubscriptionArn?.startsWith(topic + ':')) {
            counts.confirmed += 1;
            if (subscription.Protocol === 'email') counts.confirmedEmail += 1;
            if (subscription.Protocol === 'sqs' && env.ALARM_INBOX_ARN && subscription.Endpoint === env.ALARM_INBOX_ARN) counts.inboxConfirmed = true;
          } else if (subscription.SubscriptionArn === 'PendingConfirmation') {
            counts.pending += 1;
            if (subscription.Protocol === 'email') counts.pendingEmail += 1;
          }
        }
        token = result.NextToken;
        if (!token) return counts;
      }
      throw new OpsConfigError('Alarm subscription listing exceeded the page limit');
    },
    emit: write,
  };
}

/** The Lambda entry point around runDailyChecks: logs the report and rethrows failures, so Errors and OpsErrors count them. */
export function opsHandler(clients: OpsClients, env: OpsEnv, log: Pick<Console, 'log' | 'error'> = console) {
  return async (event: unknown) => {
    try {
      const report = await runDailyChecks(event, env, clients);
      log.log(JSON.stringify(report));
      return report;
    } catch (error) {
      // The report names only labels, ARNs, dates, counts and error class names: no secrets, no personal data.
      if (error instanceof OpsCheckError) log.error(JSON.stringify(error.report));
      throw error;
    }
  };
}
