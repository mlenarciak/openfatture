/**
 * The sandbox reference data (plan §2.2, PR-22 "Docs"): every magic value with the customer types it fits, the
 * precedence, the `test_scenario` fields and refusal codes, the speeds, the clock, the receipt conventions, the
 * origins of an error, the sandbox's own provider issues, and every SdI code the sandbox answers with, in Italian and
 * English. `catalogue/sandbox.json` is generated from it (`npm run catalogue:gen -w @openfatture/providers`) for the
 * docs (PR-60) and `GET /v1/meta/sandbox` (PR-35, which drops `$comment`). `SandboxReference` is its type.
 */
import type { BilingualText, PartyType } from '@openfatture/domain';
import { SDI_ERROR_CODES } from '@openfatture/fatturapa';
import { MAGIC_IDENTIFIER_FIELDS, MAGIC_IDENTIFIERS, MAGIC_RECIPIENT_CODES, NO_CHANNEL_RECIPIENT_CODE, SLOW_DELAY } from './magic.js';
import { SANDBOX_RECEIPT_NOTE, SANDBOX_SIGNATURE_METHOD } from './receipts.js';
import { TEST_SCENARIO_ISSUES } from './scenario.js';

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
  /** The customer types whose API party has the field. */
  readonly applies_to: readonly PartyType[];
  readonly description: BilingualText;
}

/** The party types with `delivery.recipient_code`: a consumer (`it_individual`) has none, so it uses a test_scenario or gets MC. */
const WITH_RECIPIENT_CODE = ['it_business', 'it_entity'] as const;

export const SANDBOX_MAGIC_VALUES: readonly SandboxMagicValue[] = Object.freeze([
  { value: MAGIC_RECIPIENT_CODES.delivered, field: RECIPIENT_FIELD, fatturapa_path: RECIPIENT_PATH, outcome: 'RC', status: 'delivered', sdi_codes: [], applies_to: WITH_RECIPIENT_CODE, description: t('Consegnata: ricevuta di consegna (RC).', 'Delivered: delivery receipt (RC).') },
  { value: MAGIC_RECIPIENT_CODES.not_delivered, field: RECIPIENT_FIELD, fatturapa_path: RECIPIENT_PATH, outcome: 'MC', status: 'not_delivered', sdi_codes: [], applies_to: WITH_RECIPIENT_CODE, description: t('Non consegnata (MC): la fattura è emessa ed è nell\'area riservata del cliente.', 'Not delivered (MC): the invoice is issued and is in the customer\'s AdE area.') },
  { value: 'NS00423', field: RECIPIENT_FIELD, fatturapa_path: RECIPIENT_PATH, outcome: 'NS', status: 'rejected', sdi_codes: ['00423'], applies_to: WITH_RECIPIENT_CODE, description: t('Scartata (NS) con il codice indicato dopo NS e la descrizione dello SdI: vale ogni codice di sdi_error_codes (sandbox.recipient_code).', 'Rejected (NS) with the code after NS and SdI\'s description: any code in sdi_error_codes works (sandbox.recipient_code).') },
  { value: MAGIC_RECIPIENT_CODES.transmission_failed, field: RECIPIENT_FIELD, fatturapa_path: RECIPIENT_PATH, outcome: 'TF', status: 'transmission_failed', sdi_codes: [], applies_to: WITH_RECIPIENT_CODE, description: t('Trasmissione non riuscita presso il provider: il file non arriva allo SdI. Dà questo esito a ogni invio senza test_scenario; per un altro, invia di nuovo con un test_scenario.', 'Transmission failed at the provider: the file never reaches SdI. It gives this outcome on every send without a test_scenario; for another, send again with a test_scenario.') },
  { value: MAGIC_RECIPIENT_CODES.slow, field: RECIPIENT_FIELD, fatturapa_path: RECIPIENT_PATH, outcome: 'RC', status: 'delivered', sdi_codes: [], delay: SLOW_DELAY, applies_to: WITH_RECIPIENT_CODE, description: t('Consegnata dopo 48 ore sull\'orologio della sandbox.', 'Delivered after 48 hours on the sandbox clock.') },
  { value: MAGIC_IDENTIFIERS.recipient_code, field: RECIPIENT_FIELD, fatturapa_path: RECIPIENT_PATH, outcome: 'NS', status: 'rejected', sdi_codes: ['00311'], applies_to: WITH_RECIPIENT_CODE, description: t('Codice destinatario sconosciuto allo SdI.', 'A recipient code SdI does not know.') },
  { value: MAGIC_IDENTIFIERS.vat_number, field: MAGIC_IDENTIFIER_FIELDS.vat_number, fatturapa_path: `${CUSTOMER_PATH}/IdFiscaleIVA/IdCodice`, outcome: 'NS', status: 'rejected', sdi_codes: ['00305'], applies_to: ['it_business'], description: t('Partita IVA del cliente formalmente corretta ma assente in Anagrafe tributaria.', 'A customer VAT number that is well formed but not in the tax registry.') },
  { value: MAGIC_IDENTIFIERS.tax_code, field: MAGIC_IDENTIFIER_FIELDS.tax_code, fatturapa_path: `${CUSTOMER_PATH}/CodiceFiscale`, outcome: 'NS', status: 'rejected', sdi_codes: ['00306', '00324'], applies_to: ['it_individual', 'it_business'], description: t('Codice fiscale di persona fisica assente in Anagrafe tributaria: 00306 da solo, 00324 accanto a una partita IVA italiana.', 'A personal codice fiscale not in the tax registry: 00306 alone, 00324 next to an Italian VAT number.') },
] satisfies SandboxMagicValue[]);

const codeOfMagic = new Map(SANDBOX_MAGIC_VALUES.filter(magic => magic.field !== RECIPIENT_FIELD || magic.value === MAGIC_IDENTIFIERS.recipient_code).flatMap(magic => magic.sdi_codes.map(code => [code, magic] as const)));

export function sandboxReference() {
  return {
    $comment: 'Generated by packages/providers/scripts/gen-catalogue.ts from src/sandbox. Do not edit by hand.',
    version: 3,
    live_mode: t(
      'In modalità live questi valori non hanno alcun significato speciale: sono valori qualsiasi, che OpenFatture non rifiuta né modifica.',
      'In live mode these values mean nothing special: they are plain values, which OpenFatture neither refuses nor rewrites.',
    ),
    precedence: [
      t('Un test_scenario con esito TF, o il codice destinatario TF00000 in un invio senza test_scenario: il provider rifiuta subito e il file non arriva allo SdI.', 'A test_scenario with outcome TF, or the recipient code TF00000 on a send without a test_scenario: the provider refuses at once and the file never reaches SdI.'),
      t('Il validatore, come in live: ciò che lo SdI scarterebbe viene scartato con gli stessi codici, qualunque sia lo scenario.', 'The validator, as in live: what SdI would reject is rejected with the same codes, whatever the scenario.'),
      t('Il test_scenario dell\'invio, poi un codice destinatario magico.', 'The send\'s test_scenario, then a magic recipient code.'),
      t(`Altrimenti l'instradamento dello SdI: ${NO_CHANNEL_RECIPIENT_CODE} senza PEC dà MC (la fattura è nell'area riservata del cliente, come per i consumatori), ogni altro codice dà RC.`, `Otherwise SdI's routing: ${NO_CHANNEL_RECIPIENT_CODE} without a PEC address gives MC (the invoice is in the customer's AdE area, as for consumers); any other code gives RC.`),
    ],
    magic_values: SANDBOX_MAGIC_VALUES,
    consumers: t(
      'Un consumatore non ha codice destinatario: la sandbox dà MC, come lo SdI; per un altro esito usa un test_scenario.',
      'A consumer has no recipient code: the sandbox gives MC, as SdI does; for another outcome use a test_scenario.',
    ),
    recipient_code_template: 'NS{sdi_code}',
    look_alikes: t(
      'Un valore che somiglia a un codice magico ma non lo è (NS99999, RC00001) è un codice destinatario qualsiasi: la sandbox consegna la fattura (RC).',
      'A value shaped like a magic code that is not one (NS99999, RC00001) is a plain recipient code: the sandbox delivers the invoice (RC).',
    ),
    test_scenario: {
      fields: {
        outcome: { values: ['RC', 'MC', 'NS', 'TF'], required: true, description: t('L\'esito da simulare: RC consegnata, MC non consegnata, NS scartata, TF trasmissione non riuscita presso il provider.', 'The outcome to simulate: RC delivered, MC not delivered, NS rejected, TF transmission failure at the provider.') },
        errors: { min_items: 1, max_items: 200, example: ['00404'], description: t('Solo con NS: codici di sdi_error_codes.', 'NS only: codes from sdi_error_codes.') },
        delay: { max: 'P30D', example: 'PT2H', description: t('Durata ISO 8601 sull\'orologio della sandbox, in settimane, giorni, ore, minuti o secondi; non ammessa con TF.', 'ISO 8601 duration on the sandbox clock, in weeks, days, hours, minutes or seconds; not allowed with TF.') },
      },
      examples: [{ outcome: 'NS', errors: ['00404'], delay: 'PT2H' }, { outcome: 'MC' }],
      issues: Object.entries(TEST_SCENARIO_ISSUES).map(([code, message]) => ({ code, message })),
    },
    speeds: {
      instant: t('Predefinita: l\'esito arriva subito.', 'Default: the outcome arrives at once.'),
      realistic: t('Scarto (NS) da 1 a 30 minuti dopo l\'invio, consegna (RC) e mancata consegna (MC) da 5 minuti a 6 ore; sempre uguale per la stessa fattura.', 'Rejection (NS) 1 to 30 minutes after sending, delivery (RC) and non-delivery (MC) 5 minutes to 6 hours; always the same for the same invoice.'),
    },
    clock: {
      description: t('Ogni azienda ha un orologio della sandbox che va solo avanti, al massimo di 10 anni. I ritardi e SL00000 lo seguono.', 'Each company has a sandbox clock that only moves forward, at most 10 years ahead. Delays and SL00000 follow it.'),
      max_ahead: 'P3653D',
      moves: { by: t('Una durata ISO 8601 in settimane, giorni, ore, minuti o secondi (senza anni né mesi), per esempio P15D.', 'An ISO 8601 duration in weeks, days, hours, minutes or seconds (no years or months), for example P15D.'), to: t('Un istante RFC 3339 con fuso, per esempio 2027-01-16T09:00:00+01:00.', 'An RFC 3339 instant with an offset, for example 2027-01-16T09:00:00+01:00.') },
      errors: [
        { reason: 'invalid_duration', message: t('Non è una durata ISO 8601 in settimane, giorni, ore, minuti o secondi.', 'Not an ISO 8601 duration in weeks, days, hours, minutes or seconds.') },
        { reason: 'invalid_instant', message: t('Non è un istante RFC 3339 con una data reale.', 'Not an RFC 3339 instant with a real date.') },
        { reason: 'backwards', message: t('L\'orologio della sandbox va solo avanti.', 'The sandbox clock only moves forward.') },
        { reason: 'too_far', message: t('L\'orologio della sandbox va al massimo 10 anni avanti.', 'The sandbox clock goes at most 10 years ahead.') },
      ],
    },
    error_origins: [
      { origin: 'validator', description: t('I controlli dello SdI sul file, eseguiti dallo stesso validatore della modalità live.', 'SdI\'s checks on the file, run by the same validator as live mode.') },
      { origin: 'registry', description: t('Le verifiche dello SdI in anagrafe: qui scattano solo con gli identificativi magici.', 'SdI\'s registry lookups: here they fire only for the magic identifiers.') },
      { origin: 'test_scenario', description: t('Un esito chiesto dal test_scenario: il file in sé potrebbe essere valido.', 'An outcome the test_scenario asked for: the file itself may be valid.') },
      { origin: 'recipient_code', description: t('Un esito chiesto dal codice destinatario magico: il file in sé potrebbe essere valido.', 'An outcome the magic recipient code asked for: the file itself may be valid.') },
    ],
    provider_issues: [
      { code: 'sandbox_transmission_failure', description: t('Trasmissione non riuscita simulata (TF): la fattura va in transmission_failed.', 'A simulated transmission failure (TF): the invoice ends in transmission_failed.') },
      { code: 'sandbox_batch_not_supported', description: t('Il file contiene più fatture: la sandbox non accetta lotti, e la fattura va in transmission_failed.', 'The file holds more than one invoice: the sandbox takes no batches, and the invoice ends in transmission_failed.') },
    ],
    receipts: {
      schema: 'MessaggiFatturaTypes_v1.0',
      file_name_template: '{invoice_file_stem}_{RC|NS|MC}_001.xml',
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
