import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPresetProfile } from '@openfatture/domain';
import { tenantScope, type Company, type FiscalProfileRecord } from '../../apps/api/src/repo/index.js';
import { argumentsFor, bindingReview } from '../sdi-production.js';
import { blankChecklist, checkTarget, parseChecklist, personalReference, readChecklist, readReference, writeChecklist } from '../sdi-production/personal.js';

const account = 'acct_' + 'A'.repeat(26);
const company = 'cmp_' + 'B'.repeat(26);
const reference = personalReference.parse({ object: 'personal_review_reference.v1', account, company, profileVersion: 4 });
const blank = blankChecklist(reference, 3);
const reviewed = { ...blank, operatorId: 'operator-1', reviewedAt: '2026-12-20T14:00:00+01:00',
  ownershipRecord: 'certificato_attribuzione', idType: 'passaporto', idLastFour: 'A001',
  holderSeenOnVideo: true, holderAndFiscalIdentityMatch: true, workspaceOwnerConfirmed: true, permissionsReviewed: true,
  mandate: { reference: 'record-1', version: 'v1', acceptedAt: '2026-12-20T12:52:00Z', directSend: true, directReceipt: true } };
const now = Date.parse('2026-12-20T13:05:00Z');

test('inspection commands accept no authorization, binding, identity or invoice input', () => {
  const prepare = ['prepare-personal', '--reference', '/secure/ref', '--out', '/secure/blank'];
  const check = ['check-personal', '--checklist', '/secure/record'];
  assert.equal(argumentsFor(prepare).command, 'prepare-personal');
  assert.equal(argumentsFor(check).command, 'check-personal');
  for (const extra of ['--review', '--company', '--account', '--vat', '--invoice', '--action']) {
    for (const cmd of [prepare, check]) assert.throws(() => argumentsFor([...cmd, extra, 'wrong']));
  }
  for (const record of [reference, blank, reviewed]) assert.ok(!bindingReview.safeParse(record).success);
  assert.ok(!personalReference.safeParse({ ...reference, approved: true }).success);
});

test('only the unchanged, eligible personal profile in the intended live company qualifies for review', () => {
  const scope = tenantScope({ account, company, mode: 'live' });
  const time = new Date(now).toISOString();
  const c: Company = { object: 'company', id: company, account, display_name: 'Example', live_status: 'inactive',
    vat_verification: { state: 'unverified' }, sandbox_only: false, version: 3, created: time, updated: time };
  const sample = createPresetProfile('forfettario_professional');
  const fiscal: FiscalProfileRecord = { object: 'fiscal_profile', company, livemode: true, version: 4, updated: time,
    profile: { ...sample, identity: { ...sample.identity, vat_number: '12345678903', tax_code: 'RSSMRA85T10A562S' } } };
  assert.doesNotThrow(() => checkTarget(reference, scope, c, fiscal, 3));
  assert.throws(() => checkTarget(reference, scope, c, fiscal, 2));
  assert.throws(() => checkTarget(reference, tenantScope({ account, company, mode: 'test' }), c, fiscal));
  for (const patch of [{ account: 'different' }, { company: 'different' }, { profileVersion: 5 }]) {
    assert.throws(() => checkTarget({ ...reference, ...patch }, scope, c, fiscal));
  }
  for (const patch of [{ live_status: 'active' }, { live_status: 'suspended' }, { sandbox_only: true },
    { live_adapter: 'manual' }, { vat_verification: { state: 'verified' } }] as const) {
    assert.throws(() => checkTarget(reference, scope, { ...c, ...patch }, fiscal));
  }
  for (const patch of [{ livemode: false }, { profile: sample }, { profile: { ...fiscal.profile, tax_regime: 'RF01' as const } }]) {
    assert.throws(() => checkTarget(reference, scope, c, { ...fiscal, ...patch }));
  }
});

test('positive attestations, strict fields, bounded ID suffix, time ordering and the digest of the original bytes', () => {
  const raw = JSON.stringify(reviewed, null, 2) + '\n';
  assert.equal(parseChecklist(raw, now).evidenceSha256, createHash('sha256').update(raw).digest('hex'));
  for (const patch of [blank, { document: 'copy' }, { taxCode: 'wrong' }, { idLastFour: 'ABCD1234567' },
    { holderSeenOnVideo: false }, { workspaceOwnerConfirmed: false }, { holderAndFiscalIdentityMatch: false },
    { permissionsReviewed: false }, { operatorId: '' }, { reviewedAt: '2026-12-20T13:06:00Z' },
    ...[{ directSend: false }, { directReceipt: false }, { reference: '' }, { version: '' }, { acceptedAt: '2026-12-20T13:01:00Z' }]
      .map(value => ({ mandate: { ...reviewed.mandate, ...value } }))]) {
    assert.throws(() => parseChecklist(JSON.stringify({ ...reviewed, ...patch }), now));
  }
});

test('private operator files are exclusive, outside Git, owner-only and contain no fiscal identity', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openfatture-personal-'));
  const file = join(dir, 'checklist.json');
  const input = join(dir, 'ref.json');
  try {
    writeFileSync(input, JSON.stringify(reference), { mode: 0o600 });
    writeChecklist(file, readReference(input), 3);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), blank);
    assert.throws(() => readChecklist(file));
    assert.throws(() => writeChecklist(file, reference, 3));
    assert.throws(() => writeChecklist('local.json', reference, 3));
    symlinkSync(file, file + '.link');
    symlinkSync(input, input + '.link');
    assert.throws(() => writeChecklist(file + '.link', reference, 3));
    assert.throws(() => readReference(input + '.link'));
    chmodSync(dir, 0o755);
    assert.throws(() => readReference(input));
    chmodSync(dir, 0o700);
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main');
    assert.throws(() => readReference(input));
    assert.throws(() => writeChecklist(file + '.new', reference, 3));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
