/**
 * npm run mail:check -- [--wait <minutes>]
 *
 * Read-only check of the sending identity of the production profile (PR-07, plan §4.7): SES reports
 * VerifiedForSendingStatus=true, DKIM SUCCESS, the MAIL FROM domain verified and the dedicated configuration set;
 * the domain's authoritative name servers serve the SPF, DMARC and MAIL FROM records of the Identity stack. Exit 0 when
 * everything holds, 1 otherwise. --wait polls every minute until it holds or the time runs out (DKIM verification can
 * take hours). It reads no secret, changes nothing and sends no e-mail.
 */
import { Resolver } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { configurationSetName, deploymentMail, dmarcRecord, DOMAIN_SPF, MAIL_FROM_SPF, mailFromMx } from '../infra/src/mail-config.js';
import { awsCli, awsReader, emailIdentityStatus, type EmailIdentityStatus } from './deploy/aws.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PROFILE = path.join(repoRoot, 'infra/deploy/prod.context.json');
const POLL_MS = 60_000;

export interface MailExpectation { account: string; region: string; domain: string; mailFromDomain: string; configurationSet: string; dmarc: string; mx: string }

/** What the Identity stack of the profile deploys, from the committed profile alone (no private values needed). */
export function mailExpectation(profileFile = PROFILE): MailExpectation {
  const profile = JSON.parse(readFileSync(profileFile, 'utf8'));
  const mail = deploymentMail(key => profile.context?.[key]);
  if (!mail) throw new Error(`${path.relative(repoRoot, profileFile)} sets no mailDomain: there is no mail identity to check`);
  return {
    account: String(profile.account), region: String(profile.region), domain: mail.domain, mailFromDomain: mail.mailFromDomain,
    configurationSet: configurationSetName(String(profile.context.stage)), dmarc: dmarcRecord(mail), mx: `10 ${mailFromMx(String(profile.region))}`,
  };
}

/** Everything the check reads; tests replace it. DNS answers come from the zone's authoritative name servers. */
export interface MailCheckIo {
  account(): string;
  identity(domain: string): EmailIdentityStatus | null;
  /** TXT strings of a name (chunks joined), [] when it has none. */
  txt(name: string): Promise<string[]>;
  /** MX records of a name as "<priority> <host>", [] when it has none. */
  mx(name: string): Promise<string[]>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(line: string): void;
}

interface Check { label: string; ok: boolean; detail: string }

export async function runChecks(want: MailExpectation, io: MailCheckIo): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (label: string, ok: boolean, detail: string) => checks.push({ label, ok, detail });
  const status = io.identity(want.domain);
  if (!status) add('SES identity', false, `${want.domain} does not exist yet: deploy Openfatture-<stage>-Identity (owner-gated)`);
  else {
    add('SES VerifiedForSendingStatus', status.verifiedForSending, String(status.verifiedForSending));
    add('SES DKIM', status.dkim === 'SUCCESS', `${status.dkim}${status.dkim === 'SUCCESS' ? '' : ' (Easy DKIM verification can take up to 72 hours)'}`);
    add('SES MAIL FROM', status.mailFromDomain === want.mailFromDomain && status.mailFrom === 'SUCCESS', `${status.mailFromDomain ?? 'none'} ${status.mailFrom}`);
    add('SES configuration set', status.configurationSet === want.configurationSet, status.configurationSet ?? 'none');
  }
  const exactly = async (label: string, name: string, read: (name: string) => Promise<string[]>, prefix: string, expected: string) => {
    try {
      const found = (await read(name)).filter(value => value.toLowerCase().startsWith(prefix.toLowerCase()));
      add(label, found.length === 1 && found[0] === expected, found.length ? found.join(' | ') : `no record at ${name}`);
    } catch (error) {
      add(label, false, `DNS lookup of ${name} failed: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`);
    }
  };
  await exactly('DNS SPF (domain)', want.domain, io.txt, 'v=spf1', DOMAIN_SPF);
  await exactly('DNS DMARC', `_dmarc.${want.domain}`, io.txt, 'v=DMARC1', want.dmarc);
  await exactly('DNS SPF (MAIL FROM)', want.mailFromDomain, io.txt, 'v=spf1', MAIL_FROM_SPF);
  await exactly('DNS MX (MAIL FROM)', want.mailFromDomain, io.mx, '', want.mx);
  return checks;
}

export async function mailCheck(argv: string[], io: MailCheckIo, profileFile = PROFILE): Promise<number> {
  const { values } = parseArgs({ args: argv, strict: true, options: { wait: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) { io.log('Usage: npm run mail:check -- [--wait <minutes>]   (read-only; see infra/README.md#mail-identity)'); return 0; }
  const minutes = values.wait === undefined ? 0 : Number(values.wait);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 4320) throw new Error('--wait takes whole minutes, 0 to 4320 (72 hours)');
  const want = mailExpectation(profileFile);
  const account = io.account();
  if (account !== want.account) throw new Error(`credentials are for account ${account}, the profile's mail identity is in ${want.account}`);
  const deadline = io.now() + minutes * 60_000;
  for (;;) {
    const checks = await runChecks(want, io);
    for (const check of checks) io.log(`  [${check.ok ? 'ok' : 'pending'}] ${check.label}: ${check.detail}`);
    if (checks.every(check => check.ok)) {
      io.log(`Mail identity ${want.domain} is ready: send the test e-mail of infra/README.md#mail-identity and inspect its headers.`);
      return 0;
    }
    if (io.now() + POLL_MS > deadline) {
      io.log(`Mail identity ${want.domain} is not ready${minutes ? ` after ${minutes} minutes` : ''}. Check again later (npm run mail:check -- --wait 60).`);
      return 1;
    }
    io.log(`Waiting ${POLL_MS / 1000} s…`);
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
  const resolver = authoritative(want.domain);
  const none = (error: NodeJS.ErrnoException) => { if (error.code === 'ENODATA' || error.code === 'ENOTFOUND') return []; throw error; };
  return {
    account: () => awsReader(run).caller().account,
    identity: domain => emailIdentityStatus(run, domain),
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
