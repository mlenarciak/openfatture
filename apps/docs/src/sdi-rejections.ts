import type { Locale } from '@openfatture/domain/codes';
import { SDI_RULES } from '@openfatture/fatturapa/rules';
import reference from '@openfatture/providers/catalogue/sandbox.json' with { type: 'json' };

/** Join the same simulated notifications returned by /v1/meta/sandbox to the checks the XML validator implements. */
const rules = new Map(SDI_RULES.map(rule => [rule.code, rule]));
export const rejections = reference.sdi_error_codes.map(entry => {
  const rule = rules.get(entry.code);
  if (!/^\d{5}$/.test(entry.code) || entry.checked_locally !== !!rule || entry.sandbox.recipient_code !== 'NS' + entry.code) {
    throw new Error('Inconsistent sandbox rejection ' + entry.code);
  }
  return { ...entry, rule, scenario: { test_scenario: { outcome: 'NS', errors: [entry.code] } } };
}).sort((a, b) => a.code.localeCompare(b.code));
export type Rejection = typeof rejections[number];
export const rejectionHref = (locale: Locale, code: string) => '/docs/' + locale + '/reference/scarti/' + code + '/';

const coverage = {
  it: {
    full: 'Il validatore locale implementa il controllo per i formati indicati.',
    checksum_only: 'Il controllo locale verifica il formato e la cifra di controllo. Non consulta l’Anagrafe tributaria.',
    approximate: 'Il controllo locale confronta i dati nel file. Una verifica esterna può dare un esito diverso.',
    own_registry: 'Il controllo locale può confrontare solo i documenti noti al sistema.',
    none: 'Il validatore locale non esegue questo controllo. Anche un file che supera la validazione può ricevere questo scarto.',
  },
  en: {
    full: 'The local validator implements this check for the listed formats.',
    checksum_only: 'Local checks cover format and checksum. They do not query the tax registry.',
    approximate: 'The local check compares information within the file. An external check may return a different result.',
    own_registry: 'The local check can only compare documents already known to the system.',
    none: 'The local validator does not perform this check. A file that passes local validation can still receive this rejection.',
  },
};
export const coverageText = (locale: Locale, entry: Rejection) => coverage[locale][entry.rule?.coverage ?? 'none'];
export const coverageKey = (entry: Rejection) => !entry.rule ? 'none' : entry.rule.coverage === 'full' ? 'full' : 'partial';
