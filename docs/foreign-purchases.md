# Foreign purchases and self-invoice review

The purchase assistant handles one positive EUR transaction on one supplier invoice. Start with the original, its SHA-256, issue and receipt dates, supplier identity, place of establishment, operation date and net amounts. A local digest identifies a file. It cannot prove the transaction, signer's identity, business relationship or legal right to issue. Keep the original with the responsible business.

## Choose a workflow

| Independent evidence and classification | Review path |
| --- | --- |
| A non-established supplier sold services subject to Italian VAT | `services` → TD17 |
| A taxable intra-EU acquisition of goods | `intra_eu_goods` → TD18. Requires an EU supplier |
| A non-established supplier sold goods already in Italy | `goods_in_italy` → TD19, even if the supplier is in the EU |
| An adviser confirmed the purchase falls outside Italian VAT territorial scope | `services_outside_italy` or `goods_outside_italy`. Assess the whole transaction against the threshold below |
| A domestic travel commission issued by the customer for a supplier | [Separate CC mandate and evidence review](srl-commission-review.md). Keep the existing issuer until the original, mandate, parties, numbering and complete receipts reconcile |

The XML value `CC` describes the issuing role. It can occur across distinct workflows. It cannot classify an invoice by itself. Reject domestic suppliers, a user-supplied TD code or fiscal number, import customs entries, notes of variation and corrections. Refer cases involving a local establishment, special territories, customs, VAT deposits, exemptions, mixed treatments or a document already reported through SdI to the accountant. The assistant does not infer a goods movement or establish VAT liability from a country code. Use the existing process for excluded cases.

## Apply the selected rules

- For the ordinary EU cases here, the proposed document date is the receipt date. For supported non-EU suppliers use the transaction date. A January receipt can therefore put an EU integration in a later year than the original. The report shows a planning date of the 15th of the following month, without postponements. Confirm deadlines independently. See the [Agenzia guide, pages 11–16](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf#page=11) and [operating specifications, sections 3.2.1 to 3.2.3](https://agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10#page=108).
- Only for a purchase classified outside Italian VAT territorial scope, the per-transaction exclusion includes **€5,000.00**. Combine the lines before comparing. Above the limit use a zero rate with N2.2 in the supported cases. A €49 taxable service still goes for review. Sources are [D.Lgs. 127/2015, article 1(3-bis)](https://www.normattiva.it/atto/caricaDettaglioAtto?atto.codiceRedazionale=15G00143&atto.dataPubblicazioneGazzetta=2015-08-18&tipoDettaglio=vigente) and [D.Lgs. 10/2026, article 77(4)](https://def.finanze.it/DocTribFrontend/executePrintArticolo.do?articolo=Articolo+77&codiceOrdinamento=0000000000000770000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000&id=%7B404D429C-0000-C31B-ADB1-E44ECC2A8348%7D). The transaction date selects the threshold rule.
- Use explicit rates from the document-date rule pack for taxable lines. Round tax at the VAT summary level. Keep the supplier amount, calculated Italian VAT and example document total separate. For a €49.00 base at 22%, these figures are €49.00, €10.78 and €59.78. Revenue effect is zero. No posted debt, deduction, F24 amount, code or payment deadline is inferred.
- The reviewer checks supplier tax identification and, where relevant, VIES, territoriality, taxable acquisition status, any reporting already made, and the supplier regime code. An Italian VAT number alone does not establish intra-EU eligibility. For RF19 check the treatment of intra-EU goods with the accountant before choosing TD18. `RF01` and `RF18` are explicit supplier values supported for review. U-10 is a judgement call. No automatic selection is made from the buyer's regime.

## Reproduce the checks

[Review the calculation](../packages/domain/src/foreign-purchase.ts) and [the specimen renderer](../packages/fatturapa/src/self-invoice.ts). The foreign supplier goes in `CedentePrestatore`. The Italian buyer goes in `CessionarioCommittente` with a Partita IVA. The original number and date appear in `DatiFattureCollegate`. The preview always uses the test marker, a neutral transmitter, `0000000` and `TEST-AF/0`. Positive test sequence values identify simulated documents. The files are for offline checks only. Never upload them to a live channel. SdI itself does not block our marker.

```sh
npm test -w @openfatture/domain -- foreign-purchase
npm test -w @openfatture/fatturapa -- self-invoice fixtures
npm run fixtures:check -w @openfatture/fatturapa
npm run fatturapa:oracle
```

Compare [TD17](../packages/fatturapa/test/fixtures/golden/self-td17.xml), [TD18](../packages/fatturapa/test/fixtures/golden/self-td18.xml) and [TD19](../packages/fatturapa/test/fixtures/golden/self-td19.xml). Check both XSDs, local rules, original reference, supplier and buyer roles, the CC indicator and the absence of payment instructions. The application rejects a live transmission profile for a marked file. These checks do not establish tax eligibility or a production filing outcome.
