import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { awsErrorCode, awsReader, emailIdentityStatus, topicSubscriptions, type EmailIdentityStatus } from '../deploy/aws.js';
import { mailCheck, mailExpectation, PROFILE, type MailCheckIo } from '../mail-check.js';

const READY: EmailIdentityStatus = { verifiedForSending: true, dkim: 'SUCCESS', mailFromDomain: 'mail.openfatture.com', mailFrom: 'SUCCESS', configurationSet: 'openfatture-prod' };
const DNS: Record<string, { txt?: string[]; mx?: string[] }> = {
  'openfatture.com': { txt: ['v=spf1 -all', 'google-site-verification=synthetic'] },
  '_dmarc.openfatture.com': { txt: ['v=DMARC1; p=reject'] },
  'mail.openfatture.com': { txt: ['v=spf1 include:amazonses.com -all'], mx: ['10 feedback-smtp.eu-south-1.amazonses.com'] },
};

/** Account-portable (ADR-0001): the account comes from the committed profile. */
const ACCOUNT = JSON.parse(readFileSync(PROFILE, 'utf8')).account as string;
type Answer = EmailIdentityStatus | null | Error;
const cliError = (code: string) => Object.assign(new Error('Command failed: aws sesv2 get-email-identity'), { stderr: `An error occurred (${code}) when calling the GetEmailIdentity operation: synthetic` });

/** SES and DNS answers in memory; `statuses` are returned one per check round (the last one repeats); an Error is thrown. */
function fake(statuses: Answer[], dns = DNS, account = ACCOUNT, topic: number | null | Error = 1) {
  const logs: string[] = [];
  let clock = 0, round = 0;
  const io: MailCheckIo & { logs: string[]; sleeps: number } = {
    logs, sleeps: 0,
    account: () => account,
    identity: domain => {
      assert.equal(domain, 'openfatture.com');
      const answer = statuses[Math.min(round++, statuses.length - 1)];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    alarmsTopic: name => { assert.equal(name, 'openfatture-prod-alarms'); if (topic instanceof Error) throw topic; return topic; },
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
    account: ACCOUNT, region: 'eu-south-1', stack: 'Openfatture-prod-Identity', domain: 'openfatture.com', mailFromDomain: 'mail.openfatture.com',
    configurationSet: 'openfatture-prod', dmarc: 'v=DMARC1; p=reject', mx: '10 feedback-smtp.eu-south-1.amazonses.com', alarmsTopic: 'openfatture-prod-alarms',
  });
  const profile = JSON.parse(readFileSync(PROFILE, 'utf8'));
  delete profile.context.mailDomain;
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'openfatture-mail-')), 'profile.json');
  writeFileSync(file, JSON.stringify(profile));
  assert.throws(() => mailExpectation(file), /sets no mailDomain/);
});

test('a verified identity with live SPF, DMARC and MAIL FROM records passes, and the alarms topic is reported', async () => {
  const io = fake([READY]);
  assert.equal(await mailCheck([], io), 0);
  assert.equal(io.logs[0], '  [ok] Alarms topic openfatture-prod-alarms: 1 confirmed subscription');
  assert.equal(io.logs.filter(line => line.includes('[ok]')).length, 9, io.logs.join('\n'));
  assert.match(io.logs.at(-1)!, /is ready: send the test e-mail/);
  for (const [topic, note] of [[null, 'does not exist yet (PR-04), so the reputation alarms notify nobody'], [0, 'no confirmed subscription, so the reputation alarms notify nobody'], [new Error('x'), 'could not be read (x)']] as const) {
    const warned = fake([READY], DNS, ACCOUNT, topic);
    assert.equal(await mailCheck([], warned), 0, 'the topic is a warning: PR-15 needs only the identity');
    assert.equal(warned.logs[0], `  [warn] Alarms topic openfatture-prod-alarms: ${note}`);
  }
});

test('--wait polls through pending SES states and transient errors, prints only changes, and gives up at the deadline', async () => {
  const pending = { ...READY, verifiedForSending: false, dkim: 'PENDING', mailFrom: 'PENDING' };
  const io = fake([pending, cliError('ExpiredTokenException'), cliError('Throttling'), pending, READY]);
  assert.equal(await mailCheck(['--wait', '10'], io), 0);
  assert.equal(io.sleeps, 4);
  assert.ok(io.logs.includes('  [pending] SES DKIM: PENDING (Easy DKIM verification can take up to 72 hours)'));
  assert.ok(io.logs.includes('  [pending] SES identity: lookup failed (ExpiredTokenException); retrying'));
  assert.ok(io.logs.includes('  [pending] SES identity: lookup failed (Throttling); retrying'));
  assert.equal(io.logs.filter(line => line.startsWith('  [ok] DNS SPF (domain)')).length, 1, 'an unchanged check is printed once');
  const stuck = fake([{ ...pending, dkim: 'TEMPORARY_FAILURE' }]);
  assert.equal(await mailCheck(['--wait', '61'], stuck), 1);
  assert.equal(stuck.sleeps, 61);
  assert.ok(stuck.logs.includes('  [pending] SES DKIM: TEMPORARY_FAILURE'), 'the 72-hour note is only for PENDING');
  assert.ok(stuck.logs.length < 20, stuck.logs.join('\n'));
  assert.deepEqual(stuck.logs.filter(line => line.startsWith('Still pending')), ['Still pending after 30 minutes: SES VerifiedForSendingStatus, SES DKIM, SES MAIL FROM.', 'Still pending after 60 minutes: SES VerifiedForSendingStatus, SES DKIM, SES MAIL FROM.']);
  assert.match(stuck.logs.at(-1)!, /not ready after 61 minutes: checks are still pending/);
  const once = fake([pending]);
  assert.equal(await mailCheck([], once), 1);
  assert.equal(once.sleeps, 0, 'without --wait it checks once');
  await assert.rejects(mailCheck(['--wait', '10'], fake([cliError('AccessDeniedException')])), /get-email-identity/, 'missing permissions fail at once');
});

test('a missing identity, weak or duplicate SPF, a relaxed DMARC policy and a missing MX fail at once, even with --wait', async () => {
  const dns = {
    'openfatture.com': { txt: ['v=spf1 -all', 'v=spf1 ~all'] },
    '_dmarc.openfatture.com': { txt: ['v=DMARC1; p=none'] },
    'mail.openfatture.com': { txt: ['v=spf1 include:amazonses.com ~all'] },
  };
  const io = fake([null], dns);
  assert.equal(await mailCheck(['--wait', '60'], io), 2);
  assert.equal(io.sleeps, 0, 'waiting cannot fix a wrong record');
  assert.deepEqual(io.logs.filter(line => line.startsWith('  [failed]')), [
    '  [failed] SES identity: openfatture.com does not exist: deploy Openfatture-prod-Identity first (npm run deploy:prod -- plan --stacks Identity, owner-gated)',
    '  [failed] DNS SPF (domain): v=spf1 -all | v=spf1 ~all (expected exactly "v=spf1 -all")',
    '  [failed] DNS DMARC: v=DMARC1; p=none (expected exactly "v=DMARC1; p=reject")',
    '  [failed] DNS SPF (MAIL FROM): v=spf1 include:amazonses.com ~all (expected exactly "v=spf1 include:amazonses.com -all")',
    '  [failed] DNS MX (MAIL FROM): no record at mail.openfatture.com (expected exactly "10 feedback-smtp.eu-south-1.amazonses.com")',
  ]);
  assert.match(io.logs.at(-1)!, /has a failed check that waiting cannot fix/);
  for (const [status, line] of [
    [{ ...READY, configurationSet: undefined }, '  [failed] SES configuration set: none (expected openfatture-prod): the identity was changed outside Openfatture-prod-Identity'],
    [{ ...READY, verifiedForSending: false, dkim: 'FAILED' }, '  [failed] SES DKIM: FAILED: SES did not find the three <token>._domainkey.openfatture.com CNAMEs; restore the records of Openfatture-prod-Identity'],
    [{ ...READY, mailFrom: 'FAILED' }, '  [failed] SES MAIL FROM: mail.openfatture.com FAILED: SES did not find the MX record of mail.openfatture.com'],
  ] as const) {
    const failed = fake([status]);
    assert.equal(await mailCheck(['--wait', '60'], failed), 2);
    assert.ok(failed.logs.includes(line), failed.logs.join('\n'));
    assert.equal(failed.sleeps, 0);
  }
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
  assert.equal(topicSubscriptions(() => JSON.stringify({ Attributes: { SubscriptionsConfirmed: '2' } }), 'arn:aws:sns:eu-south-1:111111111111:openfatture-prod-alarms'), 2);
  assert.equal(topicSubscriptions(() => { throw Object.assign(new Error('failed'), { stderr: 'An error occurred (NotFound) when calling the GetTopicAttributes operation: Topic does not exist' }); }, 'arn:x'), null);
  assert.equal(awsErrorCode(cliError('ExpiredTokenException')), 'ExpiredTokenException');
  const zone: string[][] = [];
  const reader = awsReader(args => { zone.push(args); return JSON.stringify({ ResourceRecordSets: [{ Name: '_dmarc.openfatture.com.', Type: args[7] }] }); });
  assert.equal(reader.recordSetExists('Z1', '_dmarc.openfatture.com.', 'TXT'), true);
  assert.deepEqual(zone[0], ['route53', 'list-resource-record-sets', '--hosted-zone-id', 'Z1', '--start-record-name', '_dmarc.openfatture.com.', '--start-record-type', 'TXT', '--max-items', '1']);
  assert.equal(awsReader(() => JSON.stringify({ ResourceRecordSets: [{ Name: 'mail.openfatture.com.', Type: 'MX' }] })).recordSetExists('Z1', '_dmarc.openfatture.com.', 'TXT'), false, 'the next record in the zone is not a match');
});
