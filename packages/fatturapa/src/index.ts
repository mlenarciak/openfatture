/**
 * `@openfatture/fatturapa`: FatturaPA rendering and SdI-equivalent validation, in Node and the browser
 * (PR-13). The libxml2 WebAssembly module loads only when a parse or an XSD validation first runs.
 */
export * from './xml.js';
export * from './references.js';
export { MAX_INVOICE_FILE_BYTES, parseXml, XmlInputError, type XmlInputFailure } from './libxml.js';
export * from './render.js';
export * from './self-invoice.js';
export * from './test-mode.js';
export * from './transmission-profile.js';
export * from './filename.js';
export * from './schema-select.js';
export * from './rules.js';
export * from './sdi-codes.js';
export * from './validate-xsd.js';
export * from './validate-l1.js';
export * from './validate.js';
