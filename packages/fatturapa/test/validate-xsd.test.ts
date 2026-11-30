import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { compileSchemaForTest } from '../src/libxml.js';
import { loadReference, parseXml, REFERENCES, ReferenceIntegrityError, setReferenceLoader, sha256Hex, validateInvoiceXml, validateXsd, XmlInputError, MAX_INVOICE_FILE_BYTES } from '../src/index.js';
import { FIXTURES_DIR } from '../scripts/gen-fixtures.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const golden = readFileSync(path.join(FIXTURES_DIR, 'golden/srl-22.xml'), 'utf8');

describe('vendored references', () => {
  afterEach(() => setReferenceLoader(undefined));

  it('pin every vendored file by length and sha256, and keep the docs copies byte-identical', async () => {
    for (const source of REFERENCES.sources.filter(entry => entry.vendored)) {
      const bytes = await loadReference(source.file!);
      expect(bytes.byteLength, source.file).toBe(source.bytes);
      expect(await sha256Hex(bytes), source.file).toBe(source.sha256);
    }
    const docs = JSON.parse(readFileSync(path.join(here, '../../../docs/references/fatturapa/sources.json'), 'utf8')) as { sources: { file: string; sha256: string }[] };
    for (const entry of docs.sources) expect(REFERENCES.sources.find(source => source.file === entry.file)?.sha256, entry.file).toBe(entry.sha256);
    expect(REFERENCES.sources.filter(source => source.kind === 'xsd').map(source => source.id)).toEqual(['fatturapa-1.2.3', 'fatturapa-1.2.4', 'fsm-1.0.3', 'receipts-pa-1.1', 'receipts-b2b-1.0', 'xmldsig']);
  });

  it('refuse a vendored file whose bytes changed, and a file that is not vendored', async () => {
    setReferenceLoader(async file => {
      const bytes = new Uint8Array(readFileSync(path.join(here, '../references', file)));
      bytes[bytes.length - 2] ^= 1;
      return bytes;
    });
    await expect(loadReference('MessaggiTypes_v1.1.xsd')).rejects.toMatchObject({ name: 'ReferenceIntegrityError', reason: 'sha256' });
    setReferenceLoader(async () => new Uint8Array(3));
    await expect(loadReference('MessaggiFatturaTypes_v1.0.xsd')).rejects.toMatchObject({ reason: 'length' });
    await expect(loadReference('../package.json')).rejects.toBeInstanceOf(ReferenceIntegrityError);
  });
});

describe('the libxml2 WebAssembly validator', () => {
  it('stays under the 2 MB size target and loads lazily (no static import of the module)', () => {
    const lib = path.join(here, '../../../node_modules/libxml2-wasm/lib');
    const size = readdirSync(lib).filter(file => file.endsWith('.mjs')).reduce((sum, file) => sum + statSync(path.join(lib, file)).size, 0);
    expect(size).toBeLessThan(2 * 1024 * 1024);
    const sources = readdirSync(path.join(here, '../src')).map(file => readFileSync(path.join(here, '../src', file), 'utf8'));
    for (const source of sources) expect(source).not.toMatch(/^import [^;]*from 'libxml2-wasm'/m);
    const pinned = JSON.parse(readFileSync(path.join(here, '../package.json'), 'utf8')).dependencies['libxml2-wasm'];
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('validates against both invoice schemas, and FSM10 and the receipt schemas compile', async () => {
    for (const schema of ['fatturapa-1.2.3', 'fatturapa-1.2.4'] as const) expect(await validateXsd(golden, schema)).toEqual({ schema, valid: true, issues: [] });
    expect((await validateXsd(golden, 'fsm-1.0.3')).valid).toBe(false);
    const pa = '<?xml version="1.0"?><types:RicevutaConsegna xmlns:types="http://www.fatturapa.gov.it/sdi/messaggi/v1.0" versione="1.0"><IdentificativoSdI>123</IdentificativoSdI></types:RicevutaConsegna>';
    expect((await validateXsd(pa, 'receipts-pa-1.1')).issues[0]).toMatchObject({ code: '00200' });
    expect((await validateXsd(pa, 'receipts-b2b-1.0')).valid).toBe(false);
  });

  it('reports schema errors as 00200 with line, column and the FatturaPA path', async () => {
    const result = await validateXsd(golden.replace('<CAP>20121</CAP>', '<CAP>2012</CAP>'), 'fatturapa-1.2.4');
    expect(result.valid).toBe(false);
    expect(result.issues).toEqual([expect.objectContaining({ code: '00200', path: '/FatturaElettronica/FatturaElettronicaHeader/CessionarioCommittente/Sede/CAP', line: expect.any(Number) })]);
  });

  it('refuses a DOCTYPE, entities, a document that is not well-formed and a file over 5 MB, before any schema work', async () => {
    const entity = '<!DOCTYPE x [<!ENTITY secret SYSTEM "file:///etc/hostname">]><x>&secret;</x>';
    for (const input of [entity, new TextEncoder().encode(entity), Uint8Array.from(Buffer.from(entity, 'utf16le'))]) {
      const result = await validateXsd(input, 'fatturapa-1.2.4');
      expect(result.issues).toEqual([expect.objectContaining({ code: '00200', message: 'doctype' })]);
    }
    await expect(parseXml(entity)).rejects.toMatchObject({ reason: 'doctype' });
    expect((await validateXsd('<p:FatturaElettronica', 'fatturapa-1.2.4')).issues[0]).toMatchObject({ code: '00200' });
    await expect(parseXml('<a><b></a>')).rejects.toBeInstanceOf(XmlInputError);
    const large = `${golden.slice(0, -1)}${' '.repeat(MAX_INVOICE_FILE_BYTES)}\n`;
    expect((await validateXsd(large, 'fatturapa-1.2.4')).issues).toEqual([expect.objectContaining({ code: '00003' })]);
    expect((await validateInvoiceXml(large, { schemas: ['fatturapa-1.2.4'] })).issues.map(issue => issue.code)).toEqual(['00003']);
  });

  it('resolves schema imports only to pinned files, never to an unpinned URL', async () => {
    const importing = (location: string) => `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:test"><xs:import namespace="http://www.w3.org/2000/09/xmldsig#" schemaLocation="${location}"/></xs:schema>`;
    await expect(compileSchemaForTest(importing('http://www.w3.org/TR/2002/REC-xmldsig-core-20020212/xmldsig-core-schema.xsd'))).resolves.toBeUndefined();
    await expect(compileSchemaForTest(importing('xmldsig-core-schema.xsd'))).resolves.toBeUndefined();
    // The same import from an unpinned location is not loaded, so the signature type it should bring stays unresolved.
    const usingSignature = (location: string) => importing(location).replace('</xs:schema>', '<xs:element name="a" type="ds:SignatureType" xmlns:ds="http://www.w3.org/2000/09/xmldsig#"/></xs:schema>');
    await expect(compileSchemaForTest(usingSignature('xmldsig-core-schema.xsd'))).resolves.toBeUndefined();
    await expect(compileSchemaForTest(usingSignature('https://unapproved.invalid/xmldsig-core-schema.xsd'))).rejects.toThrow();
    await expect(compileSchemaForTest(usingSignature('file:///etc/passwd'))).rejects.toThrow();
  });

  it('reads an ISO-8859-1 file by its declaration, and a JavaScript string as Unicode whatever it declares', async () => {
    const utf8 = readFileSync(path.join(FIXTURES_DIR, 'golden/srl-full.xml'), 'utf8');
    expect(utf8).toContain('attività');
    const declared = utf8.replace('encoding="UTF-8"', 'encoding="ISO-8859-1"');
    const latin1 = Uint8Array.from(Buffer.from(declared, 'latin1'));
    for (const input of [latin1, declared]) {
      expect((await validateXsd(input, 'fatturapa-1.2.4')).valid).toBe(true);
      expect(JSON.stringify(await parseXml(input))).toContain('attività');
    }
  });

  it('stops after 50 format errors with 00201, as SdI does', async () => {
    const xml = readFileSync(path.join(FIXTURES_DIR, 'l1/00201.xml'));
    const result = await validateXsd(xml, 'fatturapa-1.2.4');
    expect(result.issues).toHaveLength(51);
    expect(result.issues.at(-1)).toMatchObject({ code: '00201' });
  });
});
