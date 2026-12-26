// An offline consumer exercise, not a consent API. The only input is the synthetic file beside this script.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { prepareStatement, type StatementInput } from './statement-file.mts';

type Step = { action: 'grant' | 'renew' | 'read'; revision: number; account: string; at: string;
  expires?: string; checkpoint?: number; completed?: string; rows?: string[]; covers_gap?: true };
type Fixture = { object: string; company: string; livemode: boolean; account: string; steps: Step[] };

const stop = () => new Error('inconsistent fixture');
function instant(value?: string) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw stop();
  return Date.parse(value);
}

export async function rehearse(input: Fixture) {
  if (input.object !== 'synthetic_statement_expiry.v1' || input.livemode !== false ||
      input.company !== 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB' || input.account !== 'demo' ||
      !Array.isArray(input.steps) || input.steps.length > 24) throw stop();
  const target = { company: input.company, account: input.account, livemode: false };
  const accepted = new Map<string, StatementInput>();
  const pages: StatementInput[][] = [];
  let previous = 0, revision = 0, expiry = 0, discarded = 0, blocked = 0, overlaps = 0;
  let gap = false;
  for (const step of input.steps) {
    const start = instant(step.at);
    if (step.account !== input.account || start < previous) throw stop();
    previous = start;
    if (step.action === 'grant' || step.action === 'renew') {
      if (step.revision !== revision + 1 || (revision === 0 ? step.action !== 'grant' : step.action !== 'renew' || start < expiry) ||
          step.completed !== undefined || step.rows !== undefined || step.checkpoint !== undefined || step.covers_gap !== undefined) throw stop();
      expiry = instant(step.expires);
      if (expiry <= start) throw stop();
      revision = step.revision;
      continue;
    }
    // A checkpoint counts accepted synthetic references, never an old bank session or a bearer token.
    if (step.action !== 'read' || !revision || step.revision !== revision || step.checkpoint !== accepted.size ||
        step.expires !== undefined) throw stop();
    if (step.covers_gap !== undefined && (!gap || step.covers_gap !== true)) throw stop();
    if (start >= expiry) {
      if (step.completed !== undefined || step.rows !== undefined || step.covers_gap !== undefined) throw stop();
      blocked++;
      gap = true;
      continue;
    }
    previous = instant(step.completed);
    if (previous < start) throw stop();
    if (previous >= expiry) {
      // The response reached us at or after expiry. Discard the whole page before parsing it.
      discarded++;
      gap = true;
      continue;
    }
    if (!Array.isArray(step.rows) || !step.rows.length || step.rows.length > 10 ||
        !step.rows.every(row => typeof row === 'string' && /^DEMO-\d{4};[^;\r\n]+;(credit|debit);[^;\r\n]+;EUR$/.test(row))) throw stop();
    const csv = ['reference;date;direction;amount;currency', ...step.rows, ''].join('\n');
    const page = await prepareStatement(new TextEncoder().encode(csv), target, new Date(previous));
    // Renewal by itself cannot fill an unexplained interval. Our fixture supplies both
    // an explicit coverage assertion and an overlapping entry from the prior checkpoint.
    if (gap && (step.covers_gap !== true || !page.entries.some(entry => accepted.has(entry.reference_sha256)))) throw stop();
    for (const movement of page.entries) {
      const first = accepted.get(movement.reference_sha256);
      if (first && (movement.amount !== first.amount || movement.date !== first.date || movement.direction !== first.direction)) throw stop();
    }
    for (const movement of page.entries) {
      if (accepted.has(movement.reference_sha256)) overlaps++;
      else accepted.set(movement.reference_sha256, movement);
    }
    pages.push(page.entries);
    gap = false;
  }
  if (!revision) throw stop();
  const summary = { revision, discarded, blocked, overlaps, accepted: accepted.size, gap };
  return { summary, pages };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const source = await readFile(new URL('./bank-consent.json', import.meta.url));
    if (source.length > 32_768) throw stop();
    const { summary } = await rehearse(JSON.parse(source.toString('utf8')));
    console.log(JSON.stringify(summary));
  } catch {
    console.error('Statement exercise stopped. Check the original synthetic fixture, consent revision and movement references.');
    process.exitCode = 1;
  }
}
