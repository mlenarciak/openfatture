import { randomBytes } from 'node:crypto';
import { KMSClient, EncryptCommand, DecryptCommand } from '@aws-sdk/client-kms';
import type { TenantScope } from '../repo/scope.js';

export interface SigningVault {
  seal(scope: TenantScope, endpoint: string, version: number, secret: string): Promise<string>;
  open(scope: TenantScope, endpoint: string, version: number, ciphertext: string): Promise<string>;
}

export const newSecret = () => 'whsec_' + randomBytes(32).toString('base64');
const context = (scope: TenantScope, endpoint: string, version: number) => ({
  Purpose: 'openfatture-webhook', Company: scope.company, Account: scope.account, Mode: scope.mode,
  Endpoint: endpoint, Version: String(version),
});

/** API role encrypts only. The delivery role can unwrap only a webhook key, in the same tenant and version. */
export function signingVault(key: string, client: Pick<KMSClient, 'send'> = new KMSClient({ maxAttempts: 2 })): SigningVault {
  if (!key) throw new Error('WEBHOOK_SIGNING_KEY_ARN is required');
  return {
    async seal(scope, endpoint, version, secret) {
      const result = await client.send(new EncryptCommand({
        KeyId: key, Plaintext: Buffer.from(secret), EncryptionContext: context(scope, endpoint, version),
      }));
      if (!result.CiphertextBlob?.length) throw new Error('Webhook secret unavailable');
      return Buffer.from(result.CiphertextBlob).toString('base64');
    },
    async open(scope, endpoint, version, ciphertext) {
      const result = await client.send(new DecryptCommand({
        KeyId: key, CiphertextBlob: Buffer.from(ciphertext, 'base64'), EncryptionContext: context(scope, endpoint, version),
      }));
      if (!result.Plaintext) throw new Error('Webhook secret unavailable');
      try {
        const secret = Buffer.from(result.Plaintext).toString('utf8');
        if (!/^whsec_[A-Za-z0-9+/]{43}=$/.test(secret)) throw new Error('Invalid webhook secret');
        return secret;
      } finally { result.Plaintext.fill(0); }
    },
  };
}
