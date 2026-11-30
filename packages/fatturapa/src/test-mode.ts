/**
 * The test-mode marker (SEC-02, ADR-0005, plan §2.1): a test render carries, as its first `Causale`, the text
 * "DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI".
 *
 * What the marker guarantees, and what it does not:
 * - it is **visible**: whoever opens the file (or the AdE rendering of it) reads that it is a test document;
 * - it is **machine-checked inside OpenFatture**: `prepareXml()` refuses to apply a live transmission profile
 *   (`aruba`, `self`) to a marked file, and the live send's last-line invariant (plan §3.4, PR-35) refuses a
 *   marked file;
 * - it is **not** an SdI check. `Causale` is free text, so SdI would accept a marked file that someone uploads
 *   by hand outside OpenFatture. The marker labels a test file; it does not make it invalid.
 *
 * `hasTestModeMarker` matches every marker text OpenFatture has ever written (`TEST_MODE_MARKERS`, frozen), as a
 * prefix of a `Causale`, so a later copy change can never let an older test file through the live check.
 */
import { localName, type XmlElement } from './xml.js';

/** The test-mode Causale marker, as ADR-0005 and plan §2.1 fix it (BasicLatin, under 200 characters). */
export const TEST_MODE_CAUSALE = 'DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI';

/** Every marker text ever written, the current one first. Never remove an entry: only append. */
export const TEST_MODE_MARKERS: readonly string[] = Object.freeze([
  TEST_MODE_CAUSALE,
  // A pre-merge wording of PR-13; no released file carries it, but matching it costs nothing.
  'TEST - documento di prova generato da OpenFatture in modalità test',
]);

const isMarker = (text: string | undefined) => text !== undefined && TEST_MODE_MARKERS.some(marker => text.trimStart().startsWith(marker));

/** True when a document carries a test-mode Causale marker (for `prepareXml` and the last-line invariant of a live send). */
export function hasTestModeMarker(root: XmlElement): boolean {
  const visit = (node: XmlElement): boolean => (localName(node.name) === 'Causale' && isMarker(node.text)) || (node.children ?? []).some(visit);
  return visit(root);
}
