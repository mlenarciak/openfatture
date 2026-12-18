import type { CustomDomain } from './custom-domain.js';
import type { SdiGatewayConfig } from './sdi-gateway-config.js';
import { expiryChecksSchema, type ExpiryChecks } from '../../apps/api/src/ops/expiry.js';

/** Context parsers for the alarms topic and the ops expiry monitor; the deploy-profile loader runs them too. */
export type { ExpiryChecks };
type ContextReader = (name: string) => unknown;

/** The alarms e-mail comes only from the environment (OPENFATTURE_ALARM_EMAIL), never from a committed file. */
export function deploymentAlarmEmail(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>".]+$/.test(value)) throw new Error('alarmEmail must be a single e-mail address');
  return value;
}

const ISO_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const isoDate = (value: string) => ISO_SECONDS.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value.replace('Z', '.000Z');

/**
 * What the ops Lambda checks (PR-04): the ACM certificates named by the context (the CloudFront certificate in
 * us-east-1, the imported SdI TEST server certificate in eu-south-1) and the notAfter of each SdI TEST peer pin.
 * A pin is not an ACM certificate, so its date is public metadata in the profile: `sdiTestPeerNotAfter` lists
 * `<sha256>=<YYYY-MM-DDTHH:MM:SSZ>` entries, comma-separated. A `<sha256>@<notAfter>` entry in sdiTestPeerSha256
 * (the PR-06 format) is read too. Once any pin has a date, every pin needs one, so a new pin cannot go unmonitored.
 * Fingerprints are normalised like sdiTestPeerSha256 (colons removed, lower case), so `openssl x509 -fingerprint
 * -sha256` output works in both keys. The result is validated with the Lambda's own schema: a configuration the
 * Lambda would reject fails synthesis instead of every daily run.
 */
export function deploymentExpiryChecks(context: ContextReader, customDomain?: CustomDomain, sdiGateway?: SdiGatewayConfig): ExpiryChecks {
  const certificates: ExpiryChecks['certificates'] = [];
  // The context accepts upper-case certificate IDs; ACM and IAM use the lower-case ARN.
  if (customDomain) certificates.push({ arn: customDomain.certificateArn.toLowerCase(), label: `${customDomain.domainName} (CloudFront, us-east-1)` });
  if (sdiGateway) certificates.push({ arn: sdiGateway.serverCertificateArn.toLowerCase(), label: `${sdiGateway.hostname} (SdI TEST server, imported, eu-south-1)` });
  const listed = context('sdiTestPeerNotAfter');
  if (listed !== undefined && !sdiGateway) throw new Error('sdiTestPeerNotAfter requires sdiGateway=true');
  if (!sdiGateway) return expiryChecksSchema.parse({ certificates, pins: [] });
  const dates = new Map<string, string>();
  const record = (sha256: string, notAfter: string, source: string) => {
    if (!isoDate(notAfter)) throw new Error(`${source}: notAfter must be a UTC timestamp such as 2026-12-05T10:24:02Z`);
    if (dates.has(sha256) && dates.get(sha256) !== notAfter) throw new Error(`${source}: conflicting notAfter for pin ${sha256.slice(0, 12)}`);
    dates.set(sha256, notAfter);
  };
  const fingerprint = (value: string) => value.trim().replaceAll(':', '').toLowerCase();
  const pins = [...new Set(String(context('sdiTestPeerSha256') ?? '').split(',').map(entry => {
    const [pin, notAfter] = entry.trim().split('@');
    const sha256 = fingerprint(pin);
    if (notAfter !== undefined) record(sha256, notAfter, 'sdiTestPeerSha256');
    return sha256;
  }))];
  if (listed !== undefined) {
    if (typeof listed !== 'string' || !listed.trim()) throw new Error('sdiTestPeerNotAfter must list <sha256>=<notAfter> entries');
    for (const entry of listed.split(',').map(value => value.trim())) {
      const separator = entry.lastIndexOf('=');
      const sha256 = separator > 0 ? fingerprint(entry.slice(0, separator)) : '';
      const notAfter = entry.slice(separator + 1);
      if (!/^[a-f0-9]{64}$/.test(sha256) || !/^\S+$/.test(notAfter)) throw new Error('sdiTestPeerNotAfter entries are <sha256>=<notAfter> (64 hex characters, colons allowed, then a UTC timestamp)');
      if (!pins.includes(sha256)) throw new Error(`sdiTestPeerNotAfter names ${sha256.slice(0, 12)}…, which is not a pin in sdiTestPeerSha256`);
      record(sha256, notAfter, 'sdiTestPeerNotAfter');
    }
  }
  const undated = pins.filter(pin => !dates.has(pin));
  if (dates.size && undated.length) throw new Error(`every pin in sdiTestPeerSha256 needs a notAfter in sdiTestPeerNotAfter (missing: ${undated.map(pin => `${pin.slice(0, 12)}…`).join(', ')})`);
  const checks = pins.filter(pin => dates.has(pin)).map(sha256 => ({ sha256, notAfter: dates.get(sha256)!, label: `SdI TEST peer pin ${sha256.slice(0, 12)}` }));
  if (sdiGateway?.production) {
    const { peerPins, clientPin } = sdiGateway.production;
    for (const entry of [...peerPins, clientPin]) {
      const [sha256, notAfter] = entry.split('@');
      checks.push({ sha256, notAfter, label: 'SdI production ' + (entry === clientPin ? 'client' : 'peer') + ' ' + sha256.slice(0, 12) });
    }
  }
  return expiryChecksSchema.parse({ certificates, pins: checks });
}
