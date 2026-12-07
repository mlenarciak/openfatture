import { createHmac, randomBytes } from 'node:crypto';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';

/** Turns a client IP address into the hash an acceptance record keeps (plan §5.6, PR-24). */
export type IpHasher = (ip: string) => Promise<string>;

/** HMAC-SHA256 of the address, hex: without the key, an IPv4 hash cannot be reversed by trying every address. */
export const hmacIp = (key: Buffer, ip: string) => createHmac('sha256', key).update(ip, 'utf8').digest('hex');

/** Reads the key's secret string (the stack generates it: infra/src/application-stack.ts, `ConsentIpKey`). */
export type SecretReader = (secretId: string) => Promise<string>;
const readSecret: SecretReader = async secretId => {
  const { SecretString } = await new SecretsManagerClient({ maxAttempts: 2 }).send(new GetSecretValueCommand({ SecretId: secretId }));
  if (!SecretString) throw new Error('The consent IP key secret has no string value');
  return SecretString;
};

/**
 * The IP hasher of `POST /v1/me/consents`. Deployed, the key is the `CONSENT_IP_KEY_SECRET_ARN` secret, read on the
 * first acceptance of a container (never at cold start) and kept in memory; a failed read is retried on the next
 * request. Locally, without the secret, each process draws a random key, so local hashes match nothing.
 */
export function consentIpHasher(env: NodeJS.ProcessEnv, read: SecretReader = readSecret): IpHasher {
  const secretId = env.CONSENT_IP_KEY_SECRET_ARN;
  if (!secretId && (env.NODE_ENV === 'production' || env.AWS_LAMBDA_FUNCTION_NAME)) throw new Error('CONSENT_IP_KEY_SECRET_ARN is required in production');
  let key: Promise<Buffer> | undefined;
  const load = () => key ??= (secretId ? read(secretId).then(value => Buffer.from(value, 'utf8')) : Promise.resolve(randomBytes(32)))
    .catch((error: unknown) => { key = undefined; throw error; });
  return async ip => hmacIp(await load(), ip);
}
