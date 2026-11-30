import { ACMClient } from '@aws-sdk/client-acm';
import { CostExplorerClient } from '@aws-sdk/client-cost-explorer';
import { SNSClient } from '@aws-sdk/client-sns';
import { awsOpsClients, opsHandler } from './aws.js';

/** The ops Lambda (infra/src/operations.ts). The logic and the SDK requests are in daily.ts and aws.ts, both unit-tested. */
const acm = new Map<string, ACMClient>();

export const handler = opsHandler(awsOpsClients({
  acm: region => acm.get(region) ?? acm.set(region, new ACMClient({ region })).get(region)!,
  // Cost Explorer has a single endpoint in us-east-1.
  costExplorer: new CostExplorerClient({ region: 'us-east-1' }),
  sns: new SNSClient({}),
}, process.env), process.env);
