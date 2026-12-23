import { z } from 'zod';
import { todayInRome } from '@openfatture/domain';
import { when } from '@openfatture/storage';
import {
  customerRecordSchema, documentOf, entityOf, keys, type Storage, type UnitOfWork,
} from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { asInvoice, confirmed, damaged, inspectBalance, notFound } from './collections-balance.js';
import { preview, type Message, type Preview, type Selection } from './communications-schema.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';
import { issuerFingerprint } from './invoice-notes.js';

export const changed = () => new ProblemError('communication_changed');
export const digestOf = (value: unknown) => sha256(canonical(value));
export const author = ({ actor }: CompanyAccess) => {
  if (actor.type === 'system') throw new ProblemError('permission_denied');
  return { type: actor.type, id: actor.type === 'user' ? actor.subject : actor.key };
};
const address = z.email().max(254).refine(value =>
  /^[A-Za-z0-9_+.'%-]+@[A-Za-z0-9.-]+$/.test(value) && value.split('@')[0]!.length <= 64);
const quotaLimit = 50;
const clean = (value: string) => value.replace(/[\p{C}\p{Z}]+/gu, ' ').trim();

function copy(selection: Selection, title: string, company: string, number: string, recipient: string,
    live: boolean, remaining: string | null, due: Message['content']['due_date']): Message['content'] {
  const reminder = selection.kind === 'reminder';
  const it = selection.language === 'it';
  const label = title + ' n. ' + number + ' di ' + company;
  const subject = (live ? '' : '[TEST] ') + (reminder ? it ? 'Promemoria · ' : 'Reminder · ' : '') + label;
  const intro = live ? '' : it ? 'PROVA · Nessun invio al cliente\n\n' : 'TEST · No email sent to the customer\n\n';
  const lines = reminder ? it ? [
    'Dai nostri dati risulta un saldo di ' + remaining!.replace('.', ',') + ' EUR con scadenza ' + due + '.',
    'Se hai già pagato, ignora questo promemoria. In caso di dubbi contattaci prima di procedere.',
  ] : [
    'Our records show an outstanding balance of EUR ' + remaining + ' due on ' + due + '.',
    'If you have already paid, please disregard this reminder. Contact us if anything looks wrong.',
  ] : it ? [
    'In allegato trovi la copia di cortesia in PDF.',
    'Per il documento elettronico originale consulta la tua area riservata sul sito dell’Agenzia delle Entrate.',
  ] : [
    'Please find the courtesy copy attached as a PDF.',
    'For the original electronic document, visit your private area on the Italian Revenue Agency website.',
  ];
  return { recipient, subject, body: intro + [label, ...lines, company].join('\n\n'),
    attach_pdf: !reminder, remaining, due_date: due };
}

// Preview tokens include the actor, civil day, exact source and current permissions-sensitive inputs.
// A later list or retry never grants permission to reconstruct the draft on its own.
export async function inspectMessage(storage: Storage, access: CompanyAccess, id: string, selection: Selection, now: Date, prior?: Message) {
  const repo = storage.repository;
  const { scope, company } = access;
  const livemode = scope.mode === 'live';
  const raw = await repo.entity(scope, 'INV', id);
  if (!raw) throw notFound();
  const record = asInvoice(scope, raw);
  if (record.id !== id) throw damaged();
  const day = todayInRome(now);
  const number = record.numbering?.number ?? '';
  const base = { object: 'communication_preview', company: scope.company, invoice: id, livemode, day, number, ...selection, automatic_delivery: false };
  const block = (blocked: NonNullable<Preview['blocked']>) => ({
    data: preview.parse({ ...base, blocked, content: null, review_token: null }), record, commit: undefined,
  });
  const doc = documentOf(record);
  const reminder = selection.kind === 'reminder';
  if (!confirmed(record) || !record.artifacts?.canonical || (reminder && doc.type === 'credit_note')) return block('not_issued');
  const profile = await repo.profile(scope);
  if (!profile || profile.company !== scope.company || profile.livemode !== livemode || !record.issuer_fingerprint ||
      record.issuer_fingerprint !== issuerFingerprint(profile.profile) ||
      (livemode && (company.live_status !== 'active' || company.vat_verification.state !== 'verified'))) return block('issuer_changed');
  const name = profile.profile.identity.name;
  const issuer = clean('denomination' in name ? name.denomination : [name.first_name, name.last_name].join(' '));
  if (!issuer || !number || clean(number) !== number) return block('issuer_changed');
  const party = doc.customer_details;
  if (!('email' in party) || !address.safeParse(party.email).success) return block('missing_address');
  if ('courtesy_copy' in party && party.courtesy_copy === false || (!reminder && !doc.delivery.courtesy_copy)) return block('opted_out');
  const customer = typeof doc.customer === 'string' ? doc.customer : undefined;
  let customerVersion: number | null = null;
  if (customer) {
    const current = await repo.entity(scope, 'CUS', customer);
    if (!current) return block('customer_changed');
    const saved = entityOf(customerRecordSchema, current);
    if (saved.id !== customer || saved.livemode !== livemode || canonical(saved.party) !== canonical(party)) return block('customer_changed');
    customerVersion = saved.version;
  }
  const recipient = livemode ? party.email! : 'customer+' + digestOf([scope.company, party.email!.toLowerCase()]).slice(0, 24) + '@example.invalid';
  const optOut = keys.communicationBlock(scope, recipient);
  const daily = keys.communicationDay(scope, id, selection.kind, day);
  const quota = keys.communicationQuota(scope, day);
  const [suppressed, existing, counter] = await Promise.all([repo.read(scope, optOut), repo.read(scope, daily), repo.read(scope, quota)]);
  if (suppressed) return block('suppressed');
  if (prior ? prior.day !== day || existing?.message !== prior.id : existing) return block('already_prepared');
  const count = counter?.count ?? 0;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > quotaLimit) throw damaged();
  if (!prior && count >= quotaLimit) return block('daily_limit');
  if (reminder && record.status !== 'delivered') return block('not_delivered');
  const balance = reminder ? await inspectBalance(storage, scope, id, now) : undefined;
  const item = balance?.data;
  if (item && item.source_version !== record.version) throw changed();
  if (item && !item.reminder_eligible) {
    return block(item.hold ? 'on_hold' : item.credit_review ? 'credit_review' : item.remaining === '0.00' ? 'settled' : 'not_due');
  }
  const title = doc.type === 'credit_note' ? 'Nota di credito' : doc.type === 'debit_note' ? 'Nota di debito' : 'Fattura';
  const content = copy(selection, title, issuer, number, recipient, livemode, item?.remaining ?? null, item?.due_date ?? null);
  const review_token = digestOf([scope, author(access), base, content, company.version, profile.version,
    record.version, record.artifacts.canonical.sha256, customerVersion, item?.balance_token ?? null]);
  const data = preview.parse({ ...base, content, review_token, blocked: null });
  const commit = (unit: UnitOfWork) => {
    unit.check(keys.company(scope), when.eq('version', company.version), 'company');
    unit.check(keys.profile(scope), when.eq('version', profile.version), 'profile');
    unit.check(optOut, when.itemAbsent, 'suppression');
    if (customer && customerVersion) unit.check(keys.entity(scope, 'CUS', customer), when.eq('version', customerVersion), 'buyer');
    if (balance) {
      balance.fence(unit);
      unit.check(balance.stateKey, balance.condition, 'cash');
    } else unit.check(keys.entity(scope, 'INV', id), when.eq('version', record.version), 'invoice');
    return { daily, quota, count };
  };
  return { data, record, commit };
}
