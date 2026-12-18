import assert from 'node:assert/strict';
import { test } from 'node:test';
import { peerPinCheck } from '../deploy/peer-pins.js';
import type { CfnTemplate } from '../deploy/preflight.js';

// Synthetic fingerprints only.
const [old, next, typo] = ['ab', 'cd', 'ef'].map(byte => byte.repeat(32));
const SDI = 'Openfatture-prod-SdiTest';
const before = '2026-12-01T00:00:00Z', after = '2026-12-06T00:00:00Z';
function sdiTest(pins: string, desiredCount = 1): CfnTemplate {
  return { Resources: {
    ReceiverTask117FD5BA: { Type: 'AWS::ECS::TaskDefinition', Properties: { ContainerDefinitions: [{ Environment: [{ Name: 'SDI_PROXY_MODE', Value: 'alb' }, { Name: 'SDI_TEST_PEER_SHA256', Value: pins }] }] } },
    ReceiverService: { Type: 'AWS::ECS::Service', Properties: { DesiredCount: desiredCount } },
  } };
}
const check = (deployed: CfnTemplate | null, planned: CfnTemplate | null, instant: string) => peerPinCheck(SDI, deployed, planned, new Date(instant));
const messages = (result: ReturnType<typeof check>) => result.findings.map(finding => `${finding.severity} ${finding.rule}: ${finding.message}`);

test('the rotation overlap and its retirement plan without findings while every entry is active', () => {
  assert.deepEqual(check(sdiTest(old), sdiTest(`${old}@2026-12-05T10:24:02Z,${next}@2029-11-27T03:34:47Z`), before), { findings: [], notices: [] });
  assert.deepEqual(check(sdiTest(`${old}@2026-12-05T10:24:02Z,${next}`), sdiTest(next), after), { findings: [], notices: [] });
  assert.deepEqual(check(null, sdiTest(old), after), { findings: [], notices: [] }, 'a bare pin has no notAfter to check');
  assert.deepEqual(check(null, { Resources: { Api: { Type: 'AWS::Lambda::Function', Properties: {} } } }, after), { findings: [], notices: [] }, 'other stacks have no pin list');
});

test('a new entry already past its notAfter is blocked: a year typo shows up in the plan, not as 403s after the old pin expires', () => {
  const result = check(sdiTest(old), sdiTest(`${old}@2026-12-05T10:24:02Z,${typo}@2025-11-27T03:34:47Z`), before);
  assert.deepEqual(messages(result), ['blocked sdi-peer-pins: sdiTestPeerSha256 entry 2 is new in this plan but already past its notAfter: check its date against the certificate\'s validUntil']);
  for (const message of messages(result)) assert.ok(!message.includes(typo.slice(0, 16)), 'no fingerprint in the message');
});

test('a deployed entry past its notAfter is a notice to retire it, and blocks nothing while another entry is active', () => {
  const overlap = sdiTest(`${old}@2026-12-05T10:24:02Z,${next}@2029-11-27T03:34:47Z`);
  const result = check(overlap, sdiTest(`${old}@2026-12-05T10:24:02Z,${next}@2029-11-27T03:34:47Z`, 0), after);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.notices, ['sdiTestPeerSha256 entry 1 is past its notAfter and no longer authorizes its certificate: retire it in a reviewed PR (infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin)']);
  // Retiring a pin early with a past notAfter is a deliberate change to a deployed entry, not a typo.
  assert.deepEqual(check(sdiTest(`${old},${next}`), sdiTest(`${old}@2026-12-02T00:00:00Z,${next}`), after).findings, []);
});

test('no active entry blocks a running receiver, and scaling it to zero stays deployable', () => {
  const expired = sdiTest(`${old}@2026-12-05T10:24:02Z`);
  assert.deepEqual(messages(check(expired, expired, after)), ['blocked sdi-peer-pins: no sdiTestPeerSha256 entry is active now, so the running receiver would refuse every SdI TEST delivery while its health check stays green: add the replacement pin, or set sdiReceiverDesiredCount to "0"']);
  assert.deepEqual(check(expired, sdiTest(`${old}@2026-12-05T10:24:02Z`, 0), after), { findings: [], notices: ['sdiTestPeerSha256 entry 1 is past its notAfter and no longer authorizes its certificate: retire it in a reviewed PR (infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin)'] });
});

test('a malformed planned list is blocked with the parser message', () => {
  assert.deepEqual(messages(check(null, sdiTest(`${old},`), before)), ['blocked sdi-peer-pins: sdiTestPeerSha256 entry 2: the fingerprint must be 64 hex digits (the SHA-256 of the DER certificate, optional \':\' separators)']);
});

test('TEST at zero cannot mask the independent running production receiver or its client expiry', () => {
  const state = (pins: string): CfnTemplate => ({ Resources: {
    ...sdiTest(old, 0).Resources,
    ProductionTask: { Type: 'AWS::ECS::TaskDefinition', Properties: { ContainerDefinitions: [{ Environment: [{ Name: 'SDI_PROD_PEER_SHA256', Value: pins }] }] } },
    ProductionReceiver: { Type: 'AWS::ECS::Service', Properties: { TaskDefinition: { Ref: 'ProductionTask' }, DesiredCount: 2 } },
  } });
  const expired = state(next + '@2026-12-05T10:24:02Z');
  assert.match(messages(check(expired, expired, after)).join(), /no sdiProdPeerSha256 entry is active/);
  assert.match(messages(check(null, state(next), after)).join(), /requires dated pins/);
  assert.deepEqual(check(null, expired, before).findings, []);
  const sender = { Metadata: { 'OpenFatture::GatedContext': { sdiProduction: true, sdiClientSha256: old + '@2026-12-05T10:24:02Z' } } };
  assert.match(messages(check(null, sender, after)).join(), /sdiClientSha256 requires one active/);
  assert.deepEqual(check(null, sender, before).findings, []);
});
