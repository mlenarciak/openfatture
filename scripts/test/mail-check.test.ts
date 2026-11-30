import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emailIdentityStatus, type EmailIdentityStatus } from '../deploy/aws.js';
import { mailCheck, mailExpectation, PROFILE, type MailCheckIo } from '../mail-check.js';

const READY: EmailIdentityStatus = { verifiedForSending: true, dkim: 'SUCCESS', mailFromDomain: 'mail.openfatture.com', mailFrom: 'SUCCESS', configurationSet: 'openfatture-prod' };
const DNS: Record<string, { txt?: string[]; mx?: string[] }> = {
  'openfatture.com': { txt: ['v=spf1 -all', 'google-site-verification=synthetic'] },
  '_dmarc.openfatture.com': { txt: ['v=DMARC1; p=reject'] },
  'mail.openfatture.com': { txt: ['v=spf1 include:amazonses.com -all'], mx: ['10 feedback-smtp.eu-south-1.amazonses.com'] },
};

/** SES and DNS answers in memory; `statuses` are returned one per check round (the last one repeats). */
/** Account-portable (ADR-0001): the account comes from the committed profile. */
const ACCOUNT = JSON.parse(readFileSync(PROFILE, 'utf8')).account as string;

function fake(statuses: Array<EmailIdentityStatus | null>, dns = DNS, account = ACCOUNT) {
  const logs: string[] = [];
  let clock = 0, round = 0;
  const io: MailCheckIo & { logs: string[]; sleeps: number } = {
    logs, sleeps: 0,
    account: () => account,
    identity: domain => { assert.equal(domain, 'openfatture.com'); return statuses[Math.min(round++, statuses.length - 1)]; },
    txt: async name => dns[name]?.txt ?? [],
    mx: async name => dns[name]?.mx ?? [],
    sleep: async ms => { io.sleeps += 1; clock += ms; },
    now: () => clock,
    log: line => { logs.push(line); },
  };
  return io;
}

test('the expectation comes from the committed profile: openfatture.com, mail.openfatture.com, openfatture-prod, DMARC p=reject', () => {
  assert.deepEqual(mailExpectation(), {
    account: ACCOUNT, region: 'eu-south-1', domain: 'openfatture.com', mailFromDomain: 'mail.openfatture.com',
    configurationSet: 'openfatture-prod', dmarc: 'v=DMARC1; p=reject', mx: '10 feedback-smtp.eu-south-1.amazonses.com',
  });
  const profile = JSON.parse(readFileSync(PROFILE, 'utf8'));
  delete profile.context.mailDomain;
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'openfatture-mail-')), 'profile.json');
  writeFileSync(file, JSON.stringify(profile));
  assert.throws(() => mailExpectation(file), /sets no mailDomain/);
});

test('a verified identity with live SPF, DMARC and MAIL FROM records passes', async () => {
  const io = fake([READY]);
  assert.equal(await mailCheck([], io), 0);
  assert.equal(io.logs.filter(line => line.includes('[ok]')).length, 8, io.logs.join('\n'));
  assert.match(io.logs.at(-1)!, /is ready: send the test e-mail/);
});

test('--wait polls until DKIM and MAIL FROM succeed, and gives up at the deadline', async () => {
  const pending = { ...READY, verifiedForSending: false, dkim: 'PENDING', mailFrom: 'PENDING' };
  const io = fake([pending, pending, READY]);
  assert.equal(await mailCheck(['--wait', '5'], io), 0);
  assert.equal(io.sleeps, 2);
  assert.ok(io.logs.some(line => line === '  [pending] SES DKIM: PENDING (Easy DKIM verification can take up to 72 hours)'));
  const stuck = fake([pending]);
  assert.equal(await mailCheck(['--wait', '3'], stuck), 1);
  assert.equal(stuck.sleeps, 3);
  assert.match(stuck.logs.at(-1)!, /not ready after 3 minutes/);
  const once = fake([pending]);
  assert.equal(await mailCheck([], once), 1);
  assert.equal(once.sleeps, 0, 'without --wait it checks once');
});

test('a missing identity, weak or duplicate SPF, a relaxed DMARC policy and a missing MX are reported', async () => {
  const dns = {
    'openfatture.com': { txt: ['v=spf1 -all', 'v=spf1 ~all'] },
    '_dmarc.openfatture.com': { txt: ['v=DMARC1; p=none'] },
    'mail.openfatture.com': { txt: ['v=spf1 include:amazonses.com ~all'] },
  };
  const io = fake([null], dns);
  assert.equal(await mailCheck([], io), 1);
  const pending = io.logs.filter(line => line.includes('[pending]'));
  assert.deepEqual(pending, [
    '  [pending] SES identity: openfatture.com does not exist yet: deploy Openfatture-<stage>-Identity (owner-gated)',
    '  [pending] DNS SPF (domain): v=spf1 -all | v=spf1 ~all',
    '  [pending] DNS DMARC: v=DMARC1; p=none',
    '  [pending] DNS SPF (MAIL FROM): v=spf1 include:amazonses.com ~all',
    '  [pending] DNS MX (MAIL FROM): no record at mail.openfatture.com',
  ]);
  const wrongSet = fake([{ ...READY, configurationSet: undefined }]);
  assert.equal(await mailCheck([], wrongSet), 1);
  assert.ok(wrongSet.logs.includes('  [pending] SES configuration set: none'));
});

test('it refuses other credentials and bad options, and reads SES without failing on a missing identity', async () => {
  await assert.rejects(mailCheck([], fake([READY], DNS, '111111111111')), /credentials are for account 111111111111/);
  await assert.rejects(mailCheck(['--wait', '1.5'], fake([READY])), /whole minutes/);
  await assert.rejects(mailCheck(['--send'], fake([READY])), /Unknown option '--send'/);
  const calls: string[][] = [];
  const found = emailIdentityStatus(args => { calls.push(args); return JSON.stringify({ VerifiedForSendingStatus: true, DkimAttributes: { Status: 'SUCCESS' }, MailFromAttributes: { MailFromDomain: 'mail.openfatture.com', MailFromDomainStatus: 'SUCCESS' }, ConfigurationSetName: 'openfatture-prod' }); }, 'openfatture.com');
  assert.deepEqual(found, READY);
  assert.deepEqual(calls, [['sesv2', 'get-email-identity', '--email-identity', 'openfatture.com']]);
  assert.equal(emailIdentityStatus(() => { throw Object.assign(new Error('failed'), { stderr: 'An error occurred (NotFoundException) when calling the GetEmailIdentity operation' }); }, 'openfatture.com'), null);
  assert.throws(() => emailIdentityStatus(() => { throw Object.assign(new Error('failed'), { stderr: 'AccessDenied' }); }, 'openfatture.com'), /failed/);
});
