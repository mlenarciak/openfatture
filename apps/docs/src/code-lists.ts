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

const text = {
  it: {
    element: 'Elemento FatturaPA', sources: 'Fonti', codes: 'codici', code: 'Codice', label: 'Descrizione', status: 'Stato', notes: 'Note',
    xsd: 'Testo ufficiale XSD', active: 'In uso', retired: 'Non più emettibile', since: 'dal', availableFrom: 'Accettato dallo SdI dal', addedIn: 'Introdotto nella XSD', restricted: 'Solo su scelta esplicita: ente del Terzo settore',
    confidence: { V: 'Descrizioni verificate sulla fonte ufficiale.', S: 'Descrizioni da una fonte secondaria: verificale prima di affidarti a esse.', U: 'Descrizioni incerte: verificale sulla fonte ufficiale in vigore prima di usarle.' },
    confidenceTitle: 'Attendibilità delle descrizioni', generated: 'Pagina generata da packages/domain: i codici vengono dalla fonte ufficiale indicata; le descrizioni sono sintesi di OpenFatture.',
    description: (list: CodeList) => `Codici ammessi per ${list.fatturapa_element}, con descrizione, stato e fonte.`,
  },
  en: {
    element: 'FatturaPA element', sources: 'Sources', codes: 'codes', code: 'Code', label: 'Description', status: 'Status', notes: 'Notes',
    xsd: 'Official XSD text (Italian)', active: 'In use', retired: 'No longer issuable', since: 'since', availableFrom: 'Accepted by SdI from', addedIn: 'Added in XSD', restricted: 'Only by explicit choice: third-sector entity',
    confidence: { V: 'Descriptions checked against the official source.', S: 'Descriptions from a secondary source: check them before relying on them.', U: 'Uncertain descriptions: check them against the official source in force before using them.' },
    confidenceTitle: 'How reliable the descriptions are', generated: 'Generated from packages/domain: the codes come from the official source listed; the descriptions are OpenFatture summaries.',
    description: (list: CodeList) => `Codes allowed in ${list.fatturapa_element}, with their description, status and source.`,
  },
} as const;

export const t = (locale: Locale) => text[locale];
export const confidenceNote = (locale: Locale, confidence: Confidence) => text[locale].confidence[confidence];

/** The notes cell: availability, XSD version, restriction, retirement reason and the list's own note. */
export function entryNotes(locale: Locale, entry: CodeEntry): string[] {
  const words = text[locale];
  return [
    entry.retired && `${words.retired} ${words.since} ${entry.retired.since}: ${entry.retired.reason[locale]}`,
    entry.available_from && `${words.availableFrom} ${entry.available_from}`,
    entry.xsd_version_added && `${words.addedIn} ${entry.xsd_version_added}`,
    entry.restricted_to && words.restricted,
    entry.note?.[locale],
  ].filter((note): note is string => Boolean(note));
}
