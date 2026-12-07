/**
 * The sandbox reference data (plan §2.2, PR-22 "Docs"): every magic value, the `test_scenario` shape, the speeds,
 * the receipt conventions and every SdI code the sandbox answers with, in Italian and English.
 * `catalogue/sandbox.json` is generated from it (`npm run catalogue:gen -w @openfatture/providers`) for the docs
 * (PR-60) and `GET /v1/meta/sandbox` (PR-35, which drops `$comment`). `SandboxReference` is its type.
 */
import type { BilingualText } from '@openfatture/domain';
import { SDI_ERROR_CODES } from '@openfatture/fatturapa';
import { MAGIC_IDENTIFIER_FIELDS, MAGIC_IDENTIFIERS, MAGIC_RECIPIENT_CODES, NO_CHANNEL_RECIPIENT_CODE, SLOW_DELAY } from './magic.js';
import { SANDBOX_RECEIPT_NOTE, SANDBOX_SIGNATURE_METHOD } from './receipts.js';
import { MAX_SCENARIO_DELAY_MS, TEST_SCENARIO_ISSUES } from './scenario.js';

const t = (it: string, en: string): BilingualText => ({ it, en });
const RECIPIENT_FIELD = MAGIC_IDENTIFIER_FIELDS.recipient_code;
const RECIPIENT_PATH = '/FatturaElettronica/FatturaElettronicaHeader/DatiTrasmissione/CodiceDestinatario';
const CUSTOMER_PATH = '/FatturaElettronica/FatturaElettronicaHeader/CessionarioCommittente/DatiAnagrafici';

export interface SandboxMagicValue {
  readonly value: string;
  /** The API field it goes in. */
  readonly field: string;
  readonly fatturapa_path: string;
  readonly outcome: 'RC' | 'MC' | 'NS' | 'TF';
  /** The invoice status it ends in. */
  readonly status: 'delivered' | 'not_delivered' | 'rejected' | 'transmission_failed';
  readonly sdi_codes: readonly string[];
  /** Sandbox clock time before the outcome (ISO 8601). */
  readonly delay?: string;
  /** The customer types it fits. */
  readonly applies_to: readonly ('it_business' | 'it_individual' | 'it_entity' | 'foreign')[];
  readonly description: BilingualText;
}

const ALL_ITALIAN = ['it_business', 'it_individual', 'it_entity'] as const;

export const SANDBOX_MAGIC_VALUES: readonly SandboxMagicValue[] = Object.freeze([
  { value: MAGIC_RECIPIENT_CODES.delivered, field: RECIPIENT_FIELD, fatturapa_path: RECIPIENT_PATH, outcome: 'RC', status: 'delivered', sdi_codes: [], applies_to: ALL_ITALIAN, description: t('Consegnata: ricevuta di consegna (RC).', 'Delivered: delivery receipt (RC).') },
  { value: MAGIC_RECIPIENT_CODES.not_delivered, field: RECIPIENT_FIELD, fatturapa_path: RECIPIENT_PATH, outcome: 'MC', status: 'not_delivered', sdi_codes: [], applies_to: ALL_ITALIAN, description: t('Non consegnata (MC): la fattura è emessa ed è nell\'area riservata del cliente.', 'Not delivered (MC): the invoice is issued and is in the customer\'s AdE area.') },
  { value: 'NS00423', field: RECIPIENT_FIELD, fatturapa_path: RECIPIENT_PATH, outcome: 'NS', status: 'rejected', sdi_codes: ['00423'], applies_to: ALL_ITALIAN, description: t('Scartata (NS) con il codice indicato dopo NS e la descrizione dello SdI: vale ogni codice di sdi_error_codes (sandbox.recipient_code).', 'Rejected (NS) with the code after NS and SdI\'s description: any code in sdi_error_codes works (sandbox.recipient_code).') },
  { value: MAGIC_RECIPIENT_CODES.transmission_failed, field: RECIPIENT_FIELD, fatturapa_path: RECIPIENT_PATH, outcome: 'TF', status: 'transmission_failed', sdi_codes: [], applies_to: ALL_ITALIAN, description: t('Trasmissione non riuscita presso il provider: il file non arriva allo SdI. Dà sempre questo esito; per un altro, invia di nuovo con un test_scenario.', 'Transmission failed at the provider: the file never reaches SdI. It always gives this outcome; for another, send again with a test_scenario.') },
  { value: MAGIC_RECIPIENT_CODES.slow, field: RECIPIENT_FIELD, fatturapa_path: RECIPIENT_PATH, outcome: 'RC', status: 'delivered', sdi_codes: [], delay: SLOW_DELAY, applies_to: ALL_ITALIAN, description: t('Consegnata dopo 48 ore di orologio della sandbox.', 'Delivered after 48 hours of sandbox clock.') },
  { value: MAGIC_IDENTIFIERS.recipient_code, field: RECIPIENT_FIELD, fatturapa_path: RECIPIENT_PATH, outcome: 'NS', status: 'rejected', sdi_codes: ['00311'], applies_to: ALL_ITALIAN, description: t('Codice destinatario sconosciuto allo SdI.', 'A recipient code SdI does not know.') },
  { value: MAGIC_IDENTIFIERS.vat_number, field: MAGIC_IDENTIFIER_FIELDS.vat_number, fatturapa_path: `${CUSTOMER_PATH}/IdFiscaleIVA/IdCodice`, outcome: 'NS', status: 'rejected', sdi_codes: ['00305'], applies_to: ['it_business', 'it_entity'], description: t('Partita IVA del cliente formalmente corretta ma assente in Anagrafe tributaria.', 'A customer VAT number that is well formed but not in the tax registry.') },
  { value: MAGIC_IDENTIFIERS.tax_code, field: MAGIC_IDENTIFIER_FIELDS.tax_code, fatturapa_path: `${CUSTOMER_PATH}/CodiceFiscale`, outcome: 'NS', status: 'rejected', sdi_codes: ['00306', '00324'], applies_to: ['it_individual', 'it_business'], description: t('Codice fiscale di persona fisica assente in Anagrafe tributaria: 00306 da solo, 00324 accanto a una partita IVA italiana.', 'A personal codice fiscale not in the tax registry: 00306 alone, 00324 next to an Italian VAT number.') },
] satisfies SandboxMagicValue[]);

const codeOfMagic = new Map(SANDBOX_MAGIC_VALUES.filter(magic => magic.field !== RECIPIENT_FIELD || magic.value === MAGIC_IDENTIFIERS.recipient_code).flatMap(magic => magic.sdi_codes.map(code => [code, magic] as const)));

export function sandboxReference() {
  return {
    $comment: 'Generated by packages/providers/scripts/gen-catalogue.ts from src/sandbox. Do not edit by hand.',
    version: 2,
    live_mode: t(
      'In modalità live questi valori non hanno alcun significato speciale: sono valori qualsiasi, che OpenFatture non rifiuta né modifica.',
      'In live mode these values mean nothing special: they are plain values, which OpenFatture neither refuses nor rewrites.',
    ),
    precedence: [
      t('Un test_scenario TF, o il codice destinatario TF00000: il provider rifiuta subito e il file non arriva allo SdI.', 'A TF test_scenario, or the recipient code TF00000: the provider refuses at once and the file never reaches SdI.'),
      t('Il validatore, come in live: ciò che lo SdI scarterebbe viene scartato con gli stessi codici, qualunque sia lo scenario.', 'The validator, as in live: what SdI would reject is rejected with the same codes, whatever the scenario.'),
      t('Il test_scenario dell\'invio, poi un codice destinatario magico.', 'The send\'s test_scenario, then a magic recipient code.'),
      t(`Altrimenti l'instradamento dello SdI: ${NO_CHANNEL_RECIPIENT_CODE} senza PEC dà MC (la fattura è nell'area riservata del cliente), ogni altro codice dà RC.`, `Otherwise SdI's routing: ${NO_CHANNEL_RECIPIENT_CODE} without a PEC address gives MC (the invoice is in the customer's AdE area); any other code gives RC.`),
    ],
    magic_values: SANDBOX_MAGIC_VALUES,
    recipient_code_template: 'NS{sdi_code}',
    look_alikes: t(
      'Un valore che somiglia a un codice magico ma non lo è (NS99999, RC00001) è un codice destinatario qualsiasi: la sandbox lo consegna (RC).',
      'A value shaped like a magic code that is not one (NS99999, RC00001) is a plain recipient code: the sandbox delivers it (RC).',
    ),
    test_scenario: {
      outcomes: ['RC', 'MC', 'NS', 'TF'],
      errors: t('Solo con NS: da 1 a 200 codici di sdi_error_codes.', 'NS only: 1 to 200 codes from sdi_error_codes.'),
      delay: t('Durata ISO 8601 sull\'orologio della sandbox, al massimo P30D; non ammessa con TF.', 'ISO 8601 duration on the sandbox clock, at most P30D; not allowed with TF.'),
      max_delay_ms: MAX_SCENARIO_DELAY_MS,
      examples: [{ outcome: 'NS', errors: ['00404'], delay: 'PT2H' }, { outcome: 'MC' }],
      issues: Object.entries(TEST_SCENARIO_ISSUES).map(([code, message]) => ({ code, message })),
    },
    speeds: {
      instant: t('Predefinita: l\'esito arriva subito.', 'Default: the outcome arrives at once.'),
      realistic: t('Scarto (NS) da 1 a 30 minuti dopo l\'invio, consegna (RC) e mancata consegna (MC) da 5 minuti a 6 ore; sempre uguale per la stessa fattura.', 'Rejection (NS) 1 to 30 minutes after sending, delivery (RC) and non-delivery (MC) 5 minutes to 6 hours; always the same for the same invoice.'),
    },
    receipts: {
      schema: 'MessaggiFatturaTypes_v1.0',
      file_name: '<invoice file name without extension>_<RC|NS|MC>_001.xml',
      sdi_id: t('12 cifre ricavate da SHA-256 di invoice_id:attempt: sempre uguale per lo stesso tentativo.', '12 digits from SHA-256 of invoice_id:attempt: always the same for the same attempt.'),
      signature_method: SANDBOX_SIGNATURE_METHOD,
      note: SANDBOX_RECEIPT_NOTE,
    },
    sdi_error_codes: SDI_ERROR_CODES.map(entry => {
      const identifier = codeOfMagic.get(entry.code);
      return {
        code: entry.code, description: entry.description, summary: entry.summary, hint: entry.hint, checked_locally: entry.checked_locally, source_url: entry.source_url,
        sandbox: { recipient_code: `NS${entry.code}`, ...(identifier ? { magic_value: { field: identifier.field, value: identifier.value } } : {}) },
      };
    }),
  };
}

export type SandboxReference = ReturnType<typeof sandboxReference>;
