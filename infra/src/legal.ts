import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPartitaIva, todayInRome } from '../../packages/domain/src/index.js';

/**
 * The legal pages behind the sign-up gate (plan §2.1.1, §5.6, PR-24; ADR-0019). `legal/` holds the privacy notice,
 * the terms of service, the DPA and the cookie notice in Italian and English (`<document>.<locale>.md`), and
 * `legal.json` with their versions, whether a lawyer has reviewed each one, and the controller's identity that fills
 * the `{{controller.*}}` placeholders.
 *
 * Sign-up may open only when every document is reviewed and no placeholder lacks its value: the Identity stack
 * refuses to synthesize `signupGate=open` otherwise (infra/src/identity-stack.ts), so neither `npm run deploy:prod`
 * nor a hand-made synth can open the gate on drafts. The production profile loader runs the same check before any AWS
 * call (infra/src/deploy-profile.ts).
 */
export const LEGAL_DOCUMENTS = ['privacy', 'terms', 'dpa', 'cookie'] as const;
export const LEGAL_LOCALES = ['it', 'en'] as const;
export const CONTROLLER_FIELDS = ['name', 'address', 'vat_number', 'email', 'dpo'] as const;
/** A version is the date the text is published. */
export const LEGAL_VERSION = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;

export const defaultLegalDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../legal');

type Manifest = { controller?: Record<string, unknown>; documents?: Record<string, { version?: unknown; reviewed?: unknown; sha256?: unknown } | undefined> };
/** Not a value: empty, a leftover placeholder, or a stand-in such as "TBD". */
const STAND_IN = /\{|\}|^\s*(?:tbd|todo|null|undefined|n\/?a|da definire|-+|\?+|x+)\s*$/i;
/** The form a value must have, per field: a valid P.IVA (check digit included, with or without IT), an address. */
const FIELD_FORM: Partial<Record<string, (value: string) => boolean>> = {
  vat_number: value => isPartitaIva(value.replace(/^IT/, '')), email: value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
};
const text = (value: unknown, field: string) => typeof value === 'string' && value.trim() !== '' && !STAND_IN.test(value) && (FIELD_FORM[field]?.(value.trim()) ?? true);
/** A controller value: one string for both languages, or `{ it, en }`. */
const filled = (value: unknown, field: string) => text(value, field)
  || (!!value && typeof value === 'object' && LEGAL_LOCALES.every(locale => text((value as Record<string, unknown>)[locale], field)));

const readManifest = (directory: string) => JSON.parse(readFileSync(path.join(directory, 'legal.json'), 'utf8')) as Manifest;

/**
 * What a version stands for: the sha256 of the document's Italian and English texts and of the controller values that
 * fill them. `legal.json` records it next to the version, so a text (or the controller) cannot change behind the
 * acceptances already given for that version: the test fails until the change gets a new version and its digest.
 */
export function legalDigest(directory: string, document: string, controller: unknown = readManifest(directory).controller ?? null): string {
  const hash = createHash('sha256');
  for (const locale of LEGAL_LOCALES) {
    const file = path.join(directory, `${document}.${locale}.md`);
    hash.update(existsSync(file) ? readFileSync(file) : '').update('\0');
  }
  return hash.update(JSON.stringify(controller)).digest('hex');
}

/**
 * What a change may not do to the versions of the `base` branch (CI: `npm run legal:versions`), since users who
 * accepted a version accepted its text:
 * - change a document's texts or controller and keep its version (a reused version);
 * - move a version back (a back-dated one could be a version already accepted for another text);
 * - change the DPA without a later terms version: it is an annex of the terms, and accepting the terms covers it.
 */
export function changedPublishedVersions(base: string, head = defaultLegalDirectory): string[] {
  const before = readManifest(base), after = readManifest(head);
  const version = (manifest: Manifest, document: string) => {
    const value = manifest.documents?.[document]?.version;
    return typeof value === 'string' ? value : undefined;
  };
  const changed = (document: string) => legalDigest(base, document, before.controller ?? null) !== legalDigest(head, document, after.controller ?? null);
  const problems = LEGAL_DOCUMENTS.flatMap(document => {
    const old = version(before, document), next = version(after, document);
    if (!old || !next) return [];
    if (next < old) return [`legal/${document}: version ${next} is older than the published ${old}; a version never moves back (legal/README.md)`];
    return next === old && changed(document) ? [`legal/${document}: version ${old} is already published with a different text or controller; give the change a later version (legal/README.md)`] : [];
  });
  const terms = version(before, 'terms');
  if (terms && changed('dpa') && version(after, 'terms') === terms) problems.push(`legal/dpa: the DPA changes but the terms keep version ${terms}; give the terms a later version, so that accepting them covers the new DPA`);
  return problems;
}

/** Versions dated after `today` (Europe/Rome): a deploy would publish a text under a date that has not come yet. */
export function futureLegalVersions(today: string = todayInRome(), directory = defaultLegalDirectory): string[] {
  const manifest = readManifest(directory);
  return LEGAL_DOCUMENTS.flatMap(document => {
    const version = manifest.documents?.[document]?.version;
    return typeof version === 'string' && version > today ? [`legal/${document}: version ${version} is after today (${today}); deploy it on that date, or date it today`] : [];
  });
}

/** Documents whose recorded sha256 no longer matches their texts and controller: they need a new version. */
export function legalDigestProblems(directory = defaultLegalDirectory): string[] {
  const manifest = readManifest(directory);
  return LEGAL_DOCUMENTS.flatMap(document => {
    const digest = legalDigest(directory, document, manifest.controller ?? null);
    return manifest.documents?.[document]?.sha256 === digest ? [] : [`legal.json: documents.${document} changed (its text or the controller): publish it as a new version (today's date) and set its sha256 to ${digest}`];
  });
}

/**
 * What still stands between the texts in `directory` and an open sign-up: unreviewed documents, placeholders without
 * a value, unknown placeholders, missing files and malformed versions. Empty when sign-up may open. The DPA is an
 * annex of the terms, so a DPA newer than the terms is a problem too: accepting the terms must cover it.
 */
export function legalProblems(directory = defaultLegalDirectory): string[] {
  const manifest = readManifest(directory);
  const problems = new Set<string>(legalDigestProblems(directory));
  const empty = new Map<string, string[]>();
  for (const document of LEGAL_DOCUMENTS) {
    const entry = manifest.documents?.[document];
    if (typeof entry?.version !== 'string' || !LEGAL_VERSION.test(entry.version)) problems.add(`legal.json: documents.${document}.version must be a YYYY-MM-DD date`);
    if (entry?.reviewed !== true) problems.add(`legal.json: documents.${document}.reviewed is not true (a lawyer has not reviewed ${document} yet)`);
    for (const locale of LEGAL_LOCALES) {
      const file = path.join(directory, `${document}.${locale}.md`);
      if (!existsSync(file)) { problems.add(`${document}.${locale}.md is missing`); continue; }
      for (const [, name = ''] of readFileSync(file, 'utf8').matchAll(PLACEHOLDER)) {
        const field = /^controller\.([a-z_]+)$/.exec(name)?.[1];
        if (!field || !(CONTROLLER_FIELDS as readonly string[]).includes(field)) problems.add(`${document}.${locale}.md: unknown placeholder {{${name}}}`);
        else if (!filled(manifest.controller?.[field], field)) empty.set(field, [...new Set([...(empty.get(field) ?? []), `${document}.${locale}.md`])]);
      }
    }
  }
  for (const [field, files] of empty) problems.add(`legal.json: controller.${field} is empty or not a valid value ({{controller.${field}}} in ${files.join(', ')})`);
  const terms = manifest.documents?.terms?.version, dpa = manifest.documents?.dpa?.version;
  if (typeof terms === 'string' && typeof dpa === 'string' && dpa > terms) problems.add('legal.json: the DPA is newer than the terms; publish a new terms version so that accepting the terms covers it');
  return [...problems];
}

/** A missing controller or outdated evidence notice would leave an ID holder without a point of contact.
 * This check is independent of the invitation gate. No document is automatically marked reviewed. */
export function assertReviewNotice(directory = defaultLegalDirectory): void {
  const manifest = readManifest(directory);
  const privacy = manifest.documents?.privacy;
  if (CONTROLLER_FIELDS.some(field => !filled(manifest.controller?.[field], field))
      || !privacy || privacy.reviewed !== true || typeof privacy.version !== 'string'
      || !LEGAL_VERSION.test(privacy.version) || privacy.version > todayInRome()
      || privacy.sha256 !== legalDigest(directory, 'privacy') || privacy.version <= '2026-12-07'
      || !LEGAL_LOCALES.every(locale => readFileSync(path.join(directory, 'privacy.' + locale + '.md'), 'utf8')
        .includes(locale === 'it' ? 'Verifica della titolarità' : 'Ownership verification'))) {
    throw new Error('reviewUploads needs a reviewed, current bilingual verification notice, controller details and privacy contact');
  }
}

/** Throws unless sign-up may open on the texts in `directory`. */
export function assertLegalReady(directory = defaultLegalDirectory): void {
  const problems = legalProblems(directory);
  if (problems.length) throw new Error(`signupGate=open needs reviewed legal pages with a named controller (legal/README.md, ADR-0019):\n- ${problems.join('\n- ')}`);
}

/** A standalone manual review notice expressly excludes face matching. Do not silently reuse it. */
export function assertSelfieNotice(directory = defaultLegalDirectory) {
  assertReviewNotice(directory);
  if (!LEGAL_LOCALES.every(locale => {
    const body = readFileSync(path.join(directory, 'privacy.' + locale + '.md'), 'utf8');
    return body.includes(locale === 'it' ? 'Verifica facoltativa con selfie' : 'Optional selfie verification')
      && body.includes('Stripe Identity') && body.includes('selfie-v1')
      && !/We use no automated identification|Non usiamo riconoscimento facciale/i.test(body);
  })) throw new Error('reviewIdentityVersion needs an explicitly reviewed bilingual selfie notice');
}
