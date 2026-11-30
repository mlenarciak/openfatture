/**
 * The XML object model and the safe writer (plan §3.7: "a structured object model is serialised with a
 * safe XML writer, not string concatenation").
 *
 * FatturaPA has no mixed content: an element holds either child elements or text. The writer
 * - checks every element and attribute name;
 * - escapes text and attribute values, and refuses characters XML 1.0 cannot carry (C0 controls,
 *   lone surrogates, U+FFFE/U+FFFF) instead of dropping them, so it never emits a document that
 *   differs from the model;
 * - writes UTF-8 with a fixed declaration, two-space indentation and `\n` line ends, so the same
 *   model always gives the same bytes and `serializeXml(parseXml(xml))` is `xml` for its own output.
 *
 * Paths in errors and issues are FatturaPA paths: `/FatturaElettronica/FatturaElettronicaBody[1]/…`,
 * with a 1-based index on the elements the schema lets repeat (`REPEATABLE`).
 */

export interface XmlElement {
  /** The qualified name as written (`p:FatturaElettronica`; FatturaPA children are unqualified). */
  readonly name: string;
  /** Attributes in document order, namespace declarations included (`xmlns:p`). */
  readonly attributes?: Readonly<Record<string, string>>;
  readonly children?: readonly XmlElement[];
  /** The text of a leaf element. */
  readonly text?: string;
}

export type XmlWriteFailure = 'invalid_name' | 'invalid_character' | 'mixed_content';

export class XmlWriteError extends Error {
  constructor(readonly path: string, readonly reason: XmlWriteFailure) {
    super(`Cannot write ${path}: ${reason}`);
    this.name = 'XmlWriteError';
  }
}

const NAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/;
/** Anything outside the XML 1.0 `Char` production. With the `u` flag a lone surrogate is one code point. */
const NOT_XML_CHAR = /[^\t\n\r\x20-퟿-�\u{10000}-\u{10FFFF}]/u;

/** FatturaPA elements that may occur more than once in their parent: their paths carry an index. */
export const REPEATABLE = new Set([
  'FatturaElettronicaBody', 'DatiRitenuta', 'DatiCassaPrevidenziale', 'ScontoMaggiorazione', 'Causale', 'DatiOrdineAcquisto', 'DatiContratto',
  'DatiConvenzione', 'DatiRicezione', 'DatiFattureCollegate', 'DatiSAL', 'DatiDDT', 'DettaglioLinee', 'CodiceArticolo', 'AltriDatiGestionali',
  'DatiRiepilogo', 'DatiPagamento', 'DettaglioPagamento', 'Allegati', 'RiferimentoNumeroLinea',
]);

export const localName = (name: string) => name.slice(name.indexOf(':') + 1);

/**
 * The path segment of the `index`-th (0-based) element called `name` among its siblings: indexed when the
 * element may repeat, and whenever a second one occurs (FSM10 repeats DatiBeniServizi, for example).
 */
export const pathSegment = (name: string, index: number) => (REPEATABLE.has(localName(name)) || index > 0 ? `${localName(name)}[${index + 1}]` : localName(name));

/** An element: a leaf when `content` is a string, a parent otherwise. `undefined` children are skipped. */
export function el(name: string, content: string | readonly (XmlElement | undefined | readonly XmlElement[])[], attributes?: Record<string, string>): XmlElement {
  const base = attributes ? { name, attributes } : { name };
  if (typeof content === 'string') return { ...base, text: content };
  const children: XmlElement[] = [];
  for (const item of content) {
    if (item === undefined) continue;
    if (Array.isArray(item)) children.push(...(item as readonly XmlElement[]));
    else children.push(item as XmlElement);
  }
  return { ...base, children };
}

/** A leaf element, or `undefined` when `value` is absent: for optional elements. */
export const opt = (name: string, value: string | undefined): XmlElement | undefined => (value === undefined ? undefined : { name, text: value });

const escapeText = (value: string) => value.replace(/[&<>]/g, char => (char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;'));
const escapeAttribute = (value: string) => value.replace(/[&<>"\t\n\r]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\t': '&#9;', '\n': '&#10;', '\r': '&#13;' })[char]!);

/** Serialises `root` as a UTF-8 XML document. Throws `XmlWriteError` rather than emit anything else. */
export function serializeXml(root: XmlElement): string {
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>\n'];
  const write = (node: XmlElement, depth: number, path: string) => {
    if (!NAME.test(node.name)) throw new XmlWriteError(path, 'invalid_name');
    const indent = '  '.repeat(depth);
    let open = `<${node.name}`;
    for (const [key, value] of Object.entries(node.attributes ?? {})) {
      if (!NAME.test(key)) throw new XmlWriteError(`${path}/@${key}`, 'invalid_name');
      if (NOT_XML_CHAR.test(value)) throw new XmlWriteError(`${path}/@${key}`, 'invalid_character');
      open += ` ${key}="${escapeAttribute(value)}"`;
    }
    const children = node.children ?? [];
    if (node.text !== undefined && children.length > 0) throw new XmlWriteError(path, 'mixed_content');
    if (node.text !== undefined) {
      if (NOT_XML_CHAR.test(node.text)) throw new XmlWriteError(path, 'invalid_character');
      out.push(`${indent}${open}>${escapeText(node.text)}</${node.name}>\n`);
      return;
    }
    if (children.length === 0) {
      out.push(`${indent}${open}/>\n`);
      return;
    }
    out.push(`${indent}${open}>\n`);
    const seen = new Map<string, number>();
    for (const child of children) {
      const index = seen.get(child.name) ?? 0;
      seen.set(child.name, index + 1);
      write(child, depth + 1, `${path}/${pathSegment(child.name, index)}`);
    }
    out.push(`${indent}</${node.name}>\n`);
  };
  write(root, 0, `/${localName(root.name)}`);
  return out.join('');
}

// ---------------------------------------------------------------------------------------------
// Navigation, for the L1 validator and the transmission rewrite
// ---------------------------------------------------------------------------------------------

/** An element with its FatturaPA path. */
export interface Located {
  readonly node: XmlElement;
  readonly path: string;
}

export const located = (node: XmlElement): Located => ({ node, path: `/${localName(node.name)}` });

/** The children of `parent` named `name` (local name), with their paths. */
export function childrenOf(parent: Located | undefined, name: string): Located[] {
  if (!parent) return [];
  const result: Located[] = [];
  for (const child of parent.node.children ?? []) {
    if (localName(child.name) === name) result.push({ node: child, path: `${parent.path}/${pathSegment(name, result.length)}` });
  }
  return result;
}

/** The first child of `parent` along `names`. */
export function childAt(parent: Located | undefined, ...names: string[]): Located | undefined {
  let current = parent;
  for (const name of names) current = childrenOf(current, name)[0];
  return current;
}

/** The text of the first leaf along `names`, or `undefined`. */
export const textAt = (parent: Located | undefined, ...names: string[]) => childAt(parent, ...names)?.node.text;
