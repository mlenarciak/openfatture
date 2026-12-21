/** Private operator preparation. Neither the browser's reference nor a completed checklist is a binding. */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { ACCOUNT_ID, COMPANY_ID, eligibleIdentity, type Company, type FiscalProfileRecord, type TenantScope } from '../../apps/api/src/repo/index.js';
import { ensure, privateText } from './identity.js';

// This is an unsigned locator, never evidence of authority or a source for fiscal identity.
export const personalReference = z.strictObject({
  object: z.literal('personal_review_reference.v1'),
  account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID), profileVersion: z.int().positive(),
});
type Reference = z.infer<typeof personalReference>;
const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const checkedAt = z.iso.datetime({ offset: true });

export const personalChecklist = z.strictObject({
  object: z.literal('personal_operator_review.v1'),
  reference: personalReference, companyVersion: z.int().positive(),
  operatorId: identifier, reviewedAt: checkedAt,
  ownershipRecord: z.enum(['certificato_attribuzione', 'visura']),
  idType: z.enum(['carta_identita', 'passaporto', 'patente']),
  idLastFour: z.string().regex(/^[A-Z0-9]{4}$/),
  holderSeenOnVideo: z.literal(true), holderAndFiscalIdentityMatch: z.literal(true),
  workspaceOwnerConfirmed: z.literal(true), permissionsReviewed: z.literal(true),
  mandate: z.strictObject({
    reference: identifier, version: identifier, acceptedAt: checkedAt,
    directSend: z.literal(true), directReceipt: z.literal(true),
  }),
});

export function blankChecklist(reference: Reference, companyVersion: number) {
  return {
    object: 'personal_operator_review.v1', reference, companyVersion,
    operatorId: '', reviewedAt: '', ownershipRecord: '', idType: '', idLastFour: '',
    holderSeenOnVideo: false, holderAndFiscalIdentityMatch: false,
    workspaceOwnerConfirmed: false, permissionsReviewed: false,
    mandate: { reference: '', version: '', acceptedAt: '', directSend: false, directReceipt: false },
  };
}

export function checkTarget(reference: Reference, scope: TenantScope, company: Company, fiscal: FiscalProfileRecord, reviewedCompanyVersion?: number) {
  ensure(reference.company === scope.company && reference.account === scope.account &&
    eligibleIdentity(scope, company, fiscal) && fiscal.profile.segment === 'forfettario' &&
    fiscal.profile.tax_regime === 'RF19' && fiscal.profile.identity.tax_code.length === 16,
    'Expected the named, non-synthetic personal RF19 live profile');
  ensure(reference.profileVersion === fiscal.version, 'Live profile changed. Obtain a fresh reference from the holder');
  ensure(reviewedCompanyVersion === undefined || reviewedCompanyVersion === company.version, 'Company changed. Repeat the review');
  ensure(company.live_status === 'inactive' && !company.live_adapter && company.vat_verification.state === 'unverified',
    'Only an unverified, inactive company can start this review');
}

// Keep private inputs and outputs out of checkouts (including linked worktrees). Never follow links or replace a file.
export function privatePath(file: string) {
  const dir = dirname(file);
  ensure(isAbsolute(file) && resolve(file) === file && realpathSync(dir) === dir, 'Use an absolute, physical path');
  const stat = lstatSync(dir);
  ensure(stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0,
    'Use a private directory owned by the operator (mode 0700)');
  for (let parent = dir; ; parent = dirname(parent)) {
    const marker = join(parent, '.git');
    // Linked worktrees use a file. An empty .git mount (e.g. a protected sandbox root) is not a repository.
    const git = lstatSync(marker, { throwIfNoEntry: false });
    ensure(!git || (git.isDirectory() && !existsSync(join(marker, 'HEAD')) && !existsSync(join(marker, 'config'))),
      'Keep private files outside version control');
    if (parent === dirname(parent)) break;
  }
  return file;
}

export function writeChecklist(file: string, reference: Reference, companyVersion: number) {
  writeFileSync(privatePath(file), JSON.stringify(blankChecklist(reference, companyVersion), null, 2) + '\n',
    { flag: 'wx', mode: 0o600 });
}

export function readReference(file: string) {
  const result = personalReference.safeParse(JSON.parse(privateText(privatePath(file))));
  ensure(result.success, 'Invalid personal reference. Use the unmodified download from the selected activity');
  return result.data;
}

export function parseChecklist(contents: string, now = Date.now()) {
  const result = personalChecklist.safeParse(JSON.parse(contents));
  ensure(result.success, 'Incomplete or invalid operator checklist. Do not include document copies, tax identifiers or additional fields');
  const { reviewedAt, mandate } = result.data;
  ensure(Date.parse(mandate.acceptedAt) <= Date.parse(reviewedAt) && Date.parse(reviewedAt) <= now,
    'Check mandate acceptance and review timestamps');
  return { ...result.data, evidenceSha256: createHash('sha256').update(contents, 'utf8').digest('hex') };
}

export function readChecklist(file: string) {
  return parseChecklist(privateText(privatePath(file)));
}
