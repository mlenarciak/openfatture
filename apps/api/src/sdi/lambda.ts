import type { SQSEvent, SQSBatchResponse } from 'aws-lambda';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import { kvFromEnv, messageKey } from '../repo/index.js';
import { SdiLedger } from '../repo/sdi-direct.js';
import { consumeReceipt, receiptRequest } from './receipts.js';
import { dispatch } from './sender.js';
import { checkProductionTls, prepareProductionCall } from './transport.js';
import { productionArchive, readBytes, storeBytes } from './storage.js';

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error('Production SdI setting required');
  return value;
};
function production() {
  if (required('SDI_STAGE') !== 'prod' || !required('TABLE_NAME')) throw new Error('Only enabled in production');
  const workspace = required('WORKSPACE_BUCKET');
  const ledger = new SdiLedger(kvFromEnv());
  const s3 = new S3Client({ maxAttempts: 2, requestHandler: { connectionTimeout: 2000, requestTimeout: 6000, throwOnRequestTimeout: true } });
  return { workspace, ledger, s3 };
}

/** Synchronous job key or TLS-only check. Only this role can load the client key. */
export async function liveHandler(event: unknown): Promise<true | { ok: true; tls: 'TLSv1.2' }> {
  const { workspace, ledger, s3 } = production();
  const tlsOnly = JSON.stringify(event) === '{"type":"tls-check"}';
  const named = tlsOnly ? undefined : messageKey(JSON.stringify(event));
  if ((!tlsOnly && named?.kind !== 'job') || required('SDI_DIRECT_ENABLED') !== 'true') throw new Error('Invalid production dispatch');
  const secret = required('SDI_CLIENT_SECRET_ARN');
  const secrets = new SecretsManagerClient({ maxAttempts: 2, requestHandler: { connectionTimeout: 1000, requestTimeout: 3000, throwOnRequestTimeout: true } });
  const identity = async () => {
    const { SecretString } = await secrets.send(new GetSecretValueCommand({ SecretId: secret }));
    if (!SecretString) throw new Error('Missing client material');
    return SecretString;
  };
  try {
    if (tlsOnly) return await checkProductionTls(process.env, await identity());
    await dispatch(ledger, named!.key, {
      transmitter: required('SDI_TRANSMITTER'),
      canonical: key => readBytes(s3, workspace, key, 5_000_000),
      archive: (ref, body) => storeBytes(s3, workspace, ref, body),
      prepare: async (name, bytes) => prepareProductionCall(process.env, await identity(), name, bytes),
    });
    return true;
  } catch {
    // Includes parser and mTLS errors. No XML, secrets, file names or identity data may enter the invocation result.
    throw new Error(tlsOnly ? 'Production SdI TLS check failed' : 'Production SdI dispatch failed');
  } finally { secrets.destroy(); s3.destroy(); }
}

/** At-least-once queue. Unroutable, corrupt or untrusted deliveries reach the alarmed DLQ with only a manifest key. */
export async function receiptHandler(event: SQSEvent): Promise<SQSBatchResponse> {
  const { workspace, ledger, s3 } = production();
  const inbox = required('SDI_INBOX_BUCKET');
  const verifier = required('SDI_SIGNATURE_FUNCTION');
  const lambda = new LambdaClient({ maxAttempts: 2 });
  const batchItemFailures: SQSBatchResponse['batchItemFailures'] = [];
  for (const record of event.Records) {
    try {
      const { key } = receiptRequest.parse(JSON.parse(record.body));
      const result = await consumeReceipt(ledger, key, {
        pins: required('SDI_PROD_PEER_SHA256'), providerContext: required('SDI_PROVIDER_CONTEXT'),
        ...(process.env.SDI_RECIPIENT_CODE ? { recipientCode: process.env.SDI_RECIPIENT_CODE } : {}),
        read: (name, limit) => readBytes(s3, inbox, name, limit),
        verify: async (bytes, receivedAt) => {
          const response = await lambda.send(new InvokeCommand({
            FunctionName: verifier, InvocationType: 'RequestResponse',
            Payload: Buffer.from(JSON.stringify({ receivedAt, xml: bytes.toString('base64') })),
          }));
          return !response.FunctionError && response.StatusCode === 200 && !!response.Payload &&
            JSON.parse(Buffer.from(response.Payload).toString('utf8'))?.valid === true;
        },
        ...productionArchive(s3, workspace, inbox, required('FISCAL_ARCHIVE_BUCKET')),
      });
      console.log(JSON.stringify({ event: 'sdicoop.delivery', result }));
    } catch {
      console.error(JSON.stringify({ event: 'sdicoop.quarantined', messageId: record.messageId }));
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
}
