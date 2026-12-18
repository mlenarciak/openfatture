/**
 * Operator-only SdICoop TEST cases for the two directions of FatturaPA.
 * DLT is both parties of the synthetic TD27. No public body or payment is involved.
 * The application renderer and the B2B sender do not acquire a new delivery route.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomInt, X509Certificate } from 'node:crypto';
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { addDays, derive, isCivilDate, IT_RULE_PACKS, partySchema, todayInRome, type CivilDate } from '@openfatture/domain';
import { fileNamePrefix, hasTestModeMarker, parseFileName, parseXml, renderInvoice, serializeXml, type XmlElement } from '@openfatture/fatturapa';
import { B2B_TEST_CODES, ISSUER, PA_TEST_CODES, TRANSMITTER, validateFile } from './scenarios.js';
import { MAX_FILE_BYTES } from './soap.js';
import type { Journal } from './journal.js';

export const PA_CASES = Object.freeze({ pa02: PA_TEST_CODES[0]!, pa03: PA_TEST_CODES[1]!, pa04: 'XS0000' });
export type PaCase = keyof typeof PA_CASES;
export const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const prefix = fileNamePrefix(TRANSMITTER);

export function paName(name: string) {
  const parsed = parseFileName(name);
  if (!parsed.valid || parsed.country + parsed.id !== prefix || parsed.extension !== 'xml.p7m' || !/^PA[234][A-Z0-9]{2}$/.test(parsed.progressivo)) {
    throw new Error('Expected the original PA TEST file name with .xml.p7m extension');
  }
  const scenario = ('pa0' + parsed.progressivo[2]) as PaCase;
  return { scenario, recipient: PA_CASES[scenario], progressivo: parsed.progressivo, stem: name.slice(0, -8) };
}

export function newPaName(scenario: PaCase, journal: Journal): string {
  const start = randomInt(36 ** 2);
  for (let i = 0; i < 36 ** 2; i++) {
    const suffix = ((start + i) % (36 ** 2)).toString(36).padStart(2, '0').toUpperCase();
    const name = `${prefix}_PA${scenario.at(-1)}${suffix}.xml`;
    if (!journal.used(name) && !journal.used(name + '.p7m')) return name;
  }
  throw new Error('No unused names for this PA case');
}

/** Build only this controlled template. The same function reconstructs the approved bytes before a send. */
export async function paSample(xmlName: string, date = addDays(todayInRome(), -1), today = todayInRome()): Promise<Buffer> {
  const { scenario, recipient, progressivo } = paName(xmlName + '.p7m');
  if (!isCivilDate(date) || date > today) throw new Error('Invalid TEST date');
  const label = scenario.toUpperCase();
  const number = `TEST-${label}-${progressivo}-${date.slice(0, 4)}`;
  // derive() needs an ordinary business for its arithmetic. Replace the routing fields in the structured TEST tree.
  if (!('denomination' in ISSUER.identity.name)) throw new Error('PA TEST needs the configured business identity');
  const customer = partySchema.parse({
    type: 'it_business', name: ISSUER.identity.name.denomination, vat_number: TRANSMITTER.id, tax_code: TRANSMITTER.id,
    address: ISSUER.seat, delivery: { recipient_code: B2B_TEST_CODES[0] },
  });
  const result = derive({
    customer: 'cus_SDITEST', date, lines: [{ description: `SOLO TEST SDICOOP ${label} - cessione gratuita simulata senza rivalsa - nessuna operazione o pagamento reale`, unit_price: '100.00', quantity: '1' }],
  }, { profile: ISSUER, customer, rules: IT_RULE_PACKS, today });
  if (!result.invoice || result.errors.length) throw new Error('Cannot derive PA TEST sample');
  const rendered = renderInvoice({ invoice: result.invoice, issuer: ISSUER, number, mode: 'test' });
  if (!rendered.ok) throw new Error('Cannot render PA TEST sample');
  const fields = new Map([['FormatoTrasmissione', 'FPA12'], ['ProgressivoInvio', progressivo], ['CodiceDestinatario', recipient], ['TipoDocumento', 'TD27']]);
  const adapt = (node: XmlElement): XmlElement => {
    if (['PECDestinatario', 'Contatti', 'ContattiTrasmittente', 'Allegati', 'DatiPagamento', 'IBAN'].includes(node.name)) throw new Error('Unexpected field in PA TEST sample');
    const text = fields.get(node.name);
    if (text) { fields.delete(node.name); return { ...node, text }; }
    return node.children ? { ...node, children: node.children.map(adapt) } : node;
  };
  const root = adapt({ ...rendered.tree, attributes: { ...rendered.tree.attributes, versione: 'FPA12' } });
  if (fields.size || !hasTestModeMarker(root)) throw new Error('Unexpected PA TEST template');
  const xml = Buffer.from(serializeXml(root));
  const report = await validateFile(xml, xmlName, today);
  if (!report.valid || report.schemas.length !== 2 || !report.schemas.every(s => s.valid)) throw new Error('PA TEST sample failed invoice validation');
  return xml;
}

export function privateSignedFile(file: string): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_FILE_BYTES) throw new Error('Expected a regular signed file up to 5 MB');
    const bytes = readFileSync(fd);
    if (stat.size !== bytes.length) throw new Error('Signed file changed during reading');
    return bytes;
  } finally { closeSync(fd); }
}

/**
 * OpenSSL 3 checks the embedded content and ESS signing-certificate binding. The extracted leaf is used only
 * to check the binding, never as an authority for another document. No eIDAS trust or revocation verdict here.
 * No signing key is needed. Suppress OpenSSL diagnostics, which can include signer details.
 */
function checkCades(bytes: Buffer) {
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw new Error('Invalid CAdES size');
  const dir = mkdtempSync(path.join(tmpdir(), 'openfatture-pa-'));
  const leaf = path.join(dir, 'signer.pem');
  function cms(...args: string[]) {
    const result = spawnSync('openssl', ['cms', '-inform', 'DER', '-binary', ...args], { input: bytes, maxBuffer: MAX_FILE_BYTES, timeout: 15_000 });
    if (result.status !== 0 || result.error) throw new Error('Expected an attached CAdES signature with a valid content digest and signing certificate (OpenSSL 3)');
    return result.stdout;
  }
  try {
    const content = cms('-verify', '-noverify', '-signer', leaf);
    const pem = readFileSync(leaf, 'ascii');
    if (pem.split('-----BEGIN CERTIFICATE-----').length !== 2) throw new Error('Expected one PA TEST signer');
    const signer = new X509Certificate(pem);
    if (signer.ca || /^CN=SDI-/mi.test(signer.subject) || signer.keyUsage?.some(oid => ['1.3.6.1.5.5.7.3.1', '1.3.6.1.5.5.7.3.2'].includes(oid))) {
      throw new Error('A channel, TLS or CA certificate cannot sign PA TEST documents');
    }
    const verified = cms('-verify', '-cades', '-partial_chain', '-CAfile', leaf, '-no-CApath', '-no-CAstore', '-purpose', 'any');
    if (!content.equals(verified) || !bytes.equals(cms('-cmsout', '-outform', 'DER'))) throw new Error('Expected one complete DER CAdES envelope');
    // Section 2.1 requires the signed signingTime attribute. Check OpenSSL's decoded
    // SignerInfo only, so text in the invoice, a certificate or an unsigned attribute cannot satisfy this check.
    const decoded = cms('-cmsout', '-print', '-noout').toString('utf8');
    const attrs = /^ +signedAttrs:\s*$(.*?)^ +signatureAlgorithm:/ms.exec(decoded)?.[1];
    if (!attrs || !/^ +object: signingTime \(1\.2\.840\.113549\.1\.9\.5\)\s+set:\s+(?:UTC|GENERALIZED)TIME:[^\n]+ GMT$/m.test(attrs)) {
      throw new Error('Expected a signed CAdES signingTime');
    }
    return { content, selfSigned: signer.verify(signer.publicKey) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Signed bytes go to SdI. Never reserialize, amend or submit the inner XML on its own. */
export async function checkSignedPa(name: string, bytes: Buffer, today: CivilDate = todayInRome()) {
  const info = paName(name);
  const { content, selfSigned } = checkCades(bytes);
  if (content.length > 32_768) throw new Error('Unexpected PA TEST content size');
  const tree = await parseXml(content);
  const date = tree.children?.find(n => n.name === 'FatturaElettronicaBody')?.children?.find(n => n.name === 'DatiGenerali')
    ?.children?.find(n => n.name === 'DatiGeneraliDocumento')?.children?.find(n => n.name === 'Data')?.text;
  if (!isCivilDate(date) || !content.equals(await paSample(info.stem + '.xml', date, today))) {
    throw new Error('Signed XML is not the exact DLT PA TEST sample for this name, route and date');
  }
  return { ...info, name, date, selfSigned, sha256: sha256(bytes), xmlSha256: sha256(content) };
}
