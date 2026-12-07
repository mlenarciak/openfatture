/**
 * The libxml2 WebAssembly runtime (`libxml2-wasm`, pinned to an exact version in package.json), loaded
 * lazily on the first parse or validation: importing this package costs nothing until then. The same
 * engine (libxml2) runs the Python preflight oracle through lxml.
 *
 * Hardening (SEC-04):
 * - a document with a DOCTYPE is refused before parsing (FatturaPA never needs a DTD), and the parser
 *   runs with `NONET` and `NO_XXE`: no external entity, DTD or network access;
 * - schema imports resolve only to vendored, checksum-verified files, through an input provider that
 *   matches exact URLs; any other import fails, and there is no network fallback;
 * - comments and processing instructions are ignored when the document becomes an `XmlElement` tree.
 */
import { loadReference, REFERENCES, type SchemaId } from './references.js';
import type { XmlElement } from './xml.js';

type Libxml = typeof import('libxml2-wasm');
let runtime: Promise<Libxml> | undefined;

/** The errors kept per parse or validation: SdI lists at most 50 format errors, then 00201 (`validate-xsd.ts`). */
export const MAX_COLLECTED_ERRORS = 64;
type Internals = typeof import('libxml2-wasm/lib/libxml2.mjs') & { addFunction: (fn: (index: number, err: number) => void, signature: string) => number };
/**
 * Bounds libxml2-wasm's error collector (SEC-04, denial of service). For every error the stock collector builds the
 * failing node's XPath, which costs O(preceding siblings), so a 2 MB file of 80,000 failing siblings held the worker
 * for 30 s or more. This one records only the first `MAX_COLLECTED_ERRORS` errors and drops the rest, uncomputed;
 * the validation itself still runs to the end. libxml2-wasm is pinned to an exact version: an upgrade must keep
 * `error.errorCollector` and `XmlErrorStruct`, which `test/libxml-errors.test.ts` checks.
 */
async function boundErrorCollector(): Promise<void> {
  const { addFunction, error, XmlErrorStruct, xmlGetNodePath } = await import('libxml2-wasm/lib/libxml2.mjs') as Internals;
  error.errorCollector = addFunction((index, err) => {
    const details = error.storage.get(index);
    if (!details || details.length >= MAX_COLLECTED_ERRORS) return;
    const file = XmlErrorStruct.file(err);
    const xpath = xmlGetNodePath(XmlErrorStruct.node(err));
    details.push({
      message: XmlErrorStruct.message(err), level: XmlErrorStruct.level(err), line: XmlErrorStruct.line(err), col: XmlErrorStruct.col(err),
      ...(file != null ? { file } : {}), ...(xpath != null ? { xpath } : {}),
    });
  }, 'vii');
}
/** Exact URL → vendored file name, served by the pinned input provider. */
const pinned = new Map<string, Uint8Array>();
/** The base URL of the vendored schemas, for their relative imports. Reserved TLD: never resolvable. */
export const REFERENCE_BASE_URL = 'https://references.openfatture.invalid/fatturapa/';

/** Loads the WebAssembly module once and registers the pinned input provider. A failed load is retried on the next call. */
export function libxml(): Promise<Libxml> {
  if (runtime) return runtime;
  const loading = import('libxml2-wasm').then(async module => {
    await boundErrorCollector();
    const open = new Map<number, number>();
    module.xmlRegisterInputProvider({
      match: url => pinned.has(url),
      open: url => {
        const bytes = pinned.get(url);
        if (!bytes) return undefined;
        const fd = module.openBuffer(bytes);
        open.set(fd, fd);
        return fd;
      },
      read: (fd, buffer) => module.readBuffer(fd, buffer),
      close: fd => { open.delete(fd); module.closeBuffer(fd); return true; },
    });
    return module;
  });
  runtime = loading;
  // A transient failure (a chunk that did not load in the browser) must not break every later call.
  loading.catch(() => { if (runtime === loading) runtime = undefined; });
  return loading;
}

/** Single-file SdI limit (00003): 5 MB per invoice or lotto file [R:fatturapa-sdi-rules §8.2]. */
export const MAX_INVOICE_FILE_BYTES = 5 * 1024 * 1024;

export type XmlInputFailure = 'too_large' | 'doctype' | 'not_well_formed';
export class XmlInputError extends Error {
  constructor(readonly reason: XmlInputFailure, readonly line?: number, readonly column?: number, detail?: string) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = 'XmlInputError';
  }
}

const encoder = new TextEncoder();
export const toBytes = (xml: string | Uint8Array) => (typeof xml === 'string' ? encoder.encode(xml) : xml);

const latin1 = new TextDecoder('latin1');
/** True when the bytes carry a DOCTYPE or an entity declaration, in any ASCII-compatible encoding or in UTF-16 (NUL bytes dropped). */
function hasDoctype(bytes: Uint8Array): boolean {
  return /<!(?:DOCTYPE|ENTITY)/i.test(latin1.decode(bytes).replace(/\0/g, ''));
}

/** Parses an instance document safely. The caller disposes the result. */
export async function parseDocument(xml: string | Uint8Array, maxBytes = MAX_INVOICE_FILE_BYTES) {
  const bytes = toBytes(xml);
  if (bytes.byteLength > maxBytes) throw new XmlInputError('too_large');
  if (hasDoctype(bytes)) throw new XmlInputError('doctype');
  const lib = await libxml();
  try {
    // A JavaScript string is Unicode: its bytes are UTF-8 whatever its declaration says.
    return lib.XmlDocument.fromBuffer(bytes, { option: lib.ParseOption.XML_PARSE_NONET | lib.ParseOption.XML_PARSE_NO_XXE, ...(typeof xml === 'string' ? { encoding: 'UTF-8' } : {}) });
  } catch (error) {
    const detail = error instanceof lib.XmlLibError ? error.details[0] : undefined;
    throw new XmlInputError('not_well_formed', detail?.line, detail?.col, detail?.message.trim());
  }
}

/** The element tree of a parsed document: element children, the text of leaves, and namespace declarations as attributes. */
export function toTree(lib: Libxml, element: InstanceType<Libxml['XmlElement']>): XmlElement {
  const attributes: Record<string, string> = {};
  for (const [prefix, uri] of Object.entries(element.nsDeclarations)) attributes[prefix ? `xmlns:${prefix}` : 'xmlns'] = uri;
  for (const attribute of element.attrs) attributes[attribute.prefix ? `${attribute.prefix}:${attribute.name}` : attribute.name] = attribute.value;
  const children: XmlElement[] = [];
  let text = '';
  for (let child = element.firstChild; child; child = child.next) {
    if (child instanceof lib.XmlElement) children.push(toTree(lib, child));
    else if (child instanceof lib.XmlText || child instanceof lib.XmlCData) text += child.content;
  }
  const name = element.prefix ? `${element.prefix}:${element.name}` : element.name;
  const node: { name: string; attributes?: Record<string, string>; children?: XmlElement[]; text?: string } = { name };
  if (Object.keys(attributes).length > 0) node.attributes = attributes;
  if (children.length > 0) node.children = children;
  else node.text = text;
  return node;
}

/** Parses `xml` into an element tree (hardened as above). */
export async function parseXml(xml: string | Uint8Array, maxBytes = MAX_INVOICE_FILE_BYTES): Promise<XmlElement> {
  const lib = await libxml();
  const document = await parseDocument(xml, maxBytes);
  try {
    return toTree(lib, document.root);
  } finally {
    document.dispose();
  }
}

const validators = new Map<SchemaId, Promise<InstanceType<Libxml['XsdValidator']>>>();

/** Pins every vendored file under its official URL (and the http form), and under the reference base URL. */
async function pinVendoredFiles(): Promise<void> {
  for (const source of REFERENCES.sources) {
    if (!source.vendored || !source.file) continue;
    const bytes = await loadReference(source.file);
    for (const url of [source.url, source.url.replace(/^https:/, 'http:'), `${REFERENCE_BASE_URL}${source.file}`]) pinned.set(url, bytes);
  }
}

/** The compiled validator of a vendored schema, built once per process. */
export function schemaValidator(id: SchemaId) {
  let pending = validators.get(id);
  if (!pending) {
    pending = (async () => {
      const lib = await libxml();
      await pinVendoredFiles();
      const source = REFERENCES.sources.find(entry => entry.id === id && entry.kind === 'xsd');
      if (!source?.file) throw new RangeError(`Unknown schema: ${id}`);
      // The schema document stays alive with its validator (libxml2 may refer to it), for the life of the process.
      const schema = lib.XmlDocument.fromBuffer(pinned.get(`${REFERENCE_BASE_URL}${source.file}`)!, { url: `${REFERENCE_BASE_URL}${source.file}`, option: lib.ParseOption.XML_PARSE_NONET });
      try {
        return lib.XsdValidator.fromDoc(schema);
      } catch (error) {
        schema.dispose();
        throw error;
      }
    })();
    validators.set(id, pending);
    pending.catch(() => validators.delete(id));
  }
  return pending;
}

/** Test hook: compiles an arbitrary schema document through the same pinned resolver (it must fail on unpinned imports). */
export async function compileSchemaForTest(xsd: string): Promise<void> {
  const lib = await libxml();
  await pinVendoredFiles();
  const schema = lib.XmlDocument.fromString(xsd, { url: `${REFERENCE_BASE_URL}test.xsd`, option: lib.ParseOption.XML_PARSE_NONET });
  try {
    const validator = lib.XsdValidator.fromDoc(schema);
    validator.dispose();
  } finally {
    schema.dispose();
  }
}
