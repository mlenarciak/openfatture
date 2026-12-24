/**
 * The SdI rule catalogue (plan §3.5, §6 "SdI rejection pages"): every SdI error code OpenFatture checks
 * before sending, with the code as the rule ID, IT/EN text, the fix, the FatturaPA paths and the source.
 * `catalogue/sdi-rules.json` is generated from it (`npm run catalogue:gen -w @openfatture/fatturapa`) for
 * the docs site (PR-12) and the developer docs (PR-60).
 *
 * Layers: L0 is the file and the schema (00001–00003, 00200, 00201); L1 the SdI content checks that need
 * no AdE database; L2 the identifier checksums (SdI also checks the tax registry, which OpenFatture
 * cannot: `coverage: 'checksum_only'`). L3 fiscal advisories live in `@openfatture/domain` (`validateL3`).
 *
 * `coverage` says how far the local check goes: `full`; `checksum_only`; `own_registry` (OpenFatture
 * sees only the files it sent itself); `approximate` (SdI looks up the tax registry, OpenFatture compares
 * what the file says).
 *
 * `fatturapa_paths` are **patterns**: relative to the root element (`/FatturaElettronicaHeader/…`, with no
 * `/FatturaElettronica` prefix, since the rule applies to FSM10 too) and without indexes. The issues of a
 * validation carry concrete paths instead: from the root, with the index of every repeatable element.
 */
import type { BilingualText, CivilDate } from '@openfatture/domain';
import { FILE_NAME_SOURCE_URL } from './filename.js';
import { referenceSource } from './reference-manifest.js';

export type RuleLayer = 'L0' | 'L1' | 'L2';
export type RuleCoverage = 'full' | 'checksum_only' | 'own_registry' | 'approximate';
export type InvoiceFormat = 'FPR12' | 'FPA12' | 'FSM10';

export interface SdiRule {
  readonly code: string;
  readonly layer: RuleLayer;
  readonly coverage: RuleCoverage;
  readonly formats: readonly InvoiceFormat[];
  /** What SdI checks, in plain language. */
  readonly description: BilingualText;
  readonly fix: BilingualText;
  /** FatturaPA path patterns the rule reads: relative to the root element, without indexes. */
  readonly fatturapa_paths: readonly string[];
  /** The tolerance SdI applies, where there is one (OpenFatture generates with none). */
  readonly tolerance?: BilingualText;
  readonly source_url: string;
}

export const RULE_SOURCES = Object.freeze({
  elenco_controlli: referenceSource('elenco-controlli-2.1').url,
  allegato_a: referenceSource('allegato-a-1.10').url,
  xsd: referenceSource('fatturapa-1.2.4').url,
  file_name: FILE_NAME_SOURCE_URL,
});

// The undated catalogue describes the latest publication. Validation reports instead
// cite the rules used on the relevant reception day. A specific XSD failure cites
// the actual file that rejected the XML, even if a channel window spans the change.
const nextPublication = referenceSource('fatturapa-1.2.4').reception!.from;
const previousSources = new Map([
  [RULE_SOURCES.elenco_controlli, referenceSource('elenco-controlli-2.0').url],
  [RULE_SOURCES.allegato_a, referenceSource('allegato-a-1.9.1').url],
  [RULE_SOURCES.xsd, referenceSource('fatturapa-1.2.3').url],
]);
export function ruleSourceOn(source: string, reception: CivilDate): string {
  return reception < nextPublication ? previousSources.get(source) ?? source : source;
}

const ALL: readonly InvoiceFormat[] = ['FPR12', 'FPA12', 'FSM10'];
const ORD: readonly InvoiceFormat[] = ['FPR12', 'FPA12'];
const FPR: readonly InvoiceFormat[] = ['FPR12'];
const t = (it: string, en: string): BilingualText => Object.freeze({ it, en });
const H = '/FatturaElettronicaHeader';
const DOC = '/FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento';
const LINE = '/FatturaElettronicaBody/DatiBeniServizi/DettaglioLinee';
const SUM = '/FatturaElettronicaBody/DatiBeniServizi/DatiRiepilogo';
const CASSA = `${DOC}/DatiCassaPrevidenziale`;

function rule(code: string, layer: RuleLayer, coverage: RuleCoverage, formats: readonly InvoiceFormat[], description: BilingualText, fix: BilingualText, paths: readonly string[], source_url: string, tolerance?: BilingualText): SdiRule {
  return Object.freeze({ code, layer, coverage, formats, description, fix, fatturapa_paths: Object.freeze([...paths]), ...(tolerance ? { tolerance } : {}), source_url });
}

const EC = RULE_SOURCES.elenco_controlli;
const AA = RULE_SOURCES.allegato_a;

export const SDI_RULES: readonly SdiRule[] = Object.freeze([
  rule('00001', 'L0', 'full', ALL, t('Nome del file non valido: servono il codice paese e l\'identificativo fiscale del trasmittente, un trattino basso, da 1 a 5 lettere o cifre e l\'estensione .xml, .xml.p7m o .zip.', 'Invalid file name: it needs the country code and the transmitter\'s tax identifier, an underscore, 1 to 5 letters or digits, and the extension .xml, .xml.p7m or .zip.'), t('Lascia che OpenFatture assegni il nome del file.', 'Let OpenFatture assign the file name.'), [], RULE_SOURCES.file_name),
  rule('00002', 'L0', 'own_registry', ALL, t('Nome del file già usato: ogni file inviato allo SdI deve avere un nome mai usato prima con lo stesso prefisso, anche da altri programmi.', 'File name already used: every file sent to SdI needs a name never used before with the same prefix, by any tool.'), t('Invia di nuovo con un nome nuovo. Se usi anche altri programmi, scegli in Impostazioni → Invio un primo carattere riservato a OpenFatture.', 'Send again with a new name. If you also use other tools, choose a first character reserved for OpenFatture in Settings → Sending.'), [], RULE_SOURCES.file_name),
  rule('00003', 'L0', 'full', ALL, t('Il file supera la dimensione ammessa (5 MB per una fattura o un lotto).', 'The file is larger than allowed (5 MB for one invoice or batch).'), t('Riduci o togli gli allegati.', 'Make the attachments smaller, or remove them.'), ['/FatturaElettronicaBody/Allegati'], AA),
  rule('00200', 'L0', 'full', ALL, t('File non conforme al formato: lo schema XSD non è rispettato (elementi, ordine, lunghezze, caratteri, scelta tra denominazione e nome e cognome).', 'The file does not match the format: the XSD schema is not met (elements, order, lengths, characters, the choice between a company name and a first and last name).'), t('Correggi il campo indicato; i testi accettano solo caratteri latini (Latin-1).', 'Fix the field shown; text fields accept Latin characters only (Latin-1).'), [], RULE_SOURCES.xsd),
  rule('00201', 'L0', 'full', ALL, t('Più di 50 errori di formato: lo SdI interrompe i controlli.', 'More than 50 format errors: SdI stops checking.'), t('Correggi gli errori di formato elencati e controlla di nuovo.', 'Fix the listed format errors and check again.'), [], EC),
  rule('00300', 'L2', 'checksum_only', ALL, t('IdCodice del trasmittente non valido: per IdPaese IT deve essere un codice fiscale esistente.', 'Invalid transmitter IdCodice: with IdPaese IT it must be an existing codice fiscale.'), t('Controlla il codice fiscale del trasmittente.', 'Check the transmitter\'s codice fiscale.'), [`${H}/DatiTrasmissione/IdTrasmittente/IdCodice`], EC),
  rule('00301', 'L2', 'checksum_only', ALL, t('Partita IVA del cedente/prestatore non valida.', 'Invalid VAT number of the supplier.'), t('Controlla la partita IVA nel profilo fiscale.', 'Check the VAT number in the fiscal profile.'), [`${H}/CedentePrestatore/DatiAnagrafici/IdFiscaleIVA/IdCodice`], EC),
  rule('00302', 'L2', 'checksum_only', ALL, t('Codice fiscale del cedente/prestatore non valido.', 'Invalid codice fiscale of the supplier.'), t('Controlla il codice fiscale nel profilo fiscale.', 'Check the codice fiscale in the fiscal profile.'), [`${H}/CedentePrestatore/DatiAnagrafici/CodiceFiscale`], EC),
  rule('00303', 'L2', 'checksum_only', ORD, t('Partita IVA del rappresentante fiscale non valida.', 'Invalid VAT number of the fiscal representative.'), t('Controlla la partita IVA del rappresentante fiscale.', 'Check the fiscal representative\'s VAT number.'), [`${H}/RappresentanteFiscale/DatiAnagrafici/IdFiscaleIVA/IdCodice`, `${H}/CessionarioCommittente/RappresentanteFiscale/IdFiscaleIVA/IdCodice`], EC),
  rule('00304', 'L2', 'checksum_only', ORD, t('Codice fiscale del rappresentante fiscale non valido.', 'Invalid codice fiscale of the fiscal representative.'), t('Controlla il codice fiscale del rappresentante fiscale.', 'Check the fiscal representative\'s codice fiscale.'), [`${H}/RappresentanteFiscale/DatiAnagrafici/CodiceFiscale`], EC),
  rule('00305', 'L2', 'checksum_only', ALL, t('Partita IVA italiana del cessionario/committente non valida.', 'Invalid Italian VAT number of the customer.'), t('Controlla la partita IVA del cliente.', 'Check the customer\'s VAT number.'), [`${H}/CessionarioCommittente/DatiAnagrafici/IdFiscaleIVA/IdCodice`], EC),
  rule('00306', 'L2', 'checksum_only', ALL, t('Codice fiscale del cessionario/committente non valido (controllato quando manca la partita IVA, anche per i privati).', 'Invalid codice fiscale of the customer (checked when there is no VAT number, private persons included).'), t('Controlla il codice fiscale del cliente.', 'Check the customer\'s codice fiscale.'), [`${H}/CessionarioCommittente/DatiAnagrafici/CodiceFiscale`], EC),
  rule('00313', 'L1', 'full', FPR, t('Il codice destinatario XXXXXXX è ammesso solo per un cliente con identificativo IVA estero (IdPaese diverso da IT).', 'The recipient code XXXXXXX is allowed only for a customer with a foreign VAT identifier (IdPaese other than IT).'), t('Per un cliente italiano usa il suo codice destinatario, la PEC oppure 0000000.', 'For an Italian customer use their recipient code, their PEC or 0000000.'), [`${H}/DatiTrasmissione/CodiceDestinatario`, `${H}/CessionarioCommittente/DatiAnagrafici/IdFiscaleIVA/IdPaese`], AA),
  rule('00330', 'L1', 'full', ['FPR12', 'FSM10'], t('La PEC del destinatario è una casella del Sistema di Interscambio (sdiXX@pec.fatturapa.it).', 'The recipient PEC is an SdI mailbox (sdiXX@pec.fatturapa.it).'), t('Indica la PEC del cliente.', 'Give the customer\'s own PEC.'), [`${H}/DatiTrasmissione/PECDestinatario`], AA),
  rule('00400', 'L1', 'full', ORD, t('Natura mancante su una riga con aliquota IVA zero.', 'Natura missing on a line with a zero VAT rate.'), t('Indica la natura dell\'operazione (per esempio N2.2 per il forfettario).', 'Give the nature of the transaction (for example N2.2 for the forfettario regime).'), [`${LINE}/AliquotaIVA`, `${LINE}/Natura`], EC),
  rule('00401', 'L1', 'full', ORD, t('Natura presente su una riga con aliquota IVA diversa da zero (ammessa solo per TD16).', 'Natura present on a line with a non-zero VAT rate (allowed only for TD16).'), t('Togli la natura oppure porta l\'aliquota a zero.', 'Remove the nature, or set the rate to zero.'), [`${LINE}/AliquotaIVA`, `${LINE}/Natura`], AA),
  rule('00403', 'L1', 'full', ALL, t('La data della fattura è successiva alla data di ricezione da parte dello SdI.', 'The invoice date is later than the day SdI receives it.'), t('Non inviare fatture con data futura: aspetta quel giorno o correggi la data.', 'Do not send future-dated invoices: wait for that day or fix the date.'), [`${DOC}/Data`], EC),
  rule('00404', 'L1', 'own_registry', ALL, t('Fattura duplicata: stesso cedente (il cessionario per SoggettoEmittente CC e per TD16–TD20, TD22, TD23, TD28, TD29), anno (o data con Art73) e numero di un\'altra non scartata; le note di credito (TD04, TD08 nelle semplificate) si confrontano solo con lo stesso tipo.', 'Duplicate invoice: same supplier (the customer for SoggettoEmittente CC and for TD16–TD20, TD22, TD23, TD28, TD29), year (or date with Art73) and number as another one that was not rejected; credit notes (TD04, TD08 in simplified invoices) compare only with their own type.'), t('Usa un nuovo numero, oppure verifica se la fattura era già stata inviata.', 'Use a new number, or check whether the invoice had already been sent.'), [`${DOC}/Numero`, `${DOC}/Data`, `${DOC}/TipoDocumento`, `${H}/SoggettoEmittente`], AA),
  rule('00409', 'L1', 'full', ALL, t('Fattura duplicata nel lotto: due documenti del file hanno lo stesso numero e anno (la stessa data se entrambi hanno Art73); una nota di credito (TD04, TD08 nelle semplificate) si confronta solo con lo stesso tipo.', 'Duplicate invoice in the batch: two documents in the file have the same number and year (the same date when both have Art73); a credit note (TD04, TD08 in simplified invoices) compares only with its own type.'), t('Dai a ogni documento del lotto un numero diverso.', 'Give each document in the batch its own number.'), [`${DOC}/Numero`], EC),
  rule('00411', 'L1', 'full', ORD, t('DatiRitenuta mancante con almeno una riga soggetta a ritenuta (Ritenuta = SI).', 'DatiRitenuta missing although a line is subject to withholding (Ritenuta = SI).'), t('Aggiungi i dati della ritenuta oppure togli Ritenuta = SI dalle righe.', 'Add the withholding data, or remove Ritenuta = SI from the lines.'), [`${DOC}/DatiRitenuta`, `${LINE}/Ritenuta`], EC),
  rule('00413', 'L1', 'full', ORD, t('Natura mancante sul contributo cassa con aliquota IVA zero.', 'Natura missing on the social-security contribution with a zero VAT rate.'), t('Indica la natura del contributo cassa.', 'Give the nature of the contribution.'), [`${CASSA}/AliquotaIVA`, `${CASSA}/Natura`], EC),
  rule('00414', 'L1', 'full', ORD, t('Natura presente sul contributo cassa con aliquota IVA diversa da zero.', 'Natura present on the social-security contribution with a non-zero VAT rate.'), t('Togli la natura oppure porta l\'aliquota a zero.', 'Remove the nature, or set the rate to zero.'), [`${CASSA}/AliquotaIVA`, `${CASSA}/Natura`], EC),
  rule('00415', 'L1', 'full', ORD, t('DatiRitenuta mancante con un contributo cassa soggetto a ritenuta (Ritenuta = SI).', 'DatiRitenuta missing although a social-security contribution is subject to withholding (Ritenuta = SI).'), t('Aggiungi i dati della ritenuta oppure togli Ritenuta = SI dalla cassa.', 'Add the withholding data, or remove Ritenuta = SI from the contribution.'), [`${DOC}/DatiRitenuta`, `${CASSA}/Ritenuta`], EC),
  rule('00417', 'L1', 'full', ALL, t('Il cessionario/committente non ha né partita IVA né codice fiscale.', 'The customer has neither a VAT number nor a codice fiscale.'), t('Indica la partita IVA o il codice fiscale del cliente.', 'Give the customer\'s VAT number or codice fiscale.'), [`${H}/CessionarioCommittente/DatiAnagrafici`], EC),
  rule('00418', 'L1', 'full', ALL, t('La data della nota di credito (TD04) è precedente alla data della fattura collegata; nelle semplificate, la data è precedente a quella della fattura rettificata (DataFR).', 'The credit note (TD04) is dated before the invoice it refers to; in a simplified invoice, the date is before that of the corrected invoice (DataFR).'), t('Correggi la data della nota o quella della fattura collegata.', 'Fix the date of the note or of the related invoice.'), [`${DOC}/Data`, '/FatturaElettronicaBody/DatiGenerali/DatiFattureCollegate/Data', '/FatturaElettronicaBody/DatiGenerali/DatiFatturaRettificata/DataFR'], AA),
  rule('00419', 'L1', 'full', ORD, t('Ci sono meno blocchi di riepilogo che aliquote IVA usate nelle righe e nella cassa.', 'There are fewer summary blocks than VAT rates used in the lines and the contributions.'), t('Aggiungi un riepilogo per ogni aliquota.', 'Add a summary for each rate.'), [SUM, `${LINE}/AliquotaIVA`, `${CASSA}/AliquotaIVA`], EC),
  rule('00420', 'L1', 'full', ORD, t('Natura N6 (inversione contabile) con esigibilità IVA S (scissione dei pagamenti).', 'Natura N6 (reverse charge) with VAT chargeability S (split payment).'), t('L\'inversione contabile non va con la scissione dei pagamenti: correggi l\'esigibilità.', 'Reverse charge cannot go with split payment: fix the chargeability.'), [`${SUM}/Natura`, `${SUM}/EsigibilitaIVA`], EC),
  rule('00421', 'L1', 'full', ORD, t('Imposta del riepilogo non pari ad aliquota × imponibile / 100, arrotondata al centesimo.', 'Summary VAT is not rate × taxable amount / 100, rounded to the cent.'), t('Ricalcola l\'imposta del riepilogo.', 'Recompute the summary VAT.'), [`${SUM}/Imposta`, `${SUM}/AliquotaIVA`, `${SUM}/ImponibileImporto`], EC, t('±0,01 (strettamente inferiore)', '±0.01 (strictly less)')),
  rule('00422', 'L1', 'full', ORD, t('Imponibile del riepilogo non pari, per aliquota, alla somma dei prezzi totali delle righe, dei contributi cassa e degli arrotondamenti.', 'Summary taxable amount is not, per rate, the sum of the line totals, the contributions and the roundings.'), t('Ricalcola gli imponibili per aliquota.', 'Recompute the taxable amounts per rate.'), [`${SUM}/ImponibileImporto`, `${LINE}/PrezzoTotale`, `${CASSA}/ImportoContributoCassa`, `${SUM}/Arrotondamento`], EC, t('±1,00 per aliquota (strettamente inferiore)', '±1.00 per rate (strictly less)')),
  rule('00423', 'L1', 'full', ORD, t('Prezzo totale della riga non pari a (prezzo unitario ± sconti e maggiorazioni) × quantità.', 'Line total is not (unit price ± discounts and surcharges) × quantity.'), t('Ricalcola il prezzo totale; gli sconti percentuali si applicano a cascata, e con importo e percentuale vale l\'importo.', 'Recompute the line total; percentage discounts cascade, and with both an amount and a percentage the amount counts.'), [`${LINE}/PrezzoTotale`, `${LINE}/PrezzoUnitario`, `${LINE}/Quantita`, `${LINE}/ScontoMaggiorazione`], EC, t('±0,01 (strettamente inferiore)', '±0.01 (strictly less)')),
  rule('00424', 'L1', 'full', ORD, t('Aliquota IVA non espressa in percentuale (per esempio 0.22 invece di 22.00).', 'VAT rate not given as a percentage (for example 0.22 instead of 22.00).'), t('Scrivi l\'aliquota come percentuale: 22.00.', 'Write the rate as a percentage: 22.00.'), [`${LINE}/AliquotaIVA`, `${SUM}/AliquotaIVA`, `${CASSA}/AliquotaIVA`], EC),
  rule('00425', 'L1', 'full', ALL, t('Il numero della fattura non contiene cifre.', 'The invoice number contains no digit.'), t('Usa un numero con almeno una cifra.', 'Use a number with at least one digit.'), [`${DOC}/Numero`], EC),
  rule('00427', 'L1', 'full', ALL, t('Lunghezza del codice destinatario incoerente col formato: 6 caratteri per FPA12, 7 per FPR12 e FSM10.', 'Recipient code length does not match the format: 6 characters for FPA12, 7 for FPR12 and FSM10.'), t('Controlla il codice destinatario.', 'Check the recipient code.'), [`${H}/DatiTrasmissione/CodiceDestinatario`, `${H}/DatiTrasmissione/FormatoTrasmissione`], EC),
  rule('00428', 'L1', 'full', ALL, t('FormatoTrasmissione diverso dall\'attributo versione della radice.', 'FormatoTrasmissione differs from the root versione attribute.'), t('Usa lo stesso valore (per esempio FPR12) nei due punti.', 'Use the same value (for example FPR12) in both places.'), [`${H}/DatiTrasmissione/FormatoTrasmissione`, '/@versione'], EC),
  rule('00429', 'L1', 'full', ORD, t('Natura mancante su un riepilogo con aliquota IVA zero.', 'Natura missing on a summary with a zero VAT rate.'), t('Indica la natura nel riepilogo.', 'Give the nature in the summary.'), [`${SUM}/AliquotaIVA`, `${SUM}/Natura`], EC),
  rule('00430', 'L1', 'full', ORD, t('Natura presente su un riepilogo con aliquota IVA diversa da zero (ammessa solo per TD16).', 'Natura present on a summary with a non-zero VAT rate (allowed only for TD16).'), t('Togli la natura oppure porta l\'aliquota a zero.', 'Remove the nature, or set the rate to zero.'), [`${SUM}/AliquotaIVA`, `${SUM}/Natura`], AA),
  rule('00437', 'L1', 'full', ORD, t('Sconto o maggiorazione del documento senza percentuale né importo.', 'Document discount or surcharge with neither a percentage nor an amount.'), t('Indica la percentuale o l\'importo.', 'Give the percentage or the amount.'), [`${DOC}/ScontoMaggiorazione`], EC),
  rule('00438', 'L1', 'full', ORD, t('Sconto o maggiorazione di una riga senza percentuale né importo.', 'Line discount or surcharge with neither a percentage nor an amount.'), t('Indica la percentuale o l\'importo.', 'Give the percentage or the amount.'), [`${LINE}/ScontoMaggiorazione`], EC),
  rule('00443', 'L1', 'full', ORD, t('Un\'aliquota IVA usata in una riga o nella cassa non compare nei riepiloghi.', 'A VAT rate used in a line or a contribution does not appear in the summaries.'), t('Aggiungi il riepilogo di quell\'aliquota.', 'Add the summary for that rate.'), [`${LINE}/AliquotaIVA`, `${CASSA}/AliquotaIVA`, `${SUM}/AliquotaIVA`], EC),
  rule('00444', 'L1', 'full', ORD, t('Una natura usata in una riga o nella cassa non compare nei riepiloghi.', 'A nature used in a line or a contribution does not appear in the summaries.'), t('Aggiungi il riepilogo di quella natura.', 'Add the summary for that nature.'), [`${LINE}/Natura`, `${CASSA}/Natura`, `${SUM}/Natura`], EC),
  rule('00445', 'L1', 'full', ALL, t('Natura generica non più ammessa dal 2021: N2, N3 o N6 (N2 o N3 nelle semplificate).', 'Generic nature no longer allowed since 2021: N2, N3 or N6 (N2 or N3 in simplified invoices).'), t('Usa il codice di dettaglio, per esempio N2.2.', 'Use the detailed code, for example N2.2.'), [`${LINE}/Natura`, `${CASSA}/Natura`, `${SUM}/Natura`], EC),
  rule('00460', 'L1', 'full', ['FSM10'], t('Fattura semplificata oltre 400 euro, salvo regime forfettario (RF19), franchigia (RF20) o fattura rettificata.', 'Simplified invoice above 400 euro, unless issued under the forfettario regime (RF19), the VAT franchise (RF20) or as a correction.'), t('Emetti una fattura ordinaria.', 'Issue an ordinary invoice.'), ['/FatturaElettronicaBody/DatiBeniServizi/Importo'], AA),
  rule('00471', 'L1', 'approximate', ['FPR12', 'FSM10'], t('Per questo tipo documento cedente e cessionario devono essere diversi.', 'For this document type the supplier and the customer must differ.'), t('Controlla i dati del cliente, oppure scegli il tipo documento giusto (per esempio un\'autofattura).', 'Check the customer\'s data, or choose the right document type (for example a self-invoice).'), [`${DOC}/TipoDocumento`, `${H}/CedentePrestatore/DatiAnagrafici/IdFiscaleIVA`, `${H}/CessionarioCommittente/DatiAnagrafici`], AA),
  rule('00472', 'L1', 'approximate', FPR, t('Per questo tipo documento (TD21, TD27) cedente e cessionario devono coincidere.', 'For this document type (TD21, TD27) the supplier and the customer must be the same.'), t('Indica te stesso come cessionario.', 'Give yourself as the customer.'), [`${DOC}/TipoDocumento`, `${H}/CedentePrestatore/DatiAnagrafici/IdFiscaleIVA`, `${H}/CessionarioCommittente/DatiAnagrafici/IdFiscaleIVA`], AA),
  rule('00473', 'L1', 'full', FPR, t('Paese del cedente non ammesso per questo tipo documento: non IT per TD17, TD18, TD19, TD28; solo IT per TD29.', 'Supplier country not allowed for this document type: not IT for TD17, TD18, TD19, TD28; only IT for TD29.'), t('Controlla il tipo documento e i dati del fornitore.', 'Check the document type and the supplier\'s data.'), [`${DOC}/TipoDocumento`, `${H}/CedentePrestatore/DatiAnagrafici/IdFiscaleIVA/IdPaese`], EC),
  rule('00474', 'L1', 'full', FPR, t('Per TD21 non sono ammesse righe con aliquota IVA zero.', 'TD21 does not allow lines with a zero VAT rate.'), t('Indica l\'aliquota IVA di ogni riga.', 'Give the VAT rate of every line.'), [`${DOC}/TipoDocumento`, `${LINE}/AliquotaIVA`], EC),
  rule('00475', 'L1', 'full', FPR, t('Per questo tipo documento (TD16–TD20, TD22, TD23, TD28, TD29) serve la partita IVA del cessionario.', 'This document type (TD16–TD20, TD22, TD23, TD28, TD29) needs the customer\'s VAT number.'), t('Indica la partita IVA del cessionario.', 'Give the customer\'s VAT number.'), [`${DOC}/TipoDocumento`, `${H}/CessionarioCommittente/DatiAnagrafici/IdFiscaleIVA`], EC),
  rule('00476', 'L1', 'full', ALL, t('Cedente e cessionario non possono essere entrambi esteri (IdPaese diverso da IT).', 'The supplier and the customer cannot both be foreign (IdPaese other than IT).'), t('Controlla i paesi di cedente e cessionario.', 'Check the countries of the supplier and the customer.'), [`${H}/CedentePrestatore/DatiAnagrafici/IdFiscaleIVA/IdPaese`, `${H}/CessionarioCommittente/DatiAnagrafici/IdFiscaleIVA/IdPaese`], EC),
]);

export const SDI_RULE_CODES: readonly string[] = Object.freeze(SDI_RULES.map(entry => entry.code));
const BY_CODE = new Map(SDI_RULES.map(entry => [entry.code, entry]));

export function sdiRule(code: string): SdiRule {
  const found = BY_CODE.get(code);
  if (!found) throw new RangeError(`Unknown SdI rule: ${code}`);
  return found;
}

/** The catalogue as the docs consume it (`catalogue/sdi-rules.json`). */
export function sdiRuleCatalogue() {
  return {
    $comment: 'Generated by packages/fatturapa/scripts/gen-catalogue.ts from src/rules.ts. Do not edit by hand.',
    version: 1,
    sources: RULE_SOURCES,
    rules: SDI_RULES,
  };
}
