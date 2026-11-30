# @openfatture/fatturapa

[Italiano](README.it.md)

FatturaPA rendering and SdI-equivalent validation, in Node and in the browser (PR-13). The package turns a derived invoice of `@openfatture/domain` into an `FPR12` file, and checks any FatturaPA file the way the Sistema di Interscambio (SdI) does before it is sent: the schema (L0), the content checks that need no Agenzia delle Entrate database (L1) and the identifier checksums (L2). Fiscal advisories (L3) stay in `@openfatture/domain` (`derive`, `validateL3`).

Nothing here sends anything. There are no network calls, and the WebAssembly validator has no network code.

## Modules

| Module | What it does |
| --- | --- |
| `render.ts` | `renderInvoice({ invoice, issuer, number, mode, transmission })`: the derived invoice, the issuer's fiscal profile and the allocated number become FPR12. It returns the XML, the element tree, the sanitiser's changes (for the preview) and warnings, or errors with pointers. |
| `xml.ts` | The element model and the safe writer. The writer refuses invalid names and characters instead of emitting them, and the same model always gives the same bytes. |
| `validate-xsd.ts` | L0: libxml2 compiled to WebAssembly (`libxml2-wasm`, pinned to an exact version), loaded on the first call. |
| `validate-l1.ts` | L1 and L2: 48 SdI error codes, with the SdI code as the rule ID. |
| `validate.ts` | `validateInvoiceXml(xml, { schemas, ...context })`: L0 for each selected schema, then L1 and L2, on one parse. |
| `schema-select.ts` | `selectSchema({ send_date, adapter, rules })`: the XSD and SdI rule set by **expected reception date** (ARCH-10). |
| `transmission-profile.ts` | The `DatiTrasmissione` of each adapter, and `prepareXml()`, the rewrite an adapter's `prepare()` uses. |
| `filename.ts` | File-name rules (00001), and the random 5-character allocator with an optional first character (FISC-11). |
| `references.ts` | The vendored schemas and their checksum manifest, `references/sources.json`. |
| `rules.ts` | The SdI rule catalogue, exported as `catalogue/sdi-rules.json` for the docs. |

## Rendering

```ts
import { derive, rulePackFor, todayInRome } from '@openfatture/domain';
import { renderInvoice, selectSchema, validateInvoiceXml } from '@openfatture/fatturapa';

const today = todayInRome();
const { invoice } = derive(input, { profile, customer, rules: rulePackFor(today), today });
const result = renderInvoice({ invoice: invoice!, issuer: profile, number: 'FV-12/2026', mode: 'live' });
if (!result.ok) throw result.errors; // each error: code, IT/EN message, pointer (invoice or issuer) and FatturaPA path

const selection = selectSchema({ send_date: today, adapter: 'aruba', rules: rulePackFor(today) });
const report = await validateInvoiceXml(result.xml, { schemas: selection.validate_with, reception_date: selection.expected_reception_date });
```

- The root is `p:FatturaElettronica`, namespace `…/fatture/v1.2`, `versione="FPR12"` and `SistemaEmittente="OPENFATT"`. FPA12 (public administration) is not rendered in v1.
- **Never emitted invalid.** Every text goes through the domain sanitiser for its element. Typographic quotes, `€` and dashes are projected to Latin-1 (`’` becomes `'`, `€` becomes `EUR`, `–` becomes `-`). When the sanitiser cannot make a text fit (too long, empty, or letters with no Latin form), the result is an **error with a pointer**, and nothing is rendered. The same applies to an identifier, number or amount that does not fit its XSD type. Text is never truncated here.
- **Test mode** (SEC-02): the first `Causale` is `TEST_MODE_CAUSALE`, so a test file cannot pass for a real one. `hasTestModeMarker(tree)` lets the live send check that a file never carries it.
- The renderer refuses a `paper_health` document (outside SdI), a public-administration customer and any `fatturapa_overrides` block (see below).
- `ContattiTrasmittente` is never written.

Choices the schema leaves open, made here and documented:

- The document-level `altri_dati_gestionali` go on line 1. AltriDatiGestionali exists only on lines.
- An item code becomes `CodiceArticolo` with `CodiceTipo` `INTERNO`.
- A payment with a method and no terms is `TP02` (pagamento completo), because it has a single instalment for the whole amount. A payment with no method leaves `DatiPagamento` out, with the warning `render.payment_omitted`.

## Transmission profiles

`DatiTrasmissione` belongs to the adapter (plan §4.2.1).

| Profile | IdTrasmittente | ProgressivoInvio |
| --- | --- | --- |
| `neutral` (the canonical artifact) | the issuer's codice fiscale | the letters and digits of the number, at most 10 |
| `self` (manual upload, PEC) | the transmitter's codice fiscale | given by the adapter |
| `aruba` | `IT01879020517` (Aruba PEC S.p.A.); any other ID or contact is error 0094 | given by the adapter, unique, at most 10 characters |

`prepareXml(canonical, profile)` parses the canonical bytes, replaces `IdTrasmittente` and `ProgressivoInvio`, removes any `ContattiTrasmittente`, and keeps every other byte.

## Schema selection (ARCH-10)

A FatturaPA file cannot declare its schema version. SdI validates it against the schema in force on the day SdI **receives** it. `selectSchema` adds the adapter's latency allowance from the rule pack (Aruba 2 days, PEC 1, manual and sandbox 0) to the send date. It returns the SdI rule set and the XSD for that expected reception date. A document finalized on 2027-01-09 and sent through Aruba is expected on 2027-01-11, so it is validated against XSD 1.2.4. `validate_with` also lists any version the adapter still declares: Aruba stays on 1.2.3 until it confirms 1.2.4. `needsRevalidation(atFinalize, atSend)` tells the send path when to validate again. OpenFatture never emits RF21, so its files pass both schemas.

## Validation layers and the rule catalogue

| Layer | Codes |
| --- | --- |
| L0, file and schema | 00001, 00002 (from the caller's own registry), 00003, 00200 (with line, column and FatturaPA path), 00201 (more than 50 format errors) |
| L1, SdI content checks | 00313, 00330, 00400, 00401, 00403, 00404 (own registry), 00409, 00411, 00413–00415, 00417–00425, 00427–00430, 00437, 00438, 00443–00445, 00460 (FSM10), 00471–00476 |
| L2, checksums | 00300–00306: SdI also looks the identifiers up in the tax registry, which OpenFatture cannot do |

- The arithmetic rules follow the algorithms and tolerances of the Elenco controlli 2.1. 00423 and 00421 pass when the difference from the exact value is under 0.01, and 00422 when it is under 1.00 per VAT rate. They compare against the unrounded value, in BigInt fixed point. The renderer itself **generates with zero tolerance**.
- 00471 uses the broader document-type list of Allegato A 1.10. When the file gives only the customer's codice fiscale, the check compares what the file says. SdI would look up the VAT number in the tax registry.
- Each issue carries the IT/EN description and fix of its rule, the FatturaPA path (for example `/FatturaElettronica/FatturaElettronicaBody[1]/DatiBeniServizi/DettaglioLinee[3]/PrezzoTotale`) and the primary source.
- `catalogue/sdi-rules.json` is generated from `src/rules.ts` (`npm run catalogue:gen -w @openfatture/fatturapa`). It feeds the docs pages, one per rejection code (PR-60). A unit test fails when the catalogue drifts.

## Vendored references

`references/` holds the official bytes of XSD FPR12/FPA12 1.2.3 and 1.2.4, VFSM10 1.0.3, the receipt schemas MessaggiTypes 1.1 (PA) and MessaggiFatturaTypes 1.0 (B2B), and the W3C signature schema they import. `sources.json` records each file's URL, retrieval date, length and sha256. It also pins the Elenco controlli 2.0 and 2.1, Allegato A 1.10 and the SdI specifications 1.8.4 and 1.8.5 as metadata. A file whose length or sha256 differs is refused at run time, in the tests and by `scripts/sdi-preflight.py`. Schema imports resolve only to these files, and there is no network fallback. `docs/references/fatturapa` keeps byte-identical copies of 1.2.3 and the signature schema for the SdI preflight and the code-list generator.

In a bundle that moves the files, set where they are read from with `setReferenceLoader()`. The default reads them next to the module: `node:fs` for a `file:` URL, `fetch` in the browser.

## Fixtures and the CI oracle

`npm run fixtures:gen -w @openfatture/fatturapa` writes `test/fixtures/`:

- `golden/`: every PR-09 golden case that derives without errors (forfettario 1,500 euro with each U-19, U-03, U-02 and U-06 variant, the stamp-duty threshold cases, the negative line, the 2027 wording, the SRL at 22%, the credit note), plus the foreign, private, PEC, mixed-rate, test-mode and Aruba shapes;
- `l1/`: one hand-made bad file per covered code, each a golden file plus one mutation;
- `schema/`: RF21 (valid only under 1.2.4) and the raw probe text of the repository review (`L’Officina`, `€`, an en dash, a 64-character street, an 81-character name), which the XSD rejects and the renderer sanitises or refuses;
- `manifest.json`: the **declared** verdict of each schema and the SdI codes each file must raise.

The unit tests check the WebAssembly validator and L1 against the manifest. `npm run fatturapa:oracle` (CI) and `tests/integration/test_fatturapa_oracle.py` check Python lxml against the same manifest, so the two engines must agree on every fixture. A property test (fast-check) renders random valid forfettario and SRL invoices, negative lines included, and requires each one to be valid under both XSDs and clean under L1.

## Security

- No DOCTYPE, no entities, no network: a DOCTYPE is refused before parsing (UTF-16 included), and the parser runs with `NONET` and `NO_XXE`.
- Files above 5 MB (the SdI limit) are refused (00003).
- Comments and processing instructions are ignored when a document becomes an element tree.
- The WebAssembly module is about 1 MB (under the 2 MB target), and it loads only when a parse or a validation first runs.

## Not yet here

- `fatturapa_overrides` blocks (`DatiDDT`, `Allegati`, …) are refused by `derive()` and by the renderer until each block is typed by its XSD fragment.
- The parser of received invoices, p7m and XAdES unwrapping and receipts arrive with PR-23, inside the fatturapa worker (PR-20).
