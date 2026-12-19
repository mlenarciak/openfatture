# Offline invoice schema references

Downloaded from the official sources on 12 November 2026. `sources.json` records original-byte SHA256 checksums and lengths. The invoice XSD is the ordinary `FPR12` schema v1.2.3 linked by the FatturaPA format page on that date. The page then listed the format specification v1.4; neither version is SMTS v1.5 or the B2B process specification v1.9.1.

> [!IMPORTANT]
> **The change takes effect on 11 January 2027.** Through 10 January, SdI uses XSD 1.2.3 for ordinary and PA invoices and 1.0.2 for simplified invoices. From 11 January the versions are 1.2.4 and 1.0.3, with format 1.5, SdI 1.8.5 and Elenco controlli 2.1. The [canonical manifest](../../../packages/fatturapa/references/sources.json) records the source files, digests and reception dates.

This folder keeps the 1.2.3 schema and the W3C signature schema it imports, unchanged, for the SdI preflight's `invoice` profile, the legacy exporter tests and the code-list generator of `packages/domain`. The canonical set is [`packages/fatturapa/references`](../../../packages/fatturapa/README.md#vendored-references): its 1.2.3 and signature-schema copies have the same sha256 as the ones here, and `tests/integration/test_fatturapa_oracle.py` checks that the bytes are identical.

What changes with 1.2.4, and how OpenFatture handles it:

- **1.2.4 is a strict superset of 1.2.3.** It adds the regime code `RF21` (the forfait regime of art. 86 D.Lgs. 117/2017 for Terzo Settore entities, not the forfettario regime) and changes documentation strings only. A file valid under 1.2.3 stays valid under 1.2.4. The FPA12 and FPR12 schema files are byte-identical.
- **The XML specifies the format.** The namespace stays `…/fatture/v1.2` for `FPR12` and `FPA12`. [Schema selection](../../../packages/fatturapa/README.md#schema-selection-arch-10) covers every possible reception day. When the channel window includes both periods, a file has to pass both revisions for its format.
- `npm run fatturapa:oracle` checks fixture verdicts with lxml. `npm run test:integration` compares all declarations after removing documentation, version numbers and the RF21 addition. The simplified schema also removed an unused type, `Art73Type`. The test verifies that the old schema has no references to it.

Sources: [FatturaPA format page](https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/) (specification v1.5, XSD 1.2.4 and 1.2.3), [SdI documentation](https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/) (technical rules 1.8.4 and 1.8.5) and [Elenco controlli v2.1](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf), retrieved 29–30 November 2026. The 1.2.3, 1.2.4, VFSM10 1.0.3 and both receipt schemas were downloaded again on 30 November 2026 and matched the research checksums.

`xmldsig-core-schema.xsd` is the unmodified W3C dependency imported by this invoice XSD and the SMTS request-envelope schema. Its copyright/license notice remains in the file and the complete referenced W3C Software Notice is provided in `W3C-SOFTWARE-LICENSE.txt`. No source schema bytes were edited to rewrite imports. The offline validator instead resolves each import against checksum-verified local files and refuses unknown dependencies.

These public technical schemas contain no credentials or taxpayer data. A successful XSD check does not verify signatures, business rules, accreditation, delegation or fiscal delivery. Use [the integration test guide](../../../apps/docs/src/content/docs/en/guides/sdi-integration-testing.md) for readiness gates and executable checks.

## In breve (IT)

Lo schema in questa cartella è l'XSD FatturaPA 1.2.3, valido per le fatture ricevute dallo SdI **fino al 10 gennaio 2027**. Dall'**11 gennaio 2027** lo SdI valida con l'**XSD 1.2.4** (specifiche formato v1.5, regole SdI 1.8.5, Elenco controlli 2.1). La 1.2.4 aggiunge solo il codice `RF21` (enti del Terzo Settore, non il regime forfettario) e testi descrittivi, quindi un file valido con la 1.2.3 resta valido. Il file non dichiara la versione dello schema: OpenFatture sceglie lo schema in base alla data di ricezione prevista e ripete la validazione all'invio.

Per il formato semplificato VFSM10 si passa dalla 1.0.2 alla 1.0.3 nella stessa data. Il [catalogo degli schemi](../../../packages/fatturapa/references/sources.json) riporta i file, le impronte SHA-256 e le date di ricezione. Se il periodo di ricezione comprende entrambe le versioni, il file deve superare entrambe le verifiche. `npm run test:integration` controlla la compatibilità delle dichiarazioni XML e `npm run fatturapa:oracle` valida i file di esempio con lxml.
