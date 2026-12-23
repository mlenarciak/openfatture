import { InvokeCommand, type LambdaClient } from '@aws-sdk/client-lambda';
import { awsReader, type CliRunner } from '../deploy/aws.js';
import { ensure, validateCustody } from './identity.js';

export const REGION = 'eu-south-1';
const INGRESS = 'Openfatture-prod-SdiTest', APP = 'Openfatture-prod-App';
export type Profile = { account: string; region: string; context: Record<string, string | boolean> };
type Outputs = Record<string, string>;

export function outputs(run: CliRunner, name: string): Outputs {
  const stack = JSON.parse(run(['cloudformation', 'describe-stacks', '--stack-name', name])).Stacks[0];
  ensure(stack?.StackName === name && /^(?:CREATE|UPDATE)_COMPLETE$/.test(stack.StackStatus) &&
    stack.EnableTerminationProtection, 'Expected a stable, protected production stack');
  return Object.fromEntries(stack.Outputs.map((o: {OutputKey: string; OutputValue: string}) => [o.OutputKey, o.OutputValue]));
}

export function production(run: CliRunner, profile: Profile) {
  ensure(profile.context.stage === 'prod' && profile.region === REGION && profile.context.sdiProduction === true, 'Expected the production SdICoop deploy profile');
  ensure(awsReader(run).caller().account === profile.account, 'AWS account differs from the deploy profile');
  const app = outputs(run, APP);
  const ingress = outputs(run, INGRESS);
  const sender = !!app.SdiSenderFunctionName && !!app.SdiClientSecretArn;
  const receipts = !!app.SdiReceiptFunctionName && !!app.SdiSignatureFunctionName;
  const receiver = ingress.ProductionReceiveEpr === 'https://sdi.openfatture.com/prod/RicezioneFatture' &&
    ingress.ProductionNotificationsEpr === 'https://sdi.openfatture.com/prod/TrasmissioneFatture' && !!ingress.ProductionReceiverServiceName;
  return { app, ingress, status: { receiver, sender, receipts, recipientConfiguredInProfile: !!profile.context.sdiRecipientCode } };
}

/** Metadata and public policy only. The operator must never load the mTLS key back out of Secrets Manager. */
export function custody(run: CliRunner, profile: Profile, app: Outputs) {
  const arn = app.SdiClientSecretArn!;
  const sender = app.SdiSenderFunctionName!;
  ensure(arn && sender && /^Openfatture-prod-App-SdiSender[A-Za-z0-9_-]+$/.test(sender), 'Production sender has not been deployed');
  const json = (...args: string[]) => JSON.parse(run(args));
  const fn = json('lambda', 'get-function-configuration', '--function-name', sender);
  const env = fn.Environment?.Variables;
  ensure(fn.Handler === 'index.liveHandler' && fn.State === 'Active' && fn.LastUpdateStatus === 'Successful' &&
    env?.SDI_CLIENT_SECRET_ARN === arn && env.SDI_STAGE === 'prod' && env.SDI_DIRECT_ENABLED === 'true' &&
    env.SDI_CLIENT_SHA256 === String(profile.context.sdiClientSha256).split('@')[0] && env.SDI_TRANSMITTER === profile.context.sdiTransmitter,
    'The deployed sender settings differ from the production profile');
  const access = json('secretsmanager', 'get-resource-policy', '--secret-id', arn);
  validateCustody(profile.account, arn, fn.Role, JSON.parse(access.ResourcePolicy));
  const secret = json('secretsmanager', 'describe-secret', '--secret-id', arn);
  ensure(secret.ARN === arn && secret.Name === 'openfatture/prod/sdicoop-client' && !secret.DeletedDate && !secret.ReplicationStatus?.length,
    'Unexpected secret metadata');
  const versions = json('secretsmanager', 'list-secret-version-ids', '--secret-id', arn, '--include-deprecated').Versions;
  ensure(Array.isArray(versions), 'Unable to confirm the client secret history');
  return { arn, versions: versions.map(v => String(v.VersionId)), ready: versions.some(v => v.VersionStages?.includes('AWSCURRENT')) };
}

function checkedReceiver(run: CliRunner, profile: Profile, ingress: Outputs, app: Outputs) {
  const json = (...args: string[]) => JSON.parse(run(args));
  const resources: { ResourceType: string; LogicalResourceId: string; PhysicalResourceId: string }[] =
    json('cloudformation', 'list-stack-resources', '--stack-name', INGRESS).StackResourceSummaries;
  const physical = (type: string, prefix: string) => {
    const matches = resources.filter(r => r.ResourceType === 'AWS::' + type && r.LogicalResourceId.startsWith(prefix));
    ensure(matches.length === 1 && matches[0]?.PhysicalResourceId, 'Missing or ambiguous ingress resource');
    return matches[0].PhysicalResourceId;
  };
  const listener = physical('ElasticLoadBalancingV2::Listener', 'IngressMutualTls');
  const target = physical('ElasticLoadBalancingV2::TargetGroup', 'IngressMutualTlsProductionSoapOnlyGroup');
  const tls = json('elbv2', 'describe-listeners', '--listener-arns', listener).Listeners[0].MutualAuthentication;
  ensure(tls?.Mode === 'verify' && tls.IgnoreClientCertificateExpiry === false &&
    tls.TrustStoreArn === ingress.PeerTruststoreArn && !!tls.TrustStoreArn, 'Unexpected mTLS settings');
  const store = json('elbv2', 'describe-trust-stores', '--trust-store-arns', tls.TrustStoreArn).TrustStores[0];
  ensure(store?.Status === 'ACTIVE' && store.NumberOfCaCertificates >= 2, 'The shared trust store is not active');
  const rules = json('elbv2', 'describe-rules', '--listener-arn', listener).Rules.filter((rule: any) =>
    rule.Actions.some((action: any) => action.TargetGroupArn === target || action.ForwardConfig?.TargetGroups?.some((t: any) => t.TargetGroupArn === target)));
  const conditions = rules[0]?.Conditions ?? [];
  const paths = conditions.find((c: any) => c.Field === 'path-pattern')?.PathPatternConfig?.Values;
  const methods = conditions.find((c: any) => c.Field === 'http-request-method')?.HttpRequestMethodConfig?.Values;
  ensure(rules.length === 1 && conditions.length === 2 && methods?.length === 1 && methods[0] === 'POST' && paths?.length === 2 &&
    paths.includes('/prod/RicezioneFatture') && paths.includes('/prod/TrasmissioneFatture'), 'Unexpected production routes');
  const cluster = physical('ECS::Cluster', 'Cluster');
  const service = json('ecs', 'describe-services', '--cluster', cluster, '--services', ingress.ProductionReceiverServiceName).services[0];
  ensure(service?.status === 'ACTIVE' && service.desiredCount === 2 && service.runningCount === 2 && service.pendingCount === 0 &&
    service.deployments.length === 1 && service.deployments[0].rolloutState === 'COMPLETED', 'Receiver deployment is not stable');
  const task = json('ecs', 'describe-task-definition', '--task-definition', service.taskDefinition).taskDefinition.containerDefinitions[0];
  const env = Object.fromEntries(task.environment.map((v: {name: string; value: string}) => [v.name, v.value]));
  ensure(env.SDI_ENVIRONMENT === 'prod' && env.SDI_PROXY_MODE === 'alb' && env.SDI_PROD_PEER_SHA256 === profile.context.sdiProdPeerSha256 &&
    env.SDI_PROVIDER_CONTEXT === profile.context.sdiProviderContext &&
    env.SDI_ARTIFACTS_BUCKET === ingress.ProductionInboxBucket && env.SDI_RECEIPT_QUEUE === ingress.ProductionReceiptsQueue &&
    !env.SDI_TEST_PEER_SHA256, 'Deployed gateway differs from the production profile');
  const health = json('elbv2', 'describe-target-health', '--target-group-arn', target).TargetHealthDescriptions;
  ensure(health.filter((t: any) => t.TargetHealth.State === 'healthy').length === 2, 'Expected two healthy production targets');
  const consumer = json('lambda', 'get-function-configuration', '--function-name', app.SdiReceiptFunctionName);
  const receipt = consumer.Environment?.Variables;
  ensure(consumer.State === 'Active' && consumer.LastUpdateStatus === 'Successful' && consumer.Handler === 'index.receiptHandler' &&
    receipt?.SDI_PROD_PEER_SHA256 === profile.context.sdiProdPeerSha256 && receipt.SDI_RECIPIENT_CODE === profile.context.sdiRecipientCode &&
    receipt.SDI_PROVIDER_CONTEXT === profile.context.sdiProviderContext && receipt.SDI_STAGE === 'prod' &&
    receipt.SDI_INBOX_BUCKET === ingress.ProductionInboxBucket && receipt.SDI_SIGNATURE_FUNCTION === app.SdiSignatureFunctionName,
    'Receipt worker config or channel differs from the profile');
  const attrs = (url: string) => json('sqs', 'get-queue-attributes', '--queue-url', url, '--attribute-names',
    'QueueArn', 'ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible').Attributes;
  const mappings = json('lambda', 'list-event-source-mappings', '--function-name', app.SdiReceiptFunctionName,
    '--event-source-arn', attrs(ingress.ProductionReceiptsQueue).QueueArn).EventSourceMappings;
  ensure(mappings?.length === 1 && mappings[0].State === 'Enabled', 'Receipt queue mapping is disabled');
  const dead = attrs(ingress.ProductionDeadLettersQueue);
  const summary = { healthy: 2, peerVerification: true, queueEnabled: true, recipientConfigured: !!receipt.SDI_RECIPIENT_CODE,
    deadLetters: Number(dead.ApproximateNumberOfMessages) + Number(dead.ApproximateNumberOfMessagesNotVisible) };
  return { summary, physical, kmsKey: env.SDI_KMS_KEY_ID as string, table: receipt.TABLE_NAME as string };
}

export function receiverHealth(run: CliRunner, profile: Profile, ingress: Outputs, app: Outputs) {
  return checkedReceiver(run, profile, ingress, app).summary;
}

/** Both intake review and recovery are pinned to this deployment's receiver and ledger. */
function checkedDeliveryTargets(run: CliRunner, profile: Profile, ingress: Outputs, app: Outputs, ledgerTable: string) {
  const { summary, physical, kmsKey, table } = checkedReceiver(run, profile, ingress, app);
  const bucket = physical('S3::Bucket', 'ProductionInbox');
  const queue = physical('SQS::Queue', 'ProductionReceipts');
  const verifier = app.SdiSignatureFunctionName;
  ensure(table === ledgerTable, 'Review dead letters and the deployed ledger before recovery');
  ensure(ingress.ProductionInboxBucket === bucket && queue === ingress.ProductionReceiptsQueue &&
    queue.startsWith(`https://sqs.${REGION}.amazonaws.com/${profile.account}/`) &&
    kmsKey === `arn:aws:kms:${REGION}:${profile.account}:key/${physical('KMS::Key', 'ProductionInboxKey')}`,
    'Unexpected production recovery destination');
  ensure(/^Openfatture-prod-App-SdiSignature[A-Za-z0-9_-]+$/.test(verifier), 'Unexpected signature verifier');
  return { target: { bucket, queue, kmsKey, verifier }, ...summary };
}

export function recoveryTargets(run: CliRunner, profile: Profile, ingress: Outputs, app: Outputs, ledgerTable: string) {
  const { deadLetters, target } = checkedDeliveryTargets(run, profile, ingress, app, ledgerTable);
  ensure(deadLetters === 0, 'Review dead letters and the deployed ledger before recovery');
  return target;
}

/** Receipt failures may already be on the DLQ. Keep it intact and surface its depth for manual review.
 * Incoming review never receives, redrives or deletes messages from any queue. */
export function incomingTargets(run: CliRunner, profile: Profile, ingress: Outputs, app: Outputs, ledgerTable: string) {
  const { target: { bucket, queue, kmsKey }, deadLetters } = checkedDeliveryTargets(run, profile, ingress, app, ledgerTable);
  ensure(Number.isSafeInteger(deadLetters) && deadLetters >= 0, 'Unable to verify the receipt dead-letter count');
  return { bucket, queue, kmsKey, deadLetters };
}

/** A fixed set of read-only probes. Nothing here accepts invoice input or calls RiceviFile. */
export async function workerHealth(client: Pick<LambdaClient, 'send'>, app: Outputs) {
  const invoke = async (target: string, event: object) => {
    ensure(/^Openfatture-prod-App-Sdi(?:Sender|Signature|Receipts)[A-Za-z0-9_-]+$/.test(target), 'Unexpected Lambda target');
    const result = await client.send(new InvokeCommand({ FunctionName: target, InvocationType: 'RequestResponse', Payload: Buffer.from(JSON.stringify(event)) }));
    ensure(!result.FunctionError && result.StatusCode === 200 && result.Payload, 'Worker health check failed');
    return JSON.parse(Buffer.from(result.Payload).toString('utf8'));
  };
  const signature = await invoke(app.SdiSignatureFunctionName, { receivedAt: new Date().toISOString(), xml: Buffer.from('<Unsigned/>').toString('base64') });
  ensure(signature?.valid === false, 'Signature verifier did not reject unsigned input');
  const receipts = await invoke(app.SdiReceiptFunctionName, { Records: [] });
  ensure(receipts?.batchItemFailures?.length === 0, 'Receipt worker health check failed');
  const tls = await invoke(app.SdiSenderFunctionName, { type: 'tls-check' });
  ensure(tls?.ok === true && tls.tls === 'TLSv1.2', 'Production TLS handshake failed');
  return { unsignedRejected: true, receiptHandler: true, tls: 'TLSv1.2' };
}
