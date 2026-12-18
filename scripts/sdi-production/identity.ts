import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { PutSecretValueCommand, type SecretsManagerClient, UpdateSecretVersionStageCommand } from '@aws-sdk/client-secrets-manager';
import { checkClient } from '../../apps/api/src/sdi/transport.js';

/** These messages must never include certificate text, private keys, review contents or exception details. */
export class OperatorError extends Error {}
export function ensure(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new OperatorError(reason);
}

export function privateText(file: string) {
  ensure(isAbsolute(file), 'Supply an absolute path outside the repository');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    ensure(stat.isFile() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0 && stat.size > 0 && stat.size <= 32768,
      'Expected a private file owned by the operator (mode 0600 or 0400)');
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

export function checkedIdentity(certificate: string, privateKey: string, transmitter: string, datedPin: string) {
  const cert = privateText(certificate).trim();
  const key = privateText(privateKey).trim();
  ensure(/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(cert) &&
    /^-----BEGIN (RSA )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END \1PRIVATE KEY-----$/.test(key), 'Expected only the client certificate and its private key');
  const [fingerprint, expiry, extra] = datedPin.split('@');
  ensure(fingerprint && expiry && !extra && Date.parse(new X509Certificate(cert).validTo) === Date.parse(expiry),
    'The pinned expiry differs from the client certificate');
  const secret = JSON.stringify({ cert: cert + '\n', key: key + '\n' });
  checkClient(secret, transmitter, fingerprint);
  return { secret, token: fingerprint };
}

export function validateCustody(account: string, arn: string, role: string, policy: unknown) {
  ensure(/^\d{12}$/.test(account) && arn.startsWith('arn:aws:secretsmanager:eu-south-1:' + account + ':secret:') &&
    /^arn:aws:secretsmanager:eu-south-1:\d{12}:secret:openfatture\/prod\/sdicoop-client-[A-Za-z0-9]{6}$/.test(arn), 'Unexpected production client secret');
  ensure(role.startsWith('arn:aws:iam::' + account + ':role/Openfatture-prod-App-SdiSenderServiceRole') &&
    /^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_-]+$/.test(role), 'Unexpected production sender role');
  const statements = (policy as { Statement?: any[] })?.Statement;
  const deny = statements?.[0];
  ensure(statements?.length === 1 && deny?.Effect === 'Deny' && deny.Action === 'secretsmanager:GetSecretValue' &&
    deny.Resource === '*' && (deny.Principal === '*' || deny.Principal?.AWS === '*') &&
    Object.keys(deny.Condition ?? {}).length === 1 && Object.keys(deny.Condition.ArnNotEquals ?? {}).length === 1 &&
    deny.Condition.ArnNotEquals['aws:PrincipalArn'] === role, 'Sender-only secret policy missing or changed');
}

/** First install only. Never fetch the current value, never move AWSCURRENT off an existing version. */
export async function initializeEmptySecret(client: Pick<SecretsManagerClient, 'send'>, arn: string, versions: string[],
  identity: { secret: string; token: string }) {
  ensure(versions.length === 0, 'Client secret already has versions. Refusing to overwrite it');
  const put = await client.send(new PutSecretValueCommand({
    SecretId: arn, SecretString: identity.secret, ClientRequestToken: identity.token, VersionStages: ['OF-SdICoop-Initial'],
  }));
  ensure(put.ARN === arn && put.VersionId === identity.token, 'Unexpected secret version. Inspect metadata before retrying');
  // On a previously empty secret AWS attaches AWSCURRENT automatically. Otherwise a racing write wins and
  // UpdateSecretVersionStage refuses to move the label because RemoveFromVersionId is deliberately absent.
  if (!put.VersionStages?.includes('AWSCURRENT')) {
    await client.send(new UpdateSecretVersionStageCommand({ SecretId: arn, VersionStage: 'AWSCURRENT', MoveToVersionId: identity.token }));
  }
}
