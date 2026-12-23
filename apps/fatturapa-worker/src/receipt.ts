import { childAt, localName, located, parseFileName, parseXml, textAt, validateXsd, XmlInputError } from '@openfatture/fatturapa';
import type { ReceiptSummary } from './contract.js';

/** Cross-check an imported receipt with its original. These are assertions in an uploaded
 * file. No signature check, no transition on a transmission, no inference of authenticity. */
export async function inspectReceipt(bytes: Buffer): Promise<ReceiptSummary | null> {
  const xml = bytes.toString('utf8');
  if (bytes.length > 262144 || !Buffer.from(xml).equals(bytes) || xml.includes('\0') ||
      /<\?/.test(xml.replace(/^\uFEFF?<\?xml\s+[^?]*\?>/, '')) ||
      !(await validateXsd(bytes, 'receipts-b2b-1.0')).valid) return null;
  try {
    const root = await parseXml(bytes);
    const name = localName(root.name);
    const type = name === 'RicevutaConsegna' ? 'RC' : name === 'RicevutaImpossibilitaRecapito' ? 'MC' : null;
    const node = located(root);
    const file_name = textAt(node, 'NomeFile') ?? '';
    const sdi_id = textAt(node, 'IdentificativoSdI') ?? '';
    const sha256 = textAt(node, 'Hash')?.toLowerCase() ?? '';
    const file = parseFileName(file_name);
    if (!type || !file.valid || file.extension !== 'xml' || !/^[1-9]\d{0,19}$/.test(sdi_id) || !/^[a-f0-9]{64}$/.test(sha256)) return null;
    const method = childAt(node, 'Signature', 'SignedInfo', 'SignatureMethod')?.node.attributes?.Algorithm;
    const simulated_or_empty = !textAt(node, 'Signature', 'SignatureValue')?.trim() ||
      !method || method === 'urn:openfatture:sandbox:unsigned' || /sandbox di OpenFatture|OpenFatture sandbox/.test(xml);
    return { type, file_name, sdi_id, sha256, simulated_or_empty };
  } catch (error) {
    if (error instanceof XmlInputError) return null;
    throw error;
  }
}
