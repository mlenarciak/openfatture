/**
 * The invoice files of the mandatory SdICoop interoperability tests (KitDiTest, piano_test_interoperabilita_SDICoop):
 * built by the real engine (derive, renderInvoice in test mode with the test-mode Causale) and gated by
 * validateInvoiceXml, so a file is sent only when its verdict is the one the test needs.
 *
 * - WST02: a correct B2B file to one of the channel's B2B test codes. SdI delivers it to our own RicezioneFatture
 *   (WSR01) and sends a ricevuta di consegna to our TrasmissioneFatture.
 * - WST04: a correct file to XS00001, a code with no channel: ricevuta di impossibilità di recapito.
 * - WST01: a file that passes XSD 1.2.3 and 1.2.4 but fails one SdI check, 00403 (invoice date after the day SdI
 *   receives it): ricevuta di scarto. The gate requires exactly that one issue.
 */
import { addDays, companyFiscalProfileSchema, createSyntheticIdentifiers, derive, isSyntheticPartitaIva, IT_RULE_PACKS, partySchema, todayInRome, type CivilDate } from '@openfatture/domain';
import { parseXml, renderInvoice, validateInvoiceXml, type ValidationReport, type XmlElement } from '@openfatture/fatturapa';
import { hasLateProcessingInstruction } from './soap.js';

/** IdTrasmittente and the file-name prefix: DLT Viaggi S.r.l.'s own codice fiscale. */
export const TRANSMITTER = Object.freeze({ country: 'IT', id: '18689351007' });
/** The B2B test codes the Sistema di Accreditamento assigned to this channel (each routes to our RicezioneFatture). */
export const B2B_TEST_CODES = Object.freeze(['SOPMOOS', 'RNOLNNR', 'QMNKMMQ']);
/** The B2B/B2C code of a nonexistent channel in the test plan (WST04). */
export const NO_CHANNEL_CODE = 'XS00001';
/** Fictitious PA codes assigned to this channel for prepared files and the optional B2G tests. */
export const PA_TEST_CODES = Object.freeze(['VRQQNH', 'VRSPWJ', 'ESORRU']);
/** The generic --file allowlist. Only the exact signed PA4 sample may use the six-character no-channel code. */
export const TEST_RECIPIENTS = Object.freeze([...B2B_TEST_CODES, NO_CHANNEL_CODE, ...PA_TEST_CODES]);
const SCHEMAS = ['fatturapa-1.2.3', 'fatturapa-1.2.4'] as const;

export type ScenarioId = 'wst01' | 'wst02' | 'wst04';
export const SCENARIOS: Readonly<Record<ScenarioId, { test: string; portal: string; inbox: string }>> = Object.freeze({
  wst01: { test: 'WST01', portal: 'Notifica scarto (B2G)/Ricevuta di scarto (B2B, B2C): OK', inbox: 'TrasmissioneFatture/NotificaScarto' },
  wst02: { test: 'WST02 + WSR01', portal: 'Ricevuta consegna: OK, and Ricezione Fattura: OK', inbox: 'RicezioneFatture/RiceviFatture, then TrasmissioneFatture/RicevutaConsegna' },
  wst04: { test: 'WST04', portal: 'Notifica mancata consegna (B2G)/Notifica impossibilità di recapito (B2B, B2C): OK', inbox: 'TrasmissioneFatture/NotificaMancataConsegna' },
});

/**
 * The issuer: public registry data of DLT Viaggi S.r.l., for TEST files only. The contacts are placeholders: the
 * profile requires them, and the renderer never writes them (no Contatti, no ContattiTrasmittente).
 */
export const ISSUER = companyFiscalProfileSchema.parse({
  segment: 'societa', legal_form: 'srl', tax_regime: 'RF01', activity_kind: 'business',
  identity: { vat_number: TRANSMITTER.id, tax_code: TRANSMITTER.id, country: 'IT', name: { denomination: 'DLT Viaggi S.r.l.' } },
  seat: { street: 'Via Antonio Bertoloni', street_number: '44', postal_code: '00197', city: 'Roma', province: 'RM', country: 'IT' },
  rea: { office: 'RM', number: '1800220', share_capital: '212500.00', sole_shareholder: 'SM', liquidation_status: 'LN' },
  contacts: { email: 'amministrazione@example.invalid', pec: 'pec@example.invalid' },
  ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I' },
});

export interface ScenarioFile {
  readonly scenario: ScenarioId; readonly xml: Buffer; readonly recipient: string; readonly number: string; readonly date: CivilDate;
  readonly report: ValidationReport;
  /** The cessionario's P.IVA is synthetic: never registered, so SdI TEST rejects the file with 00305. */
  readonly syntheticCustomer: boolean;
  /** The cessionario's denomination as written in the file (FatturaPA text: Latin-1, adapted). */
  readonly customerName: string;
}

/** Validates a file as SdI would on `today` (XSD 1.2.3 and 1.2.4, L0-L2), with the journal as the 00002 registry. */
export function validateFile(xml: Uint8Array, fileName: string, today: CivilDate, used: (name: string) => boolean = () => false): Promise<ValidationReport> {
  return validateInvoiceXml(xml, { schemas: SCHEMAS, reception_date: today, file: { name: fileName, size: xml.byteLength }, file_name_used: used });
}

const local = (node: XmlElement) => node.name.slice(node.name.indexOf(':') + 1);
const find = (node: XmlElement, name: string): XmlElement[] => [...(local(node) === name ? [node] : []), ...(node.children ?? []).flatMap(child => find(child, name))];

/**
 * The recipient of a prepared file: exactly one CodiceDestinatario among the channel's test codes (or XS00001) and
 * no PECDestinatario, so a TEST send never reaches a third party's channel or mailbox. A processing instruction inside
 * the root is refused first, whatever `--allow-invalid` says: the tree reader stops at one (#35) and could miss a PEC.
 */
export async function checkRecipient(xml: Uint8Array): Promise<string> {
  if (hasLateProcessingInstruction(xml)) throw new Error('Refused: the file holds a processing instruction inside its root element, which the local reader cannot see past (issue #35), or is not UTF-8 or UTF-16');
  let root: XmlElement;
  try { root = await parseXml(xml); } catch { throw new Error('Refused: the file is not well-formed XML'); }
  const codes = find(root, 'CodiceDestinatario').map(node => (node.text ?? '').trim());
  if (find(root, 'PECDestinatario').length) throw new Error('Refused: the file has a PECDestinatario; TEST files go to the channel\'s test codes only');
  if (codes.length !== 1 || !TEST_RECIPIENTS.includes(codes[0]!)) throw new Error(`Refused: CodiceDestinatario must be one of ${TEST_RECIPIENTS.join(', ')}`);
  return codes[0]!;
}

/** The cessionario's denomination when the operator names none (SdI checks the partita IVA, 00305, not the name). */
export const DEFAULT_CUSTOMER_NAME = 'Cliente di prova S.r.l.';
/** The last day the Italian rule packs cover: derive() refuses later invoice dates. */
export const RULES_HORIZON = IT_RULE_PACKS.map(pack => pack.covers.to).sort().at(-1)!;

/**
 * Builds and gates one scenario file. `progressivo` (the 5 characters of the file name) makes the invoice number
 * unique too, so SdI never sees a duplicate invoice (00404). `customerVat` (and `customerName`) replace the
 * synthetic cessionario: a real send of WST02/WST04 needs a registered partita IVA, which the owner gives at run time.
 */
export async function buildScenario(scenario: ScenarioId, options: { fileName: string; progressivo: string; recipient?: string; customerVat?: string; customerName?: string; today?: CivilDate; used?: (name: string) => boolean }): Promise<ScenarioFile> {
  const today = options.today ?? todayInRome();
  const recipient = scenario === 'wst04' ? NO_CHANNEL_CODE : options.recipient ?? B2B_TEST_CODES[0]!;
  if (scenario === 'wst04' ? options.recipient !== undefined && options.recipient !== NO_CHANNEL_CODE : !B2B_TEST_CODES.includes(recipient)) {
    throw new Error(`Refused: ${scenario} sends to ${scenario === 'wst04' ? NO_CHANNEL_CODE : B2B_TEST_CODES.join(', ')} only`);
  }
  const vatNumber = options.customerVat ?? createSyntheticIdentifiers(1).partitaIva();
  const parsed = partySchema.safeParse({
    type: 'it_business', name: options.customerName ?? DEFAULT_CUSTOMER_NAME, vat_number: vatNumber,
    address: { street: 'Via di Prova', street_number: '1', postal_code: '00100', city: 'Roma', province: 'RM' }, delivery: { recipient_code: recipient },
  });
  if (!parsed.success) {
    const fields = new Set(parsed.error.issues.map(issue => String(issue.path[0])));
    if (fields.has('vat_number')) throw new Error('Refused: --customer-vat is not a valid Italian partita IVA (11 digits, no IT prefix)');
    if (fields.has('name')) throw new Error('Refused: --customer-name must be 1 to 80 characters once adapted to FatturaPA text (Latin-1)');
    throw new Error(`Refused: the cessionario is not valid: ${JSON.stringify([...fields])}`);
  }
  const customer = parsed.data;
  if (customer.type === 'it_business' && customer.vat_number === TRANSMITTER.id) throw new Error('Refused: --customer-vat is DLT Viaggi\'s own partita IVA; for a TD01 the cessionario cannot be the cedente (00471)');
  // Valid files are dated yesterday: a workstation clock ahead of SdI's near midnight can never turn them into 00403.
  // WST01 is dated two days ahead: in the future whatever the skew, and inside the rule packs' horizon for longer.
  const date = scenario === 'wst01' ? addDays(today, 2) : addDays(today, -1);
  if (date > RULES_HORIZON) throw new Error(`Refused: the ${scenario} invoice would be dated ${date}, after ${RULES_HORIZON}, the last day the Italian rule packs (IT_RULE_PACKS) cover; extend them first`);
  // Unique with the file name (no 00404 duplicate), and always with a digit, as Numero needs (00425).
  const number = `TEST-${options.progressivo}-${date.slice(0, 4)}`;
  const derived = derive({
    customer: 'cus_SDITEST', date, lines: [{ description: `Prova di interoperabilita SdICoop ${SCENARIOS[scenario].test}`, unit_price: '100.00', quantity: '1' }],
    payment: { terms: 'TP02', method: 'MP05' },
  }, { profile: ISSUER, customer, rules: IT_RULE_PACKS, today });
  const expectedErrors = scenario === 'wst01' ? ['date.in_future'] : [];
  if (!derived.invoice || derived.errors.map(error => error.code).join() !== expectedErrors.join()) {
    throw new Error(`derive() did not give the ${scenario} invoice: ${JSON.stringify(derived.errors.map(error => error.code))}`);
  }
  const rendered = renderInvoice({ invoice: derived.invoice, issuer: ISSUER, number, mode: 'test' });
  if (!rendered.ok) throw new Error(`renderInvoice() failed: ${JSON.stringify(rendered.errors.map(error => error.code))}`);
  const xml = Buffer.from(rendered.xml, 'utf8');
  const report = await validateFile(xml, options.fileName, today, options.used);
  const codes = report.issues.map(issue => issue.code);
  const gate = scenario === 'wst01' ? report.schemas.every(result => result.valid) && codes.join() === '00403' : report.valid;
  if (!gate) throw new Error(`validateInvoiceXml() verdict is not the ${scenario} one: ${JSON.stringify(codes)}`);
  const cessionario = find(await parseXml(xml), 'CessionarioCommittente')[0];
  const customerName = (cessionario && find(cessionario, 'Denominazione')[0]?.text) ?? '';
  return { scenario, xml, recipient, number, date, report, syntheticCustomer: isSyntheticPartitaIva(vatNumber), customerName };
}
