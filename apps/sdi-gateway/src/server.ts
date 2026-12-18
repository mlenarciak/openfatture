import { configFromEnvironment, createGateway, createPeerVerifier, logPeerPinStatus } from './gateway.js';
import { createHttpServer } from './http.js';
import { S3InboxStore } from './s3-store.js';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
const config = configFromEnvironment(process.env);
const prod = config.environment === 'prod';
const store = new S3InboxStore(process.env.SDI_ARTIFACTS_BUCKET ?? '', process.env.SDI_KMS_KEY_ID ?? '', undefined, prod ? config.providerContext : undefined);
function queue() {
  const QueueUrl = process.env.SDI_RECEIPT_QUEUE;
  if (!QueueUrl) throw new Error('Missing production receipt queue');
  const client = new SQSClient({ maxAttempts: 2, requestHandler: { connectionTimeout: 2500, socketTimeout: 5000 } });
  return async (key: string) => { await client.send(new SendMessageCommand({ QueueUrl, MessageBody: JSON.stringify({ key }) })); };
}
// A malformed pin list throws here, so the process exits before it listens.
const server = createHttpServer(createGateway(store, config, undefined, prod ? queue() : undefined), { environment: config.environment, proxyMode: process.env.SDI_PROXY_MODE, authorizePeer: createPeerVerifier(config), maxConcurrent: Number(process.env.SDI_MAX_CONCURRENT ?? 4) });
logPeerPinStatus(config);
server.listen(Number(process.env.PORT ?? 8080), '0.0.0.0');
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(1), 65_000).unref(); });
