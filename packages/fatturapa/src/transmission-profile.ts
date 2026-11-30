/**
 * `DatiTrasmissione` is owned by the adapter's **transmission profile** (plan §3.7, §4.2.1): the
 * canonical render uses an adapter-neutral profile, and an adapter's `prepare()` rewrites only this
 * block (`rewriteDatiTrasmissione`, `prepareXml`), keeping every other byte of the canonical render.
 *
 * - `neutral` (the canonical artifact): the issuer's own codice fiscale as transmitter, and a
 *   ProgressivoInvio taken from the letters and digits of the number, so the render stays a pure
 *   function of the model.
 * - `self` (manual upload and PEC): the transmitter's codice fiscale, which is the user's own or an
 *   intermediary's [V: R:aruba-api §6.1; R:fatturapa-sdi-rules §5.1, IdTrasmittente is a codice fiscale, 00300].
 * - `aruba`: `IdTrasmittente IT01879020517` (Aruba PEC S.p.A.) and a unique ProgressivoInvio of at most
 *   10 characters chosen by the adapter. Aruba refuses any other transmitter ID or contacts (0094).
 *
 * `ContattiTrasmittente` is never written, and the rewrite drops it: it must never carry the tenant's
 * contacts (Aruba 0094) [V: R:aruba-api §6.1]. FormatoTrasmissione, CodiceDestinatario and
 * PECDestinatario come from the document and are kept.
 *
 * A codice fiscale is emitted exactly as given, never normalised: one with spaces or lower-case letters is
 * refused (SdI looks the literal IdCodice up in the tax registry, 00300). A file carrying the test-mode
 * marker (SEC-02) is refused by every live profile (`aruba`, `self`): reason `test_mode`.
 */
import { validateCodiceFiscale } from '@openfatture/domain';
import { parseXml } from './libxml.js';
import { hasTestModeMarker } from './test-mode.js';
import { childAt, el, localName, serializeXml, textAt, type XmlElement } from './xml.js';

export const ARUBA_TRANSMITTER = Object.freeze({
  country: 'IT',
  id: '01879020517',
  source_url: 'https://fatturazioneelettronica.aruba.it/apidoc/v2/docs_EN.html',
});

export type TransmissionProfile =
  | { readonly kind: 'neutral' }
  | { readonly kind: 'self'; readonly transmitter_tax_code: string; readonly progressivo_invio: string }
  | { readonly kind: 'aruba'; readonly progressivo_invio: string };

export interface TransmitterData {
  readonly country: 'IT';
  readonly id: string;
  readonly progressivo_invio: string;
}

/** XSD `String10Type` restricted to printable ASCII without spaces. */
export const PROGRESSIVO_INVIO = /^[\x21-\x7E]{1,10}$/;

export type TransmissionFailure = 'transmitter_tax_code' | 'progressivo_invio' | 'issuer_tax_code' | 'test_mode';
export class TransmissionProfileError extends Error {
  constructor(readonly reason: TransmissionFailure) {
    super(`Invalid transmission profile: ${reason}`);
    this.name = 'TransmissionProfileError';
  }
}

/** The ProgressivoInvio of the neutral profile: the last 10 letters and digits of the number (`1` if none). */
export const neutralProgressivo = (number: string) => number.replace(/[^A-Za-z0-9]/g, '').slice(-10) || '1';

/** True for a valid codice fiscale written exactly in its normal form (no spaces, upper case). */
const exactCodiceFiscale = (value: string) => {
  const check = validateCodiceFiscale(value);
  return check.valid && check.normalized === value;
};

/** The transmitter of a profile. Throws `TransmissionProfileError` on an invalid value (never emitted). */
export function transmitterFor(profile: TransmissionProfile, document: { readonly issuer_tax_code: string; readonly number: string }): TransmitterData {
  switch (profile.kind) {
    case 'neutral':
      if (!exactCodiceFiscale(document.issuer_tax_code)) throw new TransmissionProfileError('issuer_tax_code');
      return { country: 'IT', id: document.issuer_tax_code, progressivo_invio: neutralProgressivo(document.number) };
    case 'self':
      if (!exactCodiceFiscale(profile.transmitter_tax_code)) throw new TransmissionProfileError('transmitter_tax_code');
      if (!PROGRESSIVO_INVIO.test(profile.progressivo_invio)) throw new TransmissionProfileError('progressivo_invio');
      return { country: 'IT', id: profile.transmitter_tax_code, progressivo_invio: profile.progressivo_invio };
    case 'aruba':
      if (!PROGRESSIVO_INVIO.test(profile.progressivo_invio)) throw new TransmissionProfileError('progressivo_invio');
      return { country: 'IT', id: ARUBA_TRANSMITTER.id, progressivo_invio: profile.progressivo_invio };
  }
}

/** The `IdTrasmittente` and `ProgressivoInvio` elements of a transmitter. */
export const transmitterElements = (transmitter: TransmitterData): XmlElement[] => [
  el('IdTrasmittente', [el('IdPaese', transmitter.country), el('IdCodice', transmitter.id)]),
  el('ProgressivoInvio', transmitter.progressivo_invio),
];

const OWNED = new Set(['IdTrasmittente', 'ProgressivoInvio', 'ContattiTrasmittente']);

/**
 * Rewrites `DatiTrasmissione` of a FatturaPA tree for `profile`: IdTrasmittente and ProgressivoInvio are
 * replaced, ContattiTrasmittente is removed, and everything else (in the block and outside it) is kept.
 * A test-mode file (SEC-02) never gets a live profile: `TransmissionProfileError('test_mode')`.
 */
export function rewriteDatiTrasmissione(root: XmlElement, profile: TransmissionProfile): XmlElement {
  if (profile.kind !== 'neutral' && hasTestModeMarker(root)) throw new TransmissionProfileError('test_mode');
  const document = { node: root, path: `/${localName(root.name)}` };
  const issuerTaxCode = textAt(document, 'FatturaElettronicaHeader', 'CedentePrestatore', 'DatiAnagrafici', 'CodiceFiscale')
    ?? textAt(document, 'FatturaElettronicaHeader', 'CedentePrestatore', 'DatiAnagrafici', 'IdFiscaleIVA', 'IdCodice') ?? '';
  const number = textAt(childAt(document, 'FatturaElettronicaBody'), 'DatiGenerali', 'DatiGeneraliDocumento', 'Numero') ?? '';
  const transmitter = transmitterFor(profile, { issuer_tax_code: issuerTaxCode, number });
  const header = childAt(document, 'FatturaElettronicaHeader');
  const block = childAt(header, 'DatiTrasmissione');
  if (!header || !block) throw new RangeError('Not a FatturaPA document: DatiTrasmissione is missing');
  const kept = (block.node.children ?? []).filter(child => !OWNED.has(localName(child.name)));
  const rewritten: XmlElement = { ...block.node, children: [...transmitterElements(transmitter), ...kept] };
  const headerChildren = (header.node.children ?? []).map(child => (child === block.node ? rewritten : child));
  return { ...root, children: (root.children ?? []).map(child => (child === header.node ? { ...header.node, children: headerChildren } : child)) };
}

/**
 * An adapter's `prepare()`: parses the canonical bytes (hardened), rewrites DatiTrasmissione and
 * serialises again. For a canonical render every byte outside DatiTrasmissione is unchanged.
 */
export async function prepareXml(xml: string | Uint8Array, profile: TransmissionProfile): Promise<string> {
  return serializeXml(rewriteDatiTrasmissione(await parseXml(xml), profile));
}
