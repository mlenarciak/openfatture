# @openfatture/fatturapa

[Italiano](README.it.md)

FatturaPA rendering and SdI-equivalent validation, in Node and in the browser (PR-13). The package turns a derived invoice of `@openfatture/domain` into an `FPR12` file, and checks any FatturaPA file the way the Sistema di Interscambio (SdI) does before it is sent: the schema (L0), the content checks that need no Agenzia delle Entrate database (L1) and the identifier checksums (L2). Fiscal advisories (L3) stay in `@openfatture/domain` (`derive`, `validateL3`).

Nothing here sends anything. There are no network calls, and the WebAssembly validator has no network code.

## Modules

| Module | What it does |
| --- | --- |
| `render.ts` | `renderInvoice({ invoice, issuer, number, mode, transmission })`: the derived invoice, the issuer's fiscal profile and the allocated number become FPR12. It returns the XML, the element tree, the JSON pointer of every element (`pointers`), the sanitiser's changes (for the preview) and warnings, or errors with pointers. |
| `test-mode.ts` | The test-mode marker (SEC-02): `TEST_MODE_CAUSALE` and `hasTestModeMarker(tree)`. |
| `xml.ts` | The element model and the safe writer. The writer refuses invalid names and characters instead of emitting them, and the same model always gives the same bytes. |
| `validate-xsd.ts` | L0: libxml2 compiled to WebAssembly (`libxml2-wasm`, pinned to an exact version), loaded on the first call. |
| `validate-l1.ts` | L1 and L2, with the SdI code as the rule ID. With L0 (`validate-xsd.ts`), the package's validators cover 48 SdI codes. |
| `validate.ts` | `validateInvoiceXml(xml, { schemas, ...context })`: L0 for each selected schema, then L1 and L2, on one parse. |
| `schema-select.ts` | `selectSchema({ send_date, adapter, rules })`: the XSD and SdI rule set by **expected reception date** (ARCH-10). |
| `transmission-profile.ts` | The `DatiTrasmissione` of each adapter, and `prepareXml()`, the rewrite an adapter's `prepare()` uses. |
| `filename.ts` | File-name rules (00001), and the random 5-character allocator with an optional first character (FISC-11). |
| `references.ts` | The vendored schemas and their checksum manifest, `references/sources.json`. |
| `rules.ts` | The SdI rule catalogue, exported as `catalogue/sdi-rules.json` for the docs. |
| `sdi-codes.ts` | Every SdI error code with SdI's own Italian description (Elenco controlli 2.1, or Allegato A 1.10 where only it lists the code), a plain-language summary and a hint in IT and EN, the registry and signature codes included: what a rejection's `Descrizione` says. The sandbox (`@openfatture/providers`) answers with these codes only. |

## Rendering

```ts
import { derive, rulePackFor, todayInRome } from '@openfatture/domain';
import { renderInvoice, selectSchema, validateInvoiceXml } from '@openfatture/fatturapa';

const today = todayInRome();
const { invoice } = derive(input, { profile, customer, rules: rulePackFor(today), today });
const result = renderInvoice({ invoice: invoice!, issuer: profile, number: 'FV-12/2026', mode: 'live' });
if (!result.ok) throw result.errors; // each error: code, IT/EN message, pointer (invoice or issuer) and FatturaPA path

const selection = selectSchema({ send_date: today, adapter: 'aruba', rules: rulePackFor(today) });
const report = await validateInvoiceXml(result.xml, { schemas: selection.validate_with, reception_date: selection.expected_reception_date, pointers: result.pointers });
```

- The root is `p:FatturaElettronica`, namespace `…/fatture/v1.2`, `versione="FPR12"` and `SistemaEmittente="OPENFATT"`. FPA12 (public administration) is not rendered in v1.
- **Never emitted invalid.** Every text goes through the domain sanitiser for its element. Typographic quotes, `€` and dashes are projected to Latin-1 (`’` becomes `'`, `€` becomes `EUR`, `–` becomes `-`). When the sanitiser cannot make a text fit (too long, empty, or letters with no Latin form), the result is an **error with a pointer**, and nothing is rendered. The same applies to an identifier, number or amount that does not fit its XSD type: a code gets its field's own message (`invalid_postal_code`, `invalid_tax_code`, …). Text is never truncated here, and an error never echoes the rejected value.
- **Test mode** (SEC-02, ADR-0005): unless the mode is exactly `live`, the first `Causale` is `TEST_MODE_CAUSALE`, "DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI"; any mode other than `test` or `live` is refused. What the marker guarantees: anyone who opens the file reads that it is a test document, `prepareXml` refuses to give a marked file the `aruba` or `self` transmitter, and `hasTestModeMarker(tree)` lets the live send refuse it. What it does not guarantee: `Causale` is free text, so SdI itself would accept a marked file that someone uploads by hand outside OpenFatture.
- The renderer refuses a `paper_health` document (outside SdI), a public-administration customer and any `fatturapa_overrides` block (see below).
- `ContattiTrasmittente` is never written.

Choices the schema leaves open, made here and documented:

- The document-level `altri_dati_gestionali` go on line 1, because AltriDatiGestionali exists only on lines. The line-specific types go where SdI reads them: `INTENTO` (declaration of intent) on every N3.5 line and `INVCONT` on every N2.1 line (Elenco controlli 2.1, 00477). Without such a line they are refused (`render.altri_dati_line_specific`), never put on the wrong line.
- An item code becomes `CodiceArticolo` with `CodiceTipo` `INTERNO`.
- A payment with a method and no terms is `TP02` (pagamento completo), because it has a single instalment for the whole amount. A payment with no method leaves `DatiPagamento` out, with the warning `render.payment_omitted`.

## Transmission profiles

`DatiTrasmissione` belongs to the adapter (plan §4.2.1).

| Profile | IdTrasmittente | ProgressivoInvio |
| --- | --- | --- |
| `neutral` (the canonical artifact) | the issuer's codice fiscale | the letters and digits of the number, at most 10 |
| `self` (manual upload, PEC) | the transmitter's codice fiscale | given by the adapter |
| `aruba` | `IT01879020517` (Aruba PEC S.p.A.); any other ID or contact is error 0094 | given by the adapter, unique, at most 10 characters |

`prepareXml(canonical, profile)` parses the canonical bytes, replaces `IdTrasmittente` and `ProgressivoInvio`, removes any `ContattiTrasmittente`, and keeps every other byte. A codice fiscale is written exactly as given: one with spaces or lower-case letters is refused (`TransmissionProfileError`), never normalised. A test-mode file never gets the `aruba` or `self` profile (reason `test_mode`).

## Schema selection (ARCH-10)

The XML declares the format (`FPR12`, `FPA12` or `FSM10`). SdI applies the XSD in force when it receives the file in Italy. `selectSchema` returns the ordinary XSD and SdI rule set at the end of the adapter's reception window. `selectInvoiceSchemas` checks which schemas apply to the requested format on every day in that window. It also includes any ordinary schema required by the adapter for FPR12.

For example, the two days allowed for Aruba can move a 9 January 2027 handoff past the 11 January switch. Ordinary XML must pass both 1.2.3 and 1.2.4. The simplified validator checks 1.0.2 and 1.0.3. Aruba's declared ordinary version stays at 1.2.3 until confirmed. The direct channel uses the handoff day for dispatch and the original time of arrival for incoming files. `needsRevalidation(atFinalize, atSend)` compares two ordinary schema selections.

## Validation layers and the rule catalogue

| Layer | Codes |
| --- | --- |
| L0, file and schema | 00001, 00002 (from the caller's own registry), 00003, 00200 (with line, column and FatturaPA path), 00201 (more than 50 format errors) |
| L1, SdI content checks | 00313, 00330, 00400, 00401, 00403, 00404 (own registry), 00409, 00411, 00413–00415, 00417–00425, 00427–00430, 00437, 00438, 00443–00445, 00460 (FSM10), 00471–00476 |
| L2, checksums | 00300–00306: SdI also looks the identifiers up in the tax registry, which OpenFatture cannot do |

- The arithmetic rules follow the algorithms and tolerances of the Elenco controlli 2.1. 00423 and 00421 pass when the difference from the exact value is under 0.01, and 00422 when it is under 1.00 per VAT rate. They compare against the unrounded value, in BigInt fixed point. The renderer itself **generates with zero tolerance**.
- 00471 uses the broader document-type list of Allegato A 1.10. When the file gives only the customer's codice fiscale, the check compares what the file says. SdI would look up the VAT number in the tax registry.
- 00404 and 00409 follow Allegato A 1.10 and the Elenco controlli 2.1: the key is the customer's for SoggettoEmittente CC and for TD16–TD20, TD22, TD23, TD28 and TD29; a credit note (TD04, or TD08 in a simplified invoice) collides only with its own type; two documents are compared by date only when both have Art73 = SI.
- L2 checks each identifier as written: a valid number with spaces or lower-case letters fails, because SdI looks up the literal value.
- A schema error never causes a second, arithmetic one: L1 skips what it cannot read. Every L1 check is linear in the size of the file.
- Each issue (`ValidationIssue`) carries `code` (the SdI code, equal to `sdi_code`), the IT/EN `message` and `hint` of its rule, the `fatturapa_path` (for example `/FatturaElettronica/FatturaElettronicaBody[1]/DatiBeniServizi/DettaglioLinee[3]/PrezzoTotale`, the same form from L0, L1 and the renderer) and the primary source. A schema error also has a `detail` in IT and EN (`XSD_REASONS`: format, length, allowed values, type, missing or extra element) and, in `params.detail_raw`, libxml2's English message with every value removed. With the renderer's `pointers`, each issue also gets the JSON `pointer` of the invoice or profile field. File-level issues (00001–00003, a file that cannot be read) have no path, and no issue echoes a value of the document.
- `catalogue/sdi-rules.json` is generated from `src/rules.ts` (`npm run catalogue:gen -w @openfatture/fatturapa`). It feeds the docs pages, one per rejection code (PR-60). A unit test fails when the catalogue drifts. Its `fatturapa_paths` are patterns: relative to the root element, without indexes. Tolerances are given in IT and EN.

## Vendored references

`references/` holds the official bytes of XSD FPR12/FPA12 1.2.3 and 1.2.4, VFSM10 1.0.2 and 1.0.3, the receipt schemas MessaggiTypes 1.1 (PA) and MessaggiFatturaTypes 1.0 (B2B), and the W3C signature schema they import. `sources.json` records each file's URL, retrieval date, length and sha256. The `pa_url` for each ordinary schema identifies the byte-identical FPA12 download. The validator reads the format from the XML root and cites the matching publication on schema errors. It also pins FatturaPA format 1.4 and 1.5, Elenco controlli 2.0 and 2.1, Allegato A 1.9.1 and 1.10 and the SdI specifications 1.8.4 and 1.8.5 as metadata. A file whose length or sha256 differs is refused at run time, in the tests and by `scripts/sdi-preflight.py`. Schema imports resolve only to these files, and there is no network fallback. `docs/references/fatturapa` keeps byte-identical copies of 1.2.3 and the signature schema for the SdI preflight and the code-list generator.

In a bundle that moves the files, set where they are read from with `setReferenceLoader()`. The default reads them next to the module: `node:fs` for a `file:` URL, `fetch` in the browser.

## Fixtures and the CI oracle

`npm run fixtures:gen -w @openfatture/fatturapa` writes `test/fixtures/`:

- `golden/`: every PR-09 golden case that derives without errors (forfettario 1,500 euro with each U-19, U-03, U-02 and U-06 variant, the stamp-duty threshold cases, the negative line, the 2027 wording, the SRL at 22%, the credit note), plus the foreign, private, PEC, mixed-rate, declaration-of-intent (INTENTO on the N3.5 line), test-mode and Aruba shapes;
- `l1/`: one hand-made bad file per covered code, each a golden file plus one mutation;
- `fsm/` covers simplified invoices across both revisions. `rf21.xml` first passes the schema check with 1.0.3.
- `schema/`: RF21 (valid only under 1.2.4) and the raw probe text of the repository review (`L’Officina`, `€`, an en dash, a 64-character street, an 81-character name), which the XSD rejects and the renderer sanitises or refuses;
- `manifest.json`: the **declared** verdict of each schema and the SdI codes each file must raise.

The unit tests check the WebAssembly validator and L1 against the manifest. `npm run fatturapa:oracle` (CI) and `tests/integration/test_fatturapa_oracle.py` check Python lxml against the same manifest, so the two engines must agree on every fixture. The oracle fails when lxml is missing, because an oracle that checked nothing must never pass. A property test (fast-check) renders random valid forfettario and SRL invoices, negative lines included, for a business or a private customer, in test or live mode, and requires each one to be valid under both XSDs and clean under L1.

## Security

- No DOCTYPE, no entities, no network: a DOCTYPE is refused before parsing (UTF-16 included), and the parser runs with `NONET` and `NO_XXE`.
- Files above 5 MB (the SdI limit) are refused (00003). L1 runs in linear time, also over content the schema check skipped after its first error.
- Comments and processing instructions are ignored when a document becomes an element tree.
- The WebAssembly module is about 1 MB (under the 2 MB target), and it loads only when a parse or a validation first runs.

## Not yet here

- `fatturapa_overrides` blocks (`DatiDDT`, `Allegati`, …) are refused by `derive()` and by the renderer until each block is typed by its XSD fragment.
- The parser of received invoices, p7m and XAdES unwrapping and receipts arrive with PR-23, inside the fatturapa worker (PR-20).
