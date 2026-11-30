/**
 * npm run mail:check -- [--wait <minutes>]
 *
 * Read-only check of the sending identity of the production profile (PR-07, plan §4.7): SES reports
 * VerifiedForSendingStatus=true, DKIM SUCCESS, the MAIL FROM domain verified and the dedicated configuration set;
 * the domain's authoritative name servers serve the SPF, DMARC and MAIL FROM records of the Identity stack. It also
 * warns when the alarms topic of PR-04 is missing or has no confirmed subscription.
 *
 * Exit 0 when everything holds. Exit 2 as soon as a check fails in a way waiting cannot fix (a missing identity, a
 * wrong or missing DNS record, DKIM or MAIL FROM FAILED, another configuration set). Exit 1 when checks are still
 * pending (SES verifying, or a transient lookup error) once the time runs out. --wait polls every minute (DKIM
 * verification can take hours) and prints only what changed. It reads no secret, changes nothing and sends no e-mail.
 * It covers the production profile only; infra/README.md#mail-identity lists the same checks by hand for a dev stage.
 */
import { Resolver } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { alarmsTopicName, configurationSetName, deploymentMail, dmarcRecord, DOMAIN_SPF, MAIL_FROM_SPF, mailFromMx } from '../infra/src/mail-config.js';
import { awsCli, awsErrorCode, awsReader, emailIdentityStatus, topicSubscriptions, type EmailIdentityStatus } from './deploy/aws.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PROFILE = path.join(repoRoot, 'infra/deploy/prod.context.json');
const POLL_MS = 60_000;
const PLAN = 'npm run deploy:prod -- plan --stacks Identity';

export interface MailExpectation {
  account: string; region: string; stack: string; domain: string; mailFromDomain: string; configurationSet: string; dmarc: string; mx: string; alarmsTopic: string;
}

/** What the Identity stack of the profile deploys, from the committed profile alone (no private values needed). */
export function mailExpectation(profileFile = PROFILE): MailExpectation {
  const profile = JSON.parse(readFileSync(profileFile, 'utf8'));
  const mail = deploymentMail(key => profile.context?.[key]);
  if (!mail) throw new Error(`${path.relative(repoRoot, profileFile)} sets no mailDomain: there is no mail identity to check`);
  const stage = String(profile.context.stage);
  return {
    account: String(profile.account), region: String(profile.region), stack: `Openfatture-${stage}-Identity`, domain: mail.domain, mailFromDomain: mail.mailFromDomain,
    configurationSet: configurationSetName(stage), dmarc: dmarcRecord(mail), mx: `10 ${mailFromMx(String(profile.region))}`, alarmsTopic: alarmsTopicName(stage),
  };
}

/** Everything the check reads; tests replace it. DNS answers come from the zone's authoritative name servers. */
export interface MailCheckIo {
  account(): string;
  /** sesv2 get-email-identity: null when the identity does not exist; throws on any other AWS error. */
  identity(domain: string): EmailIdentityStatus | null;
  /** Confirmed subscriptions of the alarms topic of this account and Region, or null when it does not exist. */
  alarmsTopic(name: string): number | null;
  /** TXT strings of a name (chunks joined), [] when it has none. */
  txt(name: string): Promise<string[]>;
  /** MX records of a name as "<priority> <host>", [] when it has none. */
  mx(name: string): Promise<string[]>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(line: string): void;
}

/** ok; pending: may still succeed by waiting; failed: needs a fix first. */
type State = 'ok' | 'pending' | 'failed';
interface Check { label: string; state: State; detail: string }
/** SES verification states that resolve by themselves; FAILED and NOT_CONFIGURED do not. */
const IN_PROGRESS = new Set(['PENDING', 'NOT_STARTED', 'TEMPORARY_FAILURE']);
const sesState = (status: string): State => (status === 'SUCCESS' ? 'ok' : IN_PROGRESS.has(status) ? 'pending' : 'failed');

export async function runChecks(want: MailExpectation, io: MailCheckIo): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (label: string, state: State, detail: string) => checks.push({ label, state, detail });
  const outside = `the identity was changed outside ${want.stack}`;
  let status: EmailIdentityStatus | null | undefined;
  try { status = io.identity(want.domain); } catch (error) {
    // Throttling, a network error or expired credentials must not end a long --wait; missing permissions do.
    const code = awsErrorCode(error);
    if (/AccessDenied/i.test(code)) throw error;
    add('SES identity', 'pending', `lookup failed (${code}); retrying`);
  }
  if (status === null) add('SES identity', 'failed', `${want.domain} does not exist: deploy ${want.stack} first (${PLAN}, owner-gated)`);
  else if (status) {
    add('SES VerifiedForSendingStatus', status.verifiedForSending ? 'ok' : 'pending', String(status.verifiedForSending));
    add('SES DKIM', sesState(status.dkim), status.dkim === 'PENDING' ? 'PENDING (Easy DKIM verification can take up to 72 hours)'
      : status.dkim === 'FAILED' ? `FAILED: SES did not find the three <token>._domainkey.${want.domain} CNAMEs; restore the records of ${want.stack}` : status.dkim);
    if (status.mailFromDomain !== want.mailFromDomain) add('SES MAIL FROM', 'failed', `${status.mailFromDomain ?? 'none'} (expected ${want.mailFromDomain}): ${outside}`);
    else add('SES MAIL FROM', sesState(status.mailFrom), `${status.mailFromDomain} ${status.mailFrom}${status.mailFrom === 'FAILED' ? `: SES did not find the MX record of ${want.mailFromDomain}` : ''}`);
    add('SES configuration set', status.configurationSet === want.configurationSet ? 'ok' : 'failed', status.configurationSet === want.configurationSet ? want.configurationSet : `${status.configurationSet ?? 'none'} (expected ${want.configurationSet}): ${outside}`);
  }
  // CloudFormation finishes only when Route 53 serves the records, and the answers come from the authoritative
  // servers: a wrong or missing record does not fix itself by waiting.
  const exactly = async (label: string, name: string, read: (name: string) => Promise<string[]>, prefix: string, expected: string) => {
    try {
      const found = (await read(name)).filter(value => value.toLowerCase().startsWith(prefix.toLowerCase()));
      if (found.length === 1 && found[0] === expected) add(label, 'ok', expected);
      else add(label, 'failed', `${found.length ? found.join(' | ') : `no record at ${name}`} (expected exactly "${expected}")`);
    } catch (error) {
      add(label, 'pending', `DNS lookup of ${name} failed (${(error as NodeJS.ErrnoException).code ?? (error as Error).message}); retrying`);
    }
  };
  await exactly('DNS SPF (domain)', want.domain, io.txt, 'v=spf1', DOMAIN_SPF);
  await exactly('DNS DMARC', `_dmarc.${want.domain}`, io.txt, 'v=DMARC1', want.dmarc);
  await exactly('DNS SPF (MAIL FROM)', want.mailFromDomain, io.txt, 'v=spf1', MAIL_FROM_SPF);
  await exactly('DNS MX (MAIL FROM)', want.mailFromDomain, io.mx, '', want.mx);
  return checks;
}

/** One informational line: the Identity alarms notify the PR-04 topic by name, which CloudWatch never validates. */
function alarmsTopicNote(want: MailExpectation, io: MailCheckIo): string {
  const label = `Alarms topic ${want.alarmsTopic}`;
  try {
    const confirmed = io.alarmsTopic(want.alarmsTopic);
    if (confirmed === null) return `  [warn] ${label}: does not exist yet (PR-04), so the reputation alarms notify nobody`;
    if (confirmed === 0) return `  [warn] ${label}: no confirmed subscription, so the reputation alarms notify nobody`;
    return `  [ok] ${label}: ${confirmed} confirmed subscription${confirmed === 1 ? '' : 's'}`;
  } catch (error) {
    return `  [warn] ${label}: could not be read (${awsErrorCode(error)})`;
  }
}

export async function mailCheck(argv: string[], io: MailCheckIo, profileFile = PROFILE): Promise<number> {
  const { values } = parseArgs({ args: argv, strict: true, options: { wait: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) { io.log('Usage: npm run mail:check -- [--wait <minutes>]   (read-only; exit 0 ready, 1 still pending, 2 failed; see infra/README.md#mail-identity)'); return 0; }
  const minutes = values.wait === undefined ? 0 : Number(values.wait);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 4320) throw new Error('--wait takes whole minutes, 0 to 4320 (72 hours)');
  const want = mailExpectation(profileFile);
  const account = io.account();
  if (account !== want.account) throw new Error(`credentials are for account ${account}, the profile's mail identity is in ${want.account}`);
  io.log(alarmsTopicNote(want, io));
  const start = io.now(), deadline = start + minutes * 60_000;
  const shown = new Map<string, string>();
  for (let round = 1; ; round += 1) {
    const checks = await runChecks(want, io);
    for (const check of checks) {
      const line = `  [${check.state}] ${check.label}: ${check.detail}`;
      if (shown.get(check.label) !== line) { io.log(line); shown.set(check.label, line); }
    }
    if (checks.every(check => check.state === 'ok')) {
      io.log(`Mail identity ${want.domain} is ready: send the test e-mail of infra/README.md#mail-identity and inspect its headers.`);
      return 0;
    }
    if (checks.some(check => check.state === 'failed')) {
      io.log(`Mail identity ${want.domain} has a failed check that waiting cannot fix: correct the [failed] items above (infra/README.md#mail-identity), then run npm run mail:check again.`);
      return 2;
    }
    if (io.now() + POLL_MS > deadline) {
      io.log(`Mail identity ${want.domain} is not ready${minutes ? ` after ${minutes} minutes` : ' yet'}: checks are still pending. Check again later: npm run mail:check -- --wait 60`);
      return 1;
    }
    const elapsed = Math.round((io.now() - start) / 60_000);
    if (round === 1) io.log(`Waiting for the pending checks: polling every ${POLL_MS / 1000} s for up to ${minutes} minutes, printing only changes.`);
    else if (elapsed % 30 === 0) io.log(`Still pending after ${elapsed} minutes: ${checks.filter(check => check.state === 'pending').map(check => check.label).join(', ')}.`);
    await io.sleep(POLL_MS);
  }
}

/** A resolver bound to the authoritative name servers of the zone that holds `domain` (no stale negative caching). */
async function authoritative(domain: string): Promise<Resolver> {
  const base = new Resolver({ timeout: 5000, tries: 2 });
  for (let name = domain; name.includes('.'); name = name.slice(name.indexOf('.') + 1)) {
    const servers = await base.resolveNs(name).catch(() => [] as string[]);
    const addresses = (await Promise.all(servers.map(server => base.resolve4(server).catch(() => [] as string[])))).flat();
    if (addresses.length) {
      const resolver = new Resolver({ timeout: 5000, tries: 2 });
      resolver.setServers(addresses);
      return resolver;
    }
  }
  return base;
}

function processIo(want: MailExpectation): MailCheckIo {
  const run = awsCli(want.region);
  let caller: { account: string; arn: string } | undefined;
  const who = () => (caller ??= awsReader(run).caller());
  const resolver = authoritative(want.domain);
  const none = (error: NodeJS.ErrnoException) => { if (error.code === 'ENODATA' || error.code === 'ENOTFOUND') return []; throw error; };
  return {
    account: () => who().account,
    identity: domain => emailIdentityStatus(run, domain),
    alarmsTopic: name => topicSubscriptions(run, `arn:${who().arn.split(':')[1]}:sns:${want.region}:${who().account}:${name}`),
    txt: async name => (await resolver).resolveTxt(name).then(records => records.map(chunks => chunks.join('')), none),
    mx: async name => (await resolver).resolveMx(name).then(records => records.map(record => `${record.priority} ${record.exchange}`), none),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    now: () => Date.now(),
    log: line => console.log(line),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await mailCheck(process.argv.slice(2), processIo(mailExpectation()));
  } catch (error) {
    console.error(`mail:check: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
