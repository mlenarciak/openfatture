import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parsePeerPins, splitPeerPinList } from '../../apps/sdi-gateway/src/peer-pins.js';
import { contextArguments, loadDeployProfile, redact } from '../src/deploy-profile.js';
import { profileFile, syntheticProfileEnv } from './support/synth-profile.js';

const env = syntheticProfileEnv();
const readiness = env.OPENFATTURE_SDI_READINESS_FILE;
const original = JSON.parse(readFileSync(profileFile, 'utf8'));
function variant(change: (profile: any) => void) {
  const profile = structuredClone(original);
  change(profile);
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'openfatture-profile-')), 'profile.json');
  writeFileSync(file, JSON.stringify(profile));
  return file;
}

test('the production profile carries the complete context of the deployment records (R9)', () => {
  const profile = loadDeployProfile(profileFile, env);
  assert.equal(profile.stage, 'prod');
  assert.deepEqual(profile.stacks, ['Openfatture-prod-Data', 'Openfatture-prod-Identity', 'Openfatture-prod-App', 'Openfatture-prod-SdiTest']);
  for (const key of ['publicDemo', 'multiTenant', 'domainName', 'hostedZoneId', 'certificateArn', 'mailDomain', 'sdiGateway', 'sdiOperatorTenantId']) assert.ok(profile.context[key], key);
  assert.equal(profile.context.dmarcReportMailbox, undefined, 'DMARC rua stays off until the report mailbox exists');
  assert.equal(profile.context.dnsCaa, undefined, 'CAA stays off ([U] R13)');
  assert.equal(profile.context.sdiReadinessFile, readiness);
  assert.equal(profile.context.alarmEmail, 'alarms@example.invalid', 'the alarms topic always has its subscription (PR-04)');
  const optional = variant(p => { p.environmentContext.alarmEmail.required = false; });
  assert.equal(loadDeployProfile(optional, { OPENFATTURE_SDI_READINESS_FILE: readiness }).context.alarmEmail, undefined, 'optional environment values are omitted when unset');
  const args = contextArguments(profile);
  assert.ok(args.join(' ').includes('-c stage=prod') && args.join(' ').includes('-c publicDemo=true') && args.join(' ').includes('-c domainName=openfatture.com'));
  // The SdI TEST trust stays exactly as reviewed in the runbook; PR-06 changes both together.
  const runbook = readFileSync(path.resolve(path.dirname(profileFile), '../SDI-TEST-GATEWAY.md'), 'utf8');
  assert.ok(runbook.includes(profile.context.sdiTestPeerSha256), 'the documented pins match the active profile');
  const keys = ['sdiServerCertificateArn', 'sdiTruststoreBucketName', 'sdiTruststoreKey', 'sdiTruststoreVersion'];
  for (const key of keys) {
    assert.ok(profile.context[key], key);
    assert.ok(runbook.includes('`' + key + '`'), `${key} is referenced by the gateway runbook`);
  }
  const digest = createHash('sha256').update(JSON.stringify(keys.map(key => profile.context[key]))).digest('hex');
  assert.ok(runbook.includes(digest), 'the reviewed certificate and trust store match the deployment profile');
  // The pin list is restated in one sentence only, so a rotation cannot leave a stale "authorized" fingerprint behind.
  const fingerprints = (text: string) => [...new Set(text.match(/\b[0-9a-f]{64}\b/g) ?? [])].sort();
  const current = /^The current list is .*$/m.exec(runbook)?.[0] ?? '';
  const pins = [...new Set(parsePeerPins(splitPeerPinList(String(profile.context.sdiTestPeerSha256)), 'sdiTestPeerSha256').map(pin => pin.sha256))].sort();
  assert.deepEqual(fingerprints(current), pins, 'the runbook\'s current list names exactly the profile\'s pins');
  // The expiry monitor's pin dates (PR-04) date exactly the configured pins, and the current list records each date.
  const dated = profile.context.sdiTestPeerNotAfter.split(',').map(entry => entry.split('='));
  assert.deepEqual(dated.map(([sha256]) => sha256.replaceAll(':', '').toLowerCase()).sort(), pins);
  for (const [, notAfter] of dated) {
    const date = new Date(notAfter);
    assert.ok(current.includes(`${date.getUTCDate()} ${date.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })} ${date.getUTCFullYear()} at ${notAfter.slice(11, 19)} UTC`), 'sdiTestPeerNotAfter matches the current list in infra/SDI-TEST-GATEWAY.md');
  }
  assert.deepEqual(fingerprints(runbook.slice(runbook.indexOf('## Riepilogo in italiano'))), [], 'the Italian summary links to the current list instead of restating a fingerprint');
});

test('private values come only from the environment and are redacted from saved diffs', () => {
  assert.throws(() => loadDeployProfile(profileFile, {}), /OPENFATTURE_SDI_READINESS_FILE/);
  assert.throws(() => loadDeployProfile(profileFile, { OPENFATTURE_SDI_READINESS_FILE: readiness }), /set OPENFATTURE_ALARM_EMAIL \(alarmEmail\)/);
  assert.throws(() => loadDeployProfile(profileFile, { ...env, OPENFATTURE_ALARM_EMAIL: 'alarms@example.invalid, other@example.invalid' }), /single e-mail address/);
  const profile = loadDeployProfile(profileFile, env);
  assert.equal(profile.context.alarmEmail, 'alarms@example.invalid');
  assert.equal(redact('Endpoint: alarms@example.invalid', profile), 'Endpoint: <OPENFATTURE_ALARM_EMAIL>');
  // An earlier value still in the deployed template is not in the environment any more: patterns catch it.
  assert.equal(redact('[-] Endpoint: previous.owner@example.invalid', profile), '[-] Endpoint: <redacted e-mail>');
  const dmarc = { ...profile, context: { ...profile.context, mailDomain: 'openfatture.com', dmarcReportMailbox: 'dmarc' } };
  assert.equal(redact('[-] "v=DMARC1; p=reject; rua=mailto:old@openfatture.com"\n[+] "v=DMARC1; p=reject; rua=mailto:dmarc@openfatture.com"', dmarc),
    '[-] "v=DMARC1; p=reject; rua=mailto:<redacted e-mail>"\n[+] "v=DMARC1; p=reject; rua=mailto:dmarc@openfatture.com"', 'the approved diff shows where DMARC reports go');
  assert.equal(redact('rua=mailto:dmarc@openfatture.com', profile), 'rua=mailto:<redacted e-mail>', 'only the address the profile derives');
  assert.equal(redact('file /home/alice/readiness.json and /root/ops/readiness.json', profile, '/root'), 'file <home>/readiness.json and <home>/ops/readiness.json');
  assert.equal(redact('image repo@sha256:abc react@18.3.1 arn:aws:iam::111111111111:root', profile), 'image repo@sha256:abc react@18.3.1 arn:aws:iam::111111111111:root');
  assert.deepEqual(profile.environment, [
    { key: 'sdiReadinessFile', variable: 'OPENFATTURE_SDI_READINESS_FILE', required: true, set: true },
    { key: 'alarmEmail', variable: 'OPENFATTURE_ALARM_EMAIL', required: true, set: true },
  ]);
  assert.throws(() => loadDeployProfile(variant(p => { p.context.alarmEmail = 'x'; }), env), /must come from environmentContext/);
  assert.throws(() => loadDeployProfile(variant(p => { p.context.sdiOperatorTenantId = 'ops@example.invalid'; }), env), /e-mail address or key material/);
  assert.throws(() => loadDeployProfile(variant(p => { p.environmentContext.alarmEmail.variable = 'HOME'; }), env), /OPENFATTURE_/);
});

test('an overlapping pin list and a desired count are valid profile values, and pins survive diff redaction (PR-06)', () => {
  const next = 'cd'.repeat(32);
  // The deployed pin's own date, from the profile, so the test follows a rotation.
  const [, deployedNotAfter] = String(original.context.sdiTestPeerNotAfter).split('=');
  const pins = `${original.context.sdiTestPeerSha256}@${deployedNotAfter},${next}@2029-11-27T03:34:47Z`;
  // The expiry monitor (PR-04) needs a date for every pin; the list's own @notAfter values must agree with sdiTestPeerNotAfter.
  const notAfter = `${original.context.sdiTestPeerNotAfter},${next}=2029-11-27T03:34:47Z`;
  const profile = loadDeployProfile(variant(p => { p.context.sdiTestPeerSha256 = pins; p.context.sdiTestPeerNotAfter = notAfter; p.context.sdiReceiverDesiredCount = '0'; }), env);
  assert.equal(profile.context.sdiTestPeerSha256, pins);
  assert.equal(profile.context.sdiReceiverDesiredCount, '0');
  assert.ok(contextArguments(profile).join(' ').includes(`-c sdiTestPeerSha256=${pins}`));
  assert.equal(redact(`SDI_TEST_PEER_SHA256: ${pins}`, profile), `SDI_TEST_PEER_SHA256: ${pins}`);
  // A new pin cannot go unmonitored, and the two keys cannot disagree on a date.
  assert.throws(() => loadDeployProfile(variant(p => { p.context.sdiTestPeerSha256 = `${original.context.sdiTestPeerSha256},${next}`; }), env), /needs a notAfter in sdiTestPeerNotAfter \(missing: cdcdcdcdcdcd…\)/);
  assert.throws(() => loadDeployProfile(variant(p => { p.context.sdiTestPeerSha256 = pins; p.context.sdiTestPeerNotAfter = notAfter.replace('2029-11-27', '2029-11-28'); }), env), /conflicting notAfter/);
  // Only the pin list may carry '@', and only in the strict fingerprint@instant form.
  assert.throws(() => loadDeployProfile(variant(p => { p.context.sdiTestPeerSha256 = 'ops@example.invalid'; }), env), /sdiTestPeerSha256 entry 1/);
  assert.throws(() => loadDeployProfile(variant(p => { p.context.sdiProviderContext = 'ops@example.invalid'; }), env), /e-mail address or key material/);
});

test('the loader rejects drifted or incomplete profiles before any AWS call', () => {
  assert.throws(() => loadDeployProfile(variant(p => { p.context.publicDemo = 'yes'; }), env), /publicDemo must be true or false/);
  assert.throws(() => loadDeployProfile(variant(p => { delete p.context.certificateArn; }), env), /supplied together/);
  assert.throws(() => loadDeployProfile(variant(p => { p.context.unknownFlag = true; }), env), /unknown context key unknownFlag/);
  assert.throws(() => loadDeployProfile(variant(p => { p.stacks = ['Openfatture-prod-Data', 'Openfatture-prod-Identity', 'Openfatture-prod-App']; }), env), /must include Openfatture-prod-SdiTest/);
  assert.throws(() => loadDeployProfile(variant(p => { p.stacks = ['Openfatture-prod-Data', 'Openfatture-prod-App', 'Openfatture-prod-SdiTest']; }), env), /must include Openfatture-prod-Identity/);
  assert.throws(() => loadDeployProfile(variant(p => { p.context.mailDomain = 'example.com'; }), env), /mailDomain must be openfatture.com or one of its subdomains/);
  assert.throws(() => loadDeployProfile(variant(p => { p.context.dmarcReportMailbox = 'dmarc@openfatture.com'; }), env), /e-mail address or key material/);
  assert.throws(() => loadDeployProfile(variant(p => { p.stacks.push('OtherProject-Data'); }), env), /Openfatture-prod-\* stacks/);
  assert.throws(() => loadDeployProfile(variant(p => { p.account = '1234'; }), env), /12-digit/);
  assert.throws(() => loadDeployProfile(variant(p => { p.context.stage = 'staging'; }), env), /stage must be dev or prod/);
  assert.throws(() => loadDeployProfile(variant(p => { p.context.sdiTestPeerSha256 = 'not-a-pin'; }), env), /sdiTestPeerSha256/);
  assert.throws(() => loadDeployProfile(variant(p => { p.context.sdiReceiverDesiredCount = '3'; }), env), /sdiReceiverDesiredCount/);
  assert.throws(() => loadDeployProfile(variant(p => { p.context.sdiReceiverDesiredCount = 0; }), env), /must be a string or a boolean/);
  assert.throws(() => loadDeployProfile(variant(p => { p.ownerPrincipalArns = ['owner']; }), env), /ownerPrincipalArns/);
  const owner = `arn:aws:sts::${original.account}:assumed-role/Owner/`;
  assert.deepEqual(loadDeployProfile(variant(p => { p.ownerPrincipalArns = [owner]; }), env).ownerPrincipalArns, [owner]);
});
