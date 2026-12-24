// Node 22+, offline. No credentials or dependencies. Keep a separate, trusted copy of the export digest.
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const check = (condition, name) => { if (!condition) throw Error('Check failed — ' + name); };
export function canonical(x) {
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
  if (!x || typeof x !== 'object') return JSON.stringify(x);
  return '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + canonical(x[k])).join(',') + '}';
}
const money = x => {
  check(typeof x === 'string' && /^-?(?:0|[1-9]\d*)\.\d{2}$/.test(x), 'decimal string');
  return BigInt(x.replace('.', ''));
};
function decimal(n) {
  const x = n < 0n ? -n : n;
  return (n < 0n ? '-' : '') + String(x / 100n) + '.' + String(x % 100n).padStart(2, '0');
}
function index(rows, field) {
  const data = new Map(rows.map(row => [row[field], row]));
  check(data.size === rows.length, 'duplicate ' + field);
  return data;
}
const aggregate = source => Object.fromEntries(Object.entries(source).map(([field, value]) => [field, typeof value === 'bigint' ? decimal(value) : value]));
const book = () => ({ opening_net: 0n, charges: 0n, credit_applied: 0n, posted: 0n, reversed: 0n, closing_net: 0n,
  remaining: 0n, excess: 0n, overdue: 0n, undated: 0n, on_hold: 0n, days_1_30: 0n, days_31_60: 0n, days_61_90: 0n, days_91_plus: 0n });
const sheet = () => ({ count: 0, taxable: 0n, tax: 0n, document_total: 0n, payable: 0n });
const rome = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' });

const costs = new Set(['goods', 'services', 'travel', 'accommodation', 'transport', 'commissions',
  'software', 'professional_services', 'equipment', 'rent', 'utilities', 'office', 'other']);

function costReview(report, docs, start) {
  const latest = new Map();
  const byCategory = new Map();
  const reopened = new Map();
  for (const row of report.classifications ?? []) {
    const { record_sha256, ...entry } = row;
    const source = docs.get(row.purchase);
    check(row.object === 'purchase_classification' && row.company === report.company && row.livemode === report.livemode &&
      source?.kind === 'purchase' && row.received_invoice === source.received_invoice && row.body_index === source.body_index &&
      row.review === source.review && row.source_sha256 === source.sha256, 'category source');
    check(createHash('sha256').update(canonical(entry)).digest('hex') === record_sha256, 'category digest');
    const before = latest.get(row.purchase);
    check(row.version === (before?.version ?? 0) + 1 && row.previous_sha256 === (before?.record_sha256 ?? null), 'category sequence');
    if (row.action === 'assign') {
      check(costs.has(row.category) && row.category !== before?.category &&
        (!before ? row.reason === 'initial' : before.category === null ? row.reason === 'reviewed' :
          ['correction', 'reallocation'].includes(row.reason)), 'category assignment');
    } else {
      check(row.action === 'reopen' && row.category === null && !!before?.category &&
        ['needs_review', 'missing_evidence'].includes(row.reason), 'category reopening');
    }
    latest.set(row.purchase, row);
  }
  for (const doc of docs.values()) {
    if (doc.kind !== 'purchase') continue;
    const current = latest.get(doc.id);
    if (current?.action === 'reopen') reopened.set(doc.id, current);
    if (doc.date < start) continue;
    const name = current ? current.category ?? 'review' : 'unclassified';
    const group = byCategory.get(name) ?? sheet();
    group.count++;
    for (const key of ['taxable', 'tax', 'document_total', 'payable']) group[key] += money(doc[key]);
    byCategory.set(name, group);
  }
  for (const item of report.exceptions.filter(row => row.code === 'supplier_classification')) {
    const row = reopened.get(item.id);
    check(row && item.version === row.version && item.status === row.reason && item.body_index === row.body_index, 'category exception');
    reopened.delete(item.id);
  }
  check(reopened.size === 0, 'unreported category review');
  return Object.fromEntries([...byCategory].map(([key, group]) => [key, aggregate(group)]));
}

export function verify(header, expected) {
  const r = header.report;
  check(header.object === 'period_export' && r.object === 'period_report.v1' &&
    r.currency === 'EUR' && r.basis === 'document_and_cash_dates_at_export', 'format');
  const bytes = Buffer.from(canonical(r));
  const digest = createHash('sha256').update(bytes).digest('hex');
  check(header.bytes === bytes.length && header.sha256 === digest, 'file digest');
  if (expected !== undefined) check(expected === digest, 'independently retained digest');
  for (const field of ['company', 'livemode', 'currency', 'period', 'through']) check(header[field] === r[field], field);
  const scope = row => row.company === r.company && row.livemode === r.livemode;
  const start = r.period + '-01';
  check(r.through.slice(0, 7) === r.period && r.through >= start, 'interval');
  const docs = index(r.documents, 'id');
  const movements = index(r.payments, 'id');
  const files = index(r.received, 'id');
  const balances = index(r.balances, 'id');
  const groups = { invoice: sheet(), credit_note: sheet(), debit_note: sheet(), purchase: sheet() };
  const sides = { receivable: book(), payable: book() };
  const byId = new Map();
  const reversed = new Set();
  const references = new Set();
  let unallocated = 0n;

  for (const doc of docs.values()) {
    check(doc.date <= r.through && Object.hasOwn(groups, doc.kind), 'document');
    check(doc.side === (doc.kind === 'purchase' ? 'payable' : 'receivable'), 'document side');
    const due = money(doc.payable);
    check(money(doc.taxable) + money(doc.tax) === money(doc.document_total), 'invoice total');
    if (doc.kind === 'purchase') {
      const file = files.get(doc.received_invoice);
      check(file && file.sha256 === doc.sha256 && file.metadata_sha256 === doc.metadata_sha256 &&
        file.sdi_id === doc.sdi_id && file.reviews.some(row => row.purchase === doc.id && row.id === doc.review &&
          row.body_index === doc.body_index && row.state === 'approved' && row.sha256 === doc.sha256), 'supplier approval');
    } else {
      check(money(doc.document_total) - money(doc.withholding) === due, 'withholding');
      for (const field of ['taxable', 'tax']) {
        check(doc.vat_summary.reduce((n, row) => n + money(row[field]), 0n) === money(doc[field]), 'VAT summaries');
      }
    }
    const credit = doc.kind === 'credit_note';
    if (doc.origin_import !== undefined) {
      const o = doc.origin_import;
      check(credit && doc.document_type === 'TD04' && !doc.origin_invoice && !doc.applied_to_balance &&
        /^imp_[0-9A-HJKMNP-TV-Z]{26}$/.test(o.id) && [o.sha256, o.review_sha256].every(s => /^[0-9a-f]{64}$/.test(s)),
        'historical credit must stay separate from current receivables');
    }
    if (!credit) {
      check(doc.applied_to_balance, 'unallocated charge');
      byId.set(doc.id, { due, paid: 0n, credited: 0n, hold: null, version: 0, holdVersion: 0 });
    }
    if (doc.date >= start) {
      const target = groups[doc.kind];
      target.count++;
      for (const name of ['taxable', 'tax', 'document_total', 'payable']) target[name] += money(doc[name]);
    }
    const book = sides[doc.side];
    if (!doc.applied_to_balance) {
      if (doc.date >= start) unallocated += due;
      continue;
    }
    if (doc.date < start) book.opening_net += credit ? -due : due;
    else if (credit) book.credit_applied += due;
    else book.charges += due;
  }

  for (const doc of docs.values()) if (doc.kind === 'credit_note' && doc.applied_to_balance) {
    const source = byId.get(doc.origin_invoice);
    check(source && docs.get(doc.origin_invoice)?.kind === 'invoice', 'credit origin');
    source.credited += money(doc.payable);
  }
  const versions = new Set();
  function track(row) {
    const key = row.document + '-' + row.version;
    check(scope(row) && byId.has(row.document) && !versions.has(key), 'ledger event');
    versions.add(key);
    const item = byId.get(row.document);
    item.version = Math.max(item.version, row.version);
    return item;
  }
  for (const row of movements.values()) {
    const item = track(row);
    const doc = docs.get(row.document);
    check(row.side === doc.side && row.date >= doc.date && row.date <= r.through && !references.has(row.reference), 'cash scope, date or reference');
    references.add(row.reference);
    const value = money(row.amount);
    check(value > 0n && ['record', 'reverse'].includes(row.action), 'payment');
    const back = row.action === 'reverse';
    if (back) {
      const payment = movements.get(row.reverses);
      check(payment && payment.action === 'record' && payment.document === row.document && payment.version < row.version &&
        payment.amount === row.amount && payment.method === row.method && payment.date <= row.date && !reversed.has(payment.id), 'reversal');
      reversed.add(payment.id);
    }
    const signed = back ? -value : value;
    item.paid += signed;
    const book = sides[row.side];
    if (row.date < start) book.opening_net -= signed;
    else if (back) book.reversed += value;
    else book.posted += value;
  }
  for (const row of r.holds) {
    const item = track(row);
    check(rome.format(new Date(row.created)) <= r.through, 'hold date');
    if (item.holdVersion < row.version) {
      item.hold = row.reason;
      item.holdVersion = row.version;
    }
  }

  check(byId.size === balances.size, 'balance count');
  for (const [id, item] of byId) {
    const doc = docs.get(id);
    const row = balances.get(id);
    const book = sides[doc.side];
    const net = item.due - item.credited - item.paid;
    const remaining = net > 0n ? net : 0n;
    const excess = net < 0n ? -net : 0n;
    const overdue = remaining && doc.due_date && doc.due_date < r.through ? (Date.parse(r.through) - Date.parse(doc.due_date)) / 86400000 : 0;
    const status = excess ? 'excess' : !remaining ? 'settled' : item.paid || item.credited ? 'partial' : 'unpaid';
    check(row && row.side === doc.side && row.version === item.version && row.hold === item.hold && row.status === status &&
      money(row.paid) === item.paid && money(row.credited) === item.credited && money(row.excess) === excess &&
      money(row.remaining) === remaining && row.overdue_days === overdue, 'document balance');
    book.closing_net += net;
    book.remaining += remaining;
    book.excess += excess;
    if (item.hold) book.on_hold += remaining;
    if (!doc.due_date) book.undated += remaining;
    if (overdue) {
      book.overdue += remaining;
      book[overdue <= 30 ? 'days_1_30' : overdue <= 60 ? 'days_31_60' : overdue <= 90 ? 'days_61_90' : 'days_91_plus'] += remaining;
    }
  }
  for (const b of Object.values(sides)) {
    check(b.opening_net + b.charges - b.credit_applied - b.posted + b.reversed === b.closing_net, 'opening to closing');
  }
  const totals = { exceptions: r.exceptions.length, unallocated_credit: decimal(unallocated) };
  for (const [key, values] of Object.entries({ ...groups, ...sides })) totals[key] = aggregate(values);
  check(canonical(totals) === canonical(r.totals) && canonical(totals) === canonical(header.totals), 'report totals');
  const purchase_costs = costReview(r, docs, start);
  return { id: header.id, sha256: digest, period: r.period, through: r.through, livemode: r.livemode, totals, purchase_costs };
}

async function load(path) {
  const file = await stat(path);
  check(file.isFile() && file.size <= 16 * 1024 * 1024, 'local JSON file');
  return JSON.parse(await readFile(path, 'utf8'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [file, digest, previous, ...extra] = process.argv.slice(2);
    check(file && !extra.length, 'usage: node period-close.mjs report.json [expected-sha256 [previous.json]]');
    const current = await load(file);
    const result = verify(current, digest);
    if (previous) {
      const prior = await load(previous);
      const old = verify(prior);
      for (const key of ['company', 'period', 'livemode']) check(prior[key] === current[key], 'comparison scope');
      result.change = { from: prior.id };
      const categories = new Set([...Object.keys(result.purchase_costs), ...Object.keys(old.purchase_costs)]);
      result.change.purchase_gross = Object.fromEntries([...categories].map(name => [name,
        decimal(money(result.purchase_costs[name]?.document_total ?? '0.00') - money(old.purchase_costs[name]?.document_total ?? '0.00'))]));
      for (const side of ['receivable', 'payable']) {
        result.change[side] = decimal(money(result.totals[side].closing_net) - money(old.totals[side].closing_net));
      }
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (issue) {
    // Parsing errors may include a fragment of the private file. Only print our own fixed check names.
    console.error(issue?.message?.startsWith('Check failed — ') ? issue.message : 'Unable to verify report');
    process.exitCode = 1;
  }
}
