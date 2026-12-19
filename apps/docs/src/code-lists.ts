/**
 * Code-list reference pages, generated at build time from `packages/domain` (plan §6), the single
 * source of codes in OpenFatture. Nothing here is maintained by hand per code.
 */
import { codeLists, type CodeEntry, type CodeList, type Confidence, type Locale } from '@openfatture/domain/codes';

export const LOCALES: readonly Locale[] = ['it', 'en'];

export interface CodeListPage { readonly slug: string; readonly list: CodeList }

/** One page per list, ordered as in `codeLists`; slugs use hyphens (`tipo_documento` → `tipo-documento`). */
export const codeListPages: readonly CodeListPage[] = Object.values(codeLists).map(list => ({ slug: list.id.replaceAll('_', '-'), list }));

export const codeListHref = (locale: Locale, slug: string) => `/docs/${locale}/reference/codes/${slug}/`;

/** A civil date (`YYYY-MM-DD`) in words: "11 gennaio 2027", "1° gennaio 2021", "11 January 2027". */
export function longDate(locale: Locale, date: string): string {
  const formatted = new Intl.DateTimeFormat(locale === 'it' ? 'it-IT' : 'en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
  return locale === 'it' ? formatted.replace(/^1 /, '1° ') : formatted;
}

/** "dal 1° gennaio 2021", "dall'11 gennaio 2027" (the article elides before 8 and 11, read "otto" and "undici"). */
const italianFrom = (date: string) => {
  const words = longDate('it', date);
  return /^(8|11) /.test(words) ? `dall’${words}` : `dal ${words}`;
};

const text = {
  it: {
    element: 'Elemento FatturaPA', sources: 'Fonti', codes: 'codici', code: 'Codice', label: 'Descrizione', status: 'Stato', notes: 'Note',
    revision: (version: string, from: string) => `XSD ${version} ${italianFrom(from)}`,
    earlier: 'Testo precedente',
    xsd: 'Testo ufficiale XSD', table: (list: CodeList) => `Tabella dei codici: ${list.title.it}`,
    active: 'In uso', retired: 'Non più emettibile',
    retiredSince: (date: string) => `Non più emettibile ${italianFrom(date)}`,
    acceptedFrom: (date: string) => `Accettato dallo SdI ${italianFrom(date)}`,
    xsdVersion: (version: string) => `Richiede la XSD ${version}`,
    restricted: { third_sector_entity: 'Solo enti del Terzo settore, su scelta esplicita' },
    confidence: { V: 'Descrizioni verificate sulla fonte ufficiale.', S: 'Descrizioni da una fonte secondaria: verificale prima di affidarti a esse.', U: 'Descrizioni incerte: verificale sulla fonte ufficiale in vigore prima di usarle.' },
    confidenceTitle: 'Attendibilità delle descrizioni', generated: 'Pagina generata da packages/domain: i codici vengono dalla fonte ufficiale indicata; le descrizioni sono sintesi di OpenFatture.',
    description: (list: CodeList) => `Codici ammessi per ${list.fatturapa_element}, con descrizione, stato e fonte.`,
  },
  en: {
    element: 'FatturaPA element', sources: 'Sources', codes: 'codes', code: 'Code', label: 'Description', status: 'Status', notes: 'Notes',
    revision: (version: string, from: string) => `XSD ${version} from ${longDate('en', from)}`,
    earlier: 'Previous text',
    xsd: 'Official XSD text (Italian)', table: (list: CodeList) => `Code table: ${list.title.en}`,
    active: 'In use', retired: 'No longer issuable',
    retiredSince: (date: string) => `No longer issuable since ${longDate('en', date)}`,
    acceptedFrom: (date: string) => `Accepted by SdI from ${longDate('en', date)}`,
    xsdVersion: (version: string) => `Requires XSD ${version}`,
    restricted: { third_sector_entity: 'Third-sector entities only, by explicit choice' },
    confidence: { V: 'Descriptions checked against the official source.', S: 'Descriptions from a secondary source: check them before relying on them.', U: 'Uncertain descriptions: check them against the official source in force before using them.' },
    confidenceTitle: 'How reliable the descriptions are', generated: 'Generated from packages/domain: the codes come from the official source listed; the descriptions are OpenFatture summaries.',
    description: (list: CodeList) => `Codes allowed in ${list.fatturapa_element}, with their description, status and source.`,
  },
} as const;

export const t = (locale: Locale) => text[locale];
export const confidenceNote = (locale: Locale, confidence: Confidence) => text[locale].confidence[confidence];

/**
 * The status cell, from the same fields `isCodeIssuable` checks (packages/domain/src/codes/code-list.ts): a code is
 * "In uso" / "In use" only when nothing gates it. The labels state the conditions and never depend on the build date.
 */
export function entryStatus(locale: Locale, entry: CodeEntry): string[] {
  const words = text[locale];
  if (entry.status === 'retired') return [entry.retired ? words.retiredSince(entry.retired.since) : words.retired];
  const conditions = [
    entry.available_from && words.acceptedFrom(entry.available_from),
    entry.restricted_to && words.restricted[entry.restricted_to],
    entry.xsd_version_added && words.xsdVersion(entry.xsd_version_added),
  ].filter((condition): condition is string => Boolean(condition));
  return conditions.length ? conditions : [words.active];
}

/** The notes cell: why a code was retired, and the list's own note. The status cell already gives the conditions. */
export function entryNotes(locale: Locale, entry: CodeEntry): string[] {
  return [entry.retired?.reason[locale], entry.note?.[locale]].filter((note): note is string => Boolean(note));
}
