import { ACMClient, DescribeCertificateCommand } from '@aws-sdk/client-acm';
import { CostExplorerClient, GetCostAndUsageCommand, GetCostForecastCommand, type Expression } from '@aws-sdk/client-cost-explorer';
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import { OpsCheckError, runDailyChecks, type OpsClients, type OpsEvent } from './daily.js';

/** The ops Lambda (infra/src/operations.ts): IAM allows only DescribeCertificate on the checked ARNs, Cost Explorer reads and Publish on the alarms topic. */
const acm = new Map<string, ACMClient>();
// Cost Explorer has a single endpoint in us-east-1.
const costExplorer = new CostExplorerClient({ region: 'us-east-1' });
const sns = new SNSClient({});
const filter: Expression = { Tags: { Key: process.env.COST_TAG_KEY ?? 'Application', Values: [process.env.COST_TAG_VALUE ?? 'openfatture'], MatchOptions: ['EQUALS'] } };
const amount = (value: string | undefined) => { const parsed = Number(value ?? '0'); return Number.isFinite(parsed) ? parsed : 0; };

const clients: OpsClients = {
  async describeCertificate(arn, region) {
    const client = acm.get(region) ?? acm.set(region, new ACMClient({ region })).get(region)!;
    const { Certificate: certificate } = await client.send(new DescribeCertificateCommand({ CertificateArn: arn }));
    return { notAfter: certificate?.NotAfter, status: certificate?.Status, type: certificate?.Type, renewalEligibility: certificate?.RenewalEligibility, renewalStatus: certificate?.RenewalSummary?.RenewalStatus };
  },
  async costBetween(start, end) {
    const result = await costExplorer.send(new GetCostAndUsageCommand({ TimePeriod: { Start: start, End: end }, Granularity: 'MONTHLY', Metrics: ['UnblendedCost'], Filter: filter }));
    return (result.ResultsByTime ?? []).reduce((sum, period) => sum + amount(period.Total?.UnblendedCost?.Amount), 0);
  },
  async forecastBetween(start, end) {
    try {
      const result = await costExplorer.send(new GetCostForecastCommand({ TimePeriod: { Start: start, End: end }, Granularity: 'MONTHLY', Metric: 'UNBLENDED_COST', Filter: filter }));
      return amount(result.Total?.Amount);
    } catch (error) {
      if ((error as Error).name === 'DataUnavailableException') return undefined;
      throw error;
    }
  },
  async publish(subject, message) {
    await sns.send(new PublishCommand({ TopicArn: process.env.ALARM_TOPIC_ARN, Subject: subject, Message: message }));
  },
  emit(line) { process.stdout.write(`${line}\n`); },
};

export async function handler(event: OpsEvent) {
  try {
    const report = await runDailyChecks(event ?? {}, process.env, clients);
    console.log(JSON.stringify(report));
    return report;
  } catch (error) {
    // The report names only labels, ARNs, dates and error class names: no secrets, no personal data.
    if (error instanceof OpsCheckError) console.error(JSON.stringify(error.report));
    throw error;
  }
}
