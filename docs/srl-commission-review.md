# Review archived travel commissions issued by the customer

Use [reviewCommissions](../scripts/migration/commission.ts) to reconcile existing domestic FPR12 files that declare `SoggettoEmittente=CC`. Keep these records separate from supplier-issued sales, ordinary purchases and any future correction workflow. A travel commission can also be a normal sale. Its description, account, series and the provider login alone do not establish the issuing role.

**Every result blocks dispatch and import.** The offline module reads supplied records and bytes in memory. It has no provider or OpenFatture client, credentials, signing key, numbering operation or database writes. It returns counts or the first blocking reason, never an XML document, customer details or a reusable invoice draft.

## Rehearse locally

With the repository dependencies installed and Node.js 22, run the synthetic fixtures from the repository root.

```sh
node --import tsx scripts/test/commission.test.ts
```

The [fixture builder](../scripts/test/commission-fixtures.ts) creates synthetic parties, invoices, evidence and B2B receipts. The tests validate ordinary XML against both pinned FatturaPA schemas. They also show that schema-valid documents can have incorrect roles, amounts or delivery evidence. The test verifier only produces `fixture_only`. The archive entry point rejects the synthetic identities.

## Prepare independent evidence

Keep the files and approvals in a restricted working area outside Git. Separate the operator who extracts the records from the reviewer who checks them against the company register, underlying agreements and independent archive. Use the [versioned input contracts](../scripts/migration/commission-model.ts). Preserve original encodings and whitespace when measuring byte lengths and SHA-256 digests.

| Input | Evidence to collect |
| --- | --- |
| `CommissionBatch` | One approved account, company, historical source, live mode, customer VAT number and calendar year. Record distinct operator IDs, UTC review time, expected case count and the company's full numbers already occupied outside this batch. |
| `CommissionCase.review` | An independently reviewed register row for the travel commission. Include source record ID, both parties, exact full number and series, date, supplier regime, every VAT summary, total, stamp treatment, historical routing, SdI ID, receipt observation time and all expected file digests and lengths. |
| `role_evidence` | Original bytes of the supporting document for this counterparty. The reviewer records the two VAT numbers, purpose and effective dates. The tool checks the bytes and these assertions. A human must establish the actual terms, signatories, authority and any revocation. |
| `provider` | Delivery metadata from the old provider, normalized once with `encodeCommissionDelivery` before approval. Preserve both the source export and these exact normalized bytes. This record independently includes scope, parties' VAT numbers, issuing role, source key, file references, body count, SdI ID and UTC receipt time. |
| `invoice` | The exact XML transmitted, including its original file name in the approved records. A PDF or regenerated copy cannot substitute for these bytes. |
| `receipt` | The exact B2B XML receipt for the same file. Pin its type, name, length and digest. Obtain the time it was first observed from independent custody records. |

Use approved register and control objects from a separate trusted channel. Reconstructing those objects from the XML under test would defeat the cross-check. The module cannot authenticate the reviewers, establish the completeness of an export or verify the source of the supplied records. Keep an external record of the review and the input versions.

## Compare the roles and transport evidence

| XML field | Expected value |
| --- | --- |
| `CedentePrestatore` | The domestic supplier, with the reviewed VAT number, tax code where present, name and supplier regime. |
| `CessionarioCommittente` | The issuing company. Its VAT number must match the independent company scope and differ from the supplier's. Use `tax_code: null` only to record an observed omission. |
| `SoggettoEmittente` | Exactly `CC`. A missing marker, another role or an additional representative goes on hold. |
| `IdTrasmittente` | The verified historical transmitter. This can be the retiring intermediary. The filename prefix and XML must match that identity in this subset. |
| `ProgressivoInvio` | The value recorded for this transmission. Check it independently of the filename suffix and `Numero`. |
| `CodiceDestinatario` | The documented historical routing code. Check `RC/Destinatario/Codice` separately against `delivered_to`. Routing may have changed. For MC, supply `null`. |

Each batch contains 1–500 entries. Reconcile all channels for the same customer and year before filling `occupied_numbers`. Include earlier batches and ordinary sales that could share the namespace. Keep the full strings, including leading zeros. The checker uses the customer for CC numbering, consistent with the [existing local duplicate checks](../packages/fatturapa/src/validate-l1.ts). Changing the supplier does not free the number. Within the batch it also detects repeated source keys, SdI IDs, filenames and invoice or receipt digests. Cross-batch reconciliation of those other identifiers remains a separate operator check.

## Run an archive review

Call the module from a trusted local TypeScript script. Pass the pinned offline SdI verifier as the third argument. Installations with the historical-original checker can use its `verifyArchivedReceipt` export from `scripts/migration/legacy-signature.ts` with the local Java toolchain. The module has no built-in substitute when that verifier is unavailable.

```ts
import { reviewCommissions, type CommissionBatch, type CommissionCase, type ReceiptVerifier } from './scripts/migration/commission.js'

async function compareArchive(batch: CommissionBatch, cases: CommissionCase[], verifyArchivedReceipt: ReceiptVerifier) {
  const result = await reviewCommissions(batch, cases, verifyArchivedReceipt)
  if (result.status === 'hold') {
    return { reason: result.blocker, position: result.case_index }
  }
  return result
}
```

Supply a trusted local verifier that checks the exact receipt bytes at the independently observed UTC instant. A provider status string or an unconditional success callback cannot establish receipt authenticity. The module checks the B2B schema, filename, invoice hash, SdI ID, timestamp ordering and outcome. It counts RC delivery and MC availability separately. An MC is never counted as delivered.

A `hold` applies to the whole batch. The optional `case_index` is zero-based. Recheck the affected row privately. A missing signer decision, missing evidence, unsupported container, ambiguous party or duplicate requires reconciliation before trying again. A `requires_review` result means the supplied records agree and the supplied verifier reported success. The accountant and authorized operator still need to review authority, custody, earlier attempts, coverage, register continuity, tax treatment, payment destination and the future transmission channel. Never replay a historical commission to establish delivery.

## Supported comparison subset

The checker accepts one unsigned domestic TD01 XML body in EUR with an explicit positive decimal sequence and series separated by a slash. It chooses the [vendored schema](../packages/fatturapa/references/sources.json) by the actual SdI reception day in Rome. It checks amounts with exact decimal arithmetic against line quantities and prices, taxable amounts, VAT per category, gross totals and the single payment amount if present.

The register explicitly records RF01, RF11 or RF18 and the expected VAT bands. The narrow zero-rate subset requires an exact legal reference. A documented absorbed stamp leaves the charge out of the total. A documented recharge requires one distinct €2 N1 line, another service band and matching `DatiBollo`. An ambiguous N1 or repeated stamp goes on hold. The checker never chooses a tax regime, rate, nature or duty. These limits describe the software's comparison rules. Confirm each actual treatment with the accountant.

Use a separate review for PA, PP, non-domestic or third-party issuance, multiple bodies, P7M, ZIP, signed invoice containers, credit notes, withholding, discounts, unusual tax bands, attachments, split payments or unresolved transmission outcomes. The checker never converts an unsupported case into an ordinary supplier-issued sale.
