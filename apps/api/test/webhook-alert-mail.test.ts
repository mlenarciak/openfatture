import { randomUUID } from 'node:crypto';
import { AdminGetUserCommand, UserNotFoundException } from '@aws-sdk/client-cognito-identity-provider';
import { SendEmailCommand } from '@aws-sdk/client-sesv2';
import { expect, it, vi } from 'vitest';
import { handler } from '../src/handlers/webhook-alerts.js';
import { alertMail } from '../src/webhooks/alert-mail.js';

const config = {
  AWS_REGION: 'eu-south-1', COGNITO_V2_USER_POOL_ID: 'eu-south-1_Example',
  TEAM_MAIL_FROM: 'no-reply@example.invalid', TEAM_MAIL_CONFIGURATION_SET: 'openfatture-test',
};
const subject = randomUUID();
const attributes = [
  { Name: 'email', Value: 'OWNER@example.invalid' }, { Name: 'sub', Value: subject }, { Name: 'email_verified', Value: 'true' },
];
const user = { Enabled: true, UserStatus: 'CONFIRMED', UserAttributes: attributes };
const setup = () => {
  const identity = vi.fn().mockResolvedValue(user);
  const mail = vi.fn().mockResolvedValue({ MessageId: 'message' });
  const ports = alertMail(config, { identity: { send: identity }, mail: { send: mail } });
  return { ...ports, identity, mail };
};

it('looks up only a pool-local subject and checks all three identity attributes exactly once', async () => {
  const t = setup();
  expect(await t.verified('owner@example.invalid')).toBeUndefined();
  expect(t.identity).not.toHaveBeenCalled();
  expect(await t.verified(subject)).toBe('owner@example.invalid');
  const [command, options] = t.identity.mock.calls[0]!;
  expect(command).toBeInstanceOf(AdminGetUserCommand);
  expect(command.input).toEqual({ UserPoolId: config.COGNITO_V2_USER_POOL_ID, Username: subject });
  expect(options.abortSignal).toBeInstanceOf(AbortSignal);
  for (const change of [
    { Enabled: false }, { Enabled: undefined }, { UserStatus: 'EXTERNAL_PROVIDER' }, { UserStatus: 'UNCONFIRMED' },
    { UserAttributes: undefined }, ...attributes.flatMap((source, i) => [
      { UserAttributes: attributes.filter(attr => attr !== source) },
      { UserAttributes: [...attributes, source] },
      { UserAttributes: attributes.map(attr => attr === source ? { ...source, Value: ['not-mail', randomUUID(), 'false'][i] } : attr) },
    ]),
  ]) {
    t.identity.mockResolvedValueOnce({ ...user, ...change });
    expect(await t.verified(subject)).toBeUndefined();
  }
  t.identity.mockRejectedValueOnce(new UserNotFoundException({ message: 'not found', $metadata: {} }));
  expect(await t.verified(subject)).toBeUndefined();
  t.identity.mockRejectedValueOnce(new Error('private owner@example.invalid'));
  await expect(t.verified(subject)).rejects.toThrow(/^Webhook notification identity check failed$/);
  expect(t.mail).not.toHaveBeenCalled();
});

it('uses one verified destination, the configured sender and fixed localized text without links or identifiers', async () => {
  const t = setup();
  const address = 'new-owner@example.invalid';
  expect(await t.send(address + ',copy@example.invalid', 'en')).toBe(false);
  expect(t.mail).not.toHaveBeenCalled();
  for (const locale of ['it', 'en'] as const) {
    expect(await t.send(address, locale)).toBe(true);
    const [command, options] = t.mail.mock.calls.at(-1)!;
    expect(command).toBeInstanceOf(SendEmailCommand);
    expect(options.abortSignal).toBeInstanceOf(AbortSignal);
    expect(command.input.Destination).toEqual({ ToAddresses: [address] });
    expect(command.input.FromEmailAddress).toBe('OpenFatture <' + config.TEAM_MAIL_FROM + '>');
    expect(command.input.ConfigurationSetName).toBe(config.TEAM_MAIL_CONFIGURATION_SET);
    const content = command.input.Content.Simple;
    expect(content.Body.Text.Data).toContain(locale === 'it' ? 'Sviluppatori' : 'Developers');
    expect(content.Body.Html).toBeUndefined();
    expect(JSON.stringify(content)).not.toMatch(/https?:|@|we_|inv_|acct_|cmp_/i);
  }
  expect(t.mail).toHaveBeenCalledTimes(2);
  expect(t.identity).not.toHaveBeenCalled();
});

it('does not retry or report acceptance on a timeout or missing message ID', async () => {
  const t = setup();
  t.mail.mockRejectedValueOnce(new Error('private response')).mockResolvedValueOnce({}).mockResolvedValueOnce({ MessageId: ' ' });
  for (let i = 0; i < 3; i++) expect(await t.send('owner@example.invalid', 'it')).toBe(false);
  expect(t.mail).toHaveBeenCalledTimes(3);
});

it('fails closed without a single pool, region and sender and rejects recipient or company input on ticks', async () => {
  for (const key of Object.keys(config)) expect(() => alertMail({ ...config, [key]: '' })).toThrow('Invalid');
  expect(() => alertMail({ ...config, AWS_REGION: 'eu-west-1' })).toThrow('Invalid');
  expect(() => alertMail({ ...config, TEAM_MAIL_CONFIGURATION_SET: 'two sets' })).toThrow('Invalid');
  const ctx = { getRemainingTimeInMillis: () => 1 };
  const input = { scheduled: '2026-12-01T10:00:00Z' };
  try {
    vi.stubEnv('WEBHOOK_ALERTS_ENABLED', 'false');
    vi.stubEnv('TABLE_NAME', 'synthetic');
    await expect(handler(input, ctx)).rejects.toThrow('disabled');
    vi.stubEnv('WEBHOOK_ALERTS_ENABLED', 'true');
    for (const event of [null, {}, 'now', { scheduled: 'then' }, { ...input, email: 'to@example.invalid' }, { ...input, company: 'test' }]) {
      await expect(handler(event, ctx)).rejects.toThrow('scheduled tick');
    }
    vi.stubEnv('TABLE_NAME', '');
    await expect(handler(input, ctx)).rejects.toThrow('disabled');
  } finally { vi.unstubAllEnvs(); }
});
