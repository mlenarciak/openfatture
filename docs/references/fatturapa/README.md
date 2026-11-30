# Offline invoice schema references

Downloaded from the official sources on 12 November 2026. `sources.json` records original-byte SHA256 checksums and lengths. The invoice XSD is the ordinary `FPR12` schema v1.2.3 linked by the FatturaPA format page on that date. The page then listed the format specification v1.4; neither version is SMTS v1.5 or the B2B process specification v1.9.1.

> [!IMPORTANT]
> **Pending switch to XSD 1.2.4 on 11 January 2027.** The vendored `Schema_VFPR12_v1.2.3.xsd` (sha256 `152944f6…8a8c`) is byte-identical to the official 1.2.3 and applies to invoices received by SdI **until 10 January 2027**. From **11 January 2027** SdI validates against **XSD 1.2.4**, published with the format specification v1.5, together with the SdI technical rules 1.8.5 and the Elenco controlli 2.1. Roadmap PR-13 vendors it; until then this folder intentionally holds only 1.2.3.

What changes with 1.2.4, and how OpenFatture will handle it:

- **1.2.4 is a strict superset of 1.2.3.** It adds the regime code `RF21` (the forfait regime of art. 86 D.Lgs. 117/2017 for Terzo Settore entities, not the forfettario regime) and changes documentation strings only. A file valid under 1.2.3 stays valid under 1.2.4. The FPA12 and FPR12 schema files are byte-identical.
- **A file cannot declare its schema version.** The root `versione` attribute carries only `FPR12`/`FPA12` and the namespace stays `…/fatture/v1.2`, so SdI validates against the schema in force on the **reception date**. OpenFatture will choose the schema and the SdI rule set by the **expected reception date** (send time plus the transport's latency allowance), re-validate at send, and never emit `RF21` before 11 January 2027 ([ADR-0014](../../adr/0014-versioned-rule-packs.md)).
- **PR-13** vendors XSD 1.2.4 (sha256 `0b238434…7b31`), the simplified-invoice schema VFSM10 1.0.3, both receipt schemas and the Elenco controlli 2.1 metadata, each with its URL, retrieval date and SHA256 in `sources.json`, and keeps 1.2.3 for regression tests.

Sources: [FatturaPA format page](https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/) (specification v1.5, XSD 1.2.4 and 1.2.3), [SdI documentation](https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/) (technical rules 1.8.4 and 1.8.5) and [Elenco controlli v2.1](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf), retrieved 29–30 November 2026.

`xmldsig-core-schema.xsd` is the unmodified W3C dependency imported by this invoice XSD and the SMTS request-envelope schema. Its copyright/license notice remains in the file and the complete referenced W3C Software Notice is provided in `W3C-SOFTWARE-LICENSE.txt`. No source schema bytes were edited to rewrite imports. The offline validator instead resolves each import against checksum-verified local files and refuses unknown dependencies.

These public technical schemas contain no credentials or taxpayer data. A successful XSD check does not verify signatures, business rules, accreditation, delegation or fiscal delivery. Use [the integration test guide](../../../apps/docs/src/content/docs/en/guides/sdi-integration-testing.md) for readiness gates and executable checks.

## In breve (IT)

Lo schema incluso nel repository è l'XSD FatturaPA 1.2.3, valido per le fatture ricevute dallo SdI **fino al 10 gennaio 2027**. Dall'**11 gennaio 2027** lo SdI valida con l'**XSD 1.2.4** (specifiche formato v1.5, regole SdI 1.8.5, Elenco controlli 2.1). La 1.2.4 aggiunge solo il codice `RF21` (enti del Terzo Settore, non il regime forfettario) e testi descrittivi, quindi un file valido con la 1.2.3 resta valido. Il file non dichiara la versione dello schema: OpenFatture sceglierà lo schema in base alla data di ricezione prevista. La PR-13 della roadmap aggiunge la 1.2.4 e mantiene la 1.2.3 per i test di regressione.
