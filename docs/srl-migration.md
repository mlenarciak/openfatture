# Moving an Italian company from Aruba to OpenFatture

Run this check before moving an annual invoice register. It compares two independent inventories, checks the company’s role on every document and suggests numbering openings for human review. The [offline tool](../scripts/migration/audit.ts) makes no network requests and requires no credentials. It never writes to the source files, a company account or a provider.

An issuer change and a provider change require separate decisions. If the retiring account also handled other companies, split its inventory by the actual fiscal parties. Keep evidence for the original issuer with that issuer. Include customer invoices, supplier invoices, credit notes and all attempts, including uncertain uploads.

For incoming supplier invoices spanning the handover window, also [compare both delivery channels with the purchase register](srl-received.md).

## Before the old service closes

1. **Identify the company.** Confirm the supplier’s VAT number, legal identity, live profile and mandate with the owner. Check the buyer VAT number for incoming documents. A shared login, delivery address or transmitter identifier cannot establish who owns an invoice.
2. **Preserve the originals.** Export both directions, including every provider status, SdI identifier, receipt, failure, original XML, signed envelope, attachment and available archive record. Keep the provider’s filenames and timestamps with the export. Verify access to the preservation service and agree on the retention handover separately before retiring access.
3. **Choose one writer per document.** Agree a freeze with operations. Include manual send buttons, regenerations, retries, batch jobs and separate credit-note and service workflows. Keep status collection available for documents already submitted. Reconcile ambiguous results with the original provider before any retry. A missing filename or a local “unsent” flag is insufficient evidence.
4. **Take independent snapshots.** Export the local register and queue, plus a final provider delta after the freeze. Account for records absent from either system, including documents deliberately outside electronic transmission. Compare control totals by direction, year, register, document type, VAT breakdown and currency. Check deferred billing, deposits, cancellations, existing credit links and multiple invoices from a single booking. Retain the source application’s payment and accounting links.
5. **Keep the data local.** Use a restricted directory outside source control. Keep credentials, names, email addresses, booking data, bank details and raw XML out of the manifest. The report still contains operational details such as numbering and dates. Treat it as private, too.

## Run the check

From the repository root with Node 22 and the workspace dependencies installed, choose either command.

```sh
node --import tsx scripts/migration/audit.ts /private/handover/manifest.json
node --import tsx scripts/migration/audit.ts /private/handover/manifest.json --xml-dir /private/handover/xml
```

The first command compares declared hashes and metadata. The second additionally checks the exact archived XML bytes of each matched pair. Place each **unaltered** plain XML file in the specified directory under its lowercase SHA-256 digest followed by `.xml`. For example, a digest starting with `2b36` needs the full 64 hex digits, then the extension. Never hash a re-rendered invoice or a file with re-encoded line endings.

The tool reads regular local files, refuses final symlinks and limits the manifest to 128 MiB and each XML to 5 MiB. It uses the project’s offline FatturaPA parser and pinned 1.2.4 schema for a structural check. It compares the supplier and buyer roles, number, date, issuer type and document type. This check neither authenticates a receipt nor certifies historical filing rules. Verify receipt provenance, legal responsibility and tax treatment separately.

## Check the restored archive against a closed month

After the register and provider check, rehearse a second import of the exact same bundles in a synthetic company. Require identical entry IDs, unchanged numbering, no outbound jobs and no newly payable purchases. Export the entire history. Give the reviewer a separately pinned root, the provider’s source files and the register from the business.

The [standalone history client](../apps/docs/public/examples/history.mjs) verifies the restored bytes without credentials. Follow the [control format](../apps/docs/src/content/docs/en/api/history.md#reconcile-a-closed-month-offline) for a single provider, company, mode and document period.

```sh
node history.mjs reconcile ./restored "$PINNED_ROOT" provider.ndjson register.ndjson
```

Keep the report and both independent inputs. Exit 1 requires a corrected input or restore. Exit 2 requires individual review even when the totals agree. Preserve the accountant’s disposition of each issue outside the immutable archive. Repeat for each provider and period, including the final delta after the freeze. A matched comparison does not change the writer, receipt status, credit eligibility or preservation coverage.

## Normalize the two exports

Use one UTF-8 JSON object per company and **invoice year**. Each array keeps its own source order. The [input schema and reconciliation logic](../scripts/migration/handover.ts) reject unknown fields and the CLI rejects duplicate JSON keys. Keep an independent mapping from array positions to the source files. This is a normalized handover format, so convert provider-specific columns locally.

The synthetic example uses the repository’s [ordinary SRL XML fixture](../packages/fatturapa/test/fixtures/golden/srl-22.xml) with its sample number changed to `1/01` for the test only. Its example VAT numbers are reserved for test data in this project.

```json
{
  "version": 1,
  "company_vat": "20150261996",
  "year": 2026,
  "numbering": "annual",
  "complete": { "register": true, "aruba": true },
  "register": [
    {
      "source": { "table": "sales", "id": "row_1" },
      "state": "issued",
      "direction": "outbound",
      "supplier_vat": "20150261996",
      "buyer_vat": "73635221994",
      "type": "TD01",
      "number": "1/01",
      "date": "2026-12-01",
      "sdi_id": "100",
      "sha256": "2b36ceaf22ca5ac747ed82d9ff4561d2558bec28c362ad023eae7aa4241a1541"
    }
  ],
  "aruba": [
    {
      "status": "Consegnata",
      "outcome": "RC",
      "direction": "outbound",
      "supplier_vat": "20150261996",
      "buyer_vat": "73635221994",
      "type": "TD01",
      "number": "1/01",
      "date": "2026-12-01",
      "sdi_id": "100",
      "sha256": "2b36ceaf22ca5ac747ed82d9ff4561d2558bec28c362ad023eae7aa4241a1541"
    }
  ]
}
```

The two completeness flags are operator attestations. Set them only after reconciling export scope, page counts, exceptions and any late arrivals. No offline comparison can discover records omitted from both sources.

| Field | How to supply it |
| --- | --- |
| `company_vat`, `supplier_vat`, `buyer_vat` | Domestic, checksum-valid VAT numbers as 11 digits. For an outbound private consumer without VAT, use `buyer_vat: null` and keep the tax code only in the original XML. |
| `numbering` | Use `annual` for independently confirmed annual resets. `continuous` blocks automatic suggestions. |
| `direction` | `outbound` means the company is the supplier. `inbound` means the company is the buyer. |
| `number`, `date`, `type` | Full fiscal number including suffix, actual issue date in YYYY-MM-DD and document type. Ordinary domestic TD01, TD02 and TD04 are supported. Missing numbers may be represented by `null` and block the report. |
| `sdi_id`, `sha256` | String of 1–12 digits without leading zeros and a lowercase 64-digit hexadecimal digest of the final XML bytes. Use `null` for missing evidence. |
| `source` on register rows | Opaque document table and immutable row ID. Keep the same `table:id` across retries, at most 128 characters so it fits the invoice creation contract. Use a lowercase table name with digits or underscores and an alphanumeric ID allowing dashes and underscores. Two invoices from one order need distinct document IDs. |
| `state` on register rows | Use `issued` for an outgoing registered document, `recorded` for a booked purchase. `pending`, `draft`, `manual`, `rejected` and `unknown` require review. |
| `status`, `outcome` on Aruba rows | Preserve the provider status separately from the independently checked SdI outcome. Use the table below. Preserve unsupported native values in the restricted original export and label them `unknown` here. |

The default row declares a single, unsigned, domestic FPR12 XML body in EUR issued by the supplier. If a third party issued it, set `emitter` to `TZ` on both sides. Flag exceptions explicitly. `container` accepts `xml`, `signed_xml`, `p7m`, `zip` or `unknown`. `format` accepts `FPR12`, `FPA12`, `FSM10` or `unknown`. `emitter` accepts `supplier`, `TZ`, `CC` or `unknown`. `body_count` is a positive integer. Signed archives, embedded XML signatures, multiple bodies, PA and simplified documents, self-billing, foreign parties and unsupported document types require separate handling. Preserve the intact original and route it for review. Do not remove signatures or silently select the first document from a batch.

| Status | Evidence | Treatment |
| --- | --- | --- |
| `Consegnata` | `RC` | Delivered |
| `Non consegnata` or `Recapito impossibile` | Confirmed final `MC` | Missed delivery. Preserve the outcome and separately follow up with the customer. |
| `received` | `received` | Normalized inbound marker after confirming the buyer, provider file and receipt evidence. The local purchase must be recorded. |
| `Presa in carico`, `Inviata`, `Errore elaborazione`, `Scartata`, `Rifiutata`, `Accettata`, `Decorrenza termini` or `unknown` | Preserve `NS` for rejection, `unknown` for unresolved evidence | Hold for original-channel review. A later receipt cannot silently replace a previous attempt. |

## Read the result and decide

The process writes one JSON report to stdout. Exit 2 means invalid input or arguments. Exit 1 means `blocked`, with no openings for any series. Inspect `by_reason` for all counts and `issues` for the first 100 blockers. The register and Aruba row references are one-based. Resolve the cause against the preserved originals and rerun from complete snapshots. There is no force, resend or apply option.

Exit 0 means no blockers were found within this comparison. Check `evidence` to distinguish `declared_hashes` from `local_xml`. A prior year reports `history_only` with no openings. For the current year, `review` includes candidate `numbering_series` for sales only. The tool uses the Europe/Rome calendar. The sample, when audited in December 2026 on or after the issue date, suggests the following.

```json
{
  "code": "01",
  "year": 2026,
  "next_invoice_number": 2,
  "last_date": "2026-12-01",
  "format": "{seq}/{code}"
}
```

- A candidate requires an unbroken run from 1, nondecreasing dates, a unique code and one unambiguous pair for every row. The series keeps leading zeros. Padded sequences, year-like suffixes, the default `FV` series, bare sequences and custom layouts need separate review. A repeated supplier number across different suppliers is allowed for purchases. Supplier numbers never advance a sales register.
- For a transfer to an unused OpenFatture register, use the [reviewed handover](../apps/docs/src/content/docs/en/api/numbering-openings.md). The separate local command `scripts/migration/prepare-openings.ts` requires complete local XML comparison and produces a private, company-bound report. It has no network or activation path. Only its explicit `--plain-fv` flag allows an unsuffixed annual integer sequence for FV. The ordinary audit remains conservative.
- Confirm each opening against the legal register and the destination’s existing numbers. The candidate is shaped for `POST /v1/numbering_series` on releases supporting annual series. Review the optional `not_before` boundary with the operator. The tool never invents a cutover date. A new year starts from its own reviewed register, without carrying forward a prior annual counter.
- Confirm a test workflow under an isolated company, including duplicate retries, credit references, correction of a rejection, receipt downloads and supplier access. Enable a single production writer only after the [channel and company checks](../infra/SDI-PRODUCTION.md#company-activation) and explicit owner approval. Change the receiving address separately after the buyer binding and monitoring are verified.
- Keep old submissions on the original channel through their last outcome. If a rollback is necessary, pause new submissions, inventory both systems again and agree on the single writer before resuming. Never replay a file solely because it is missing from the new inbox.
