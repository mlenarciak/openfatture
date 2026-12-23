import { describe, expect, it, vi } from 'vitest';
import { DecryptCommand, EncryptCommand } from '@aws-sdk/client-kms';
import { tenantScope } from '../src/repo/scope.js';
import { newSecret, signingVault } from '../src/webhooks/secrets.js';

describe('signing vault', () => {
  const account = 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
  const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
  const scope = tenantScope({ account, company, mode: 'live' });
  const endpoint = 'we_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
  const key = 'synthetic-key-for-fixture';

  it('binds encryption and decryption to one tenant, mode, destination and key version', async () => {
    const expected = { Purpose: 'openfatture-webhook', Company: company, Account: account, Mode: 'live', Endpoint: endpoint, Version: '2' };
    const secret = newSecret();
    const bytes = Buffer.from(secret);
    const send = vi.fn().mockResolvedValueOnce({ CiphertextBlob: Buffer.from('sealed') }).mockResolvedValueOnce({ Plaintext: bytes });
    const vault = signingVault(key, { send });
    const blob = await vault.seal(scope, endpoint, 2, secret);
    const encrypt = send.mock.calls[0]![0];
    expect(encrypt).toBeInstanceOf(EncryptCommand);
    expect(encrypt.input).toMatchObject({ KeyId: key, EncryptionContext: expected });
    expect(blob).toBe(Buffer.from('sealed').toString('base64'));
    expect(await vault.open(scope, endpoint, 2, blob)).toBe(secret);
    const decrypt = send.mock.calls[1]![0];
    expect(decrypt).toBeInstanceOf(DecryptCommand);
    expect(decrypt.input).toMatchObject({ KeyId: key, EncryptionContext: expected, CiphertextBlob: Buffer.from('sealed') });
    expect(bytes.every(byte => byte === 0)).toBe(true);
  });

  it('fails closed without key material or on a malformed secret and clears its input', async () => {
    const bytes = Buffer.from('unexpected result');
    const send = vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({ Plaintext: bytes });
    expect(() => signingVault('', { send })).toThrow();
    const vault = signingVault(key, { send });
    await expect(vault.seal(scope, endpoint, 2, newSecret())).rejects.toThrow('unavailable');
    await expect(vault.open(scope, endpoint, 2, 'blob')).rejects.toThrow('Invalid webhook secret');
    expect(bytes.every(byte => byte === 0)).toBe(true);
  });
});
