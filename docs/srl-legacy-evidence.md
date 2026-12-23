# Check historical sales before considering a correction

Use [reviewLegacyOriginal](../scripts/migration/legacy-evidence.ts) to check one historical sale offline. It compares independently approved source records, the exact transmitted FPR12 and the original signed SdI delivery receipt (RC) or impossibility-of-delivery receipt (MC). The highest machine result is **requires_review**. Every result has `can_issue: false`.

The checker has no import, payment, numbering, submission or replay path. It never uses an API key, contacts a provider or creates an invoice in OpenFatture. Do not copy a historic sale into the outbound queue to make it eligible for a credit note.

## Run the offline tests

Use Node.js 22, repository dependencies, and a trusted local Java compiler and runtime supporting Java 17. The verifier runs `javac` and `java` from the workstation's PATH. It compiles the vendored verifier and a small transport into a private temporary directory, sends the unmodified receipt over stdin, then removes the generated classes. Only the archive observation time and byte count accompany the command. Neither an uploaded certificate authority nor a workstation trust store can replace the pinned SdI signer.

```sh
node --import tsx scripts/test/legacy-evidence.test.ts
```

The tests use synthetic originals, structural B2B receipts and an isolated signature test double. The pinned Java handler must reject the untrusted synthetic receipt. A positive test-double decision always returns `fixture_only` and labels the private snapshot `test_double`. There is no genuine production-signed fixture in these tests.

## Establish independent controls

Collect the exact files and historical registers before retiring access to the prior service. Keep the private originals, transfer records and associated custody evidence together. The checker receives byte arrays from the calling process and does no archive extraction or file discovery.

The [versioned input contracts](../scripts/migration/legacy-model.ts) require an approval control and five separate byte arrays. Read the control from an independently protected review channel. A preparer and a different authorized reviewer must compare the original sources and approve their digests there. Never accept pins supplied by the same untrusted export they are meant to verify. The tool checks the record structure and distinct actor references. Authentication, authority, custody, revocation and independence of those actors remain the caller's responsibility.

| Input | Required evidence |
| --- | --- |
| `LegacyApproval` | `approved_legacy_pair_v1`, scope, opaque approval ID, distinct `prepared_by` and `reviewed_by`, UTC approval time and optional expiry. Independent byte lengths and SHA-256 pins for the register, provider and receipt-log records. |
| `files.register` | `legacy_sales_register_v1` from the seller's register. Include the scoped original file, SdI ID and frozen sale, with every VAT summary in XML order. |
| `files.provider` | `legacy_provider_delivery_v1` from the prior provider. Include the same scoped original file and SdI ID, the RC or MC file and the exact `sdi_received_at` instant. A provider upload acknowledgment is insufficient. |
| `files.receipt_log` | `legacy_receipt_archive_v1` from a separate trusted archive. Bind the same scope, SdI ID, receipt filename, type, length and digest to the independently established UTC `observed_at`. Verify its provenance against preserved transport evidence. |
| `files.invoice` | The exact original transmitted XML, including the original encoding and whitespace. A courtesy copy, regenerated XML or an XML extracted from a signed envelope cannot establish the signed file's digest. |
| `files.receipt` | The complete original XML-signed B2B receipt. Preserve its signature and certificate. |

The scope contains the owning `account`, `company`, `mode: "live"`, source alias and record ID, legal issuer VAT and corporate tax code, and invoice year. Confirm that company and identity against the authoritative live profile separately. A shared login, transmitter ID or booking number cannot establish the legal seller.

Use the [typed records](../scripts/migration/legacy-model.ts) and the [synthetic data layout](../scripts/test/legacy-fixtures.ts) for field names. The three JSON manifests use compact UTF-8 with recursively sorted object keys, original array order, no BOM and no final newline. The exported `canonical()` function defines these bytes. Duplicate keys, extra fields and noncanonical encodings are held. Apply this representation only to the manifest records. **Never canonicalize the invoice or receipt before hashing.** Every file descriptor needs its full `file_name`, positive `byte_length` and lowercase hexadecimal `sha256`.

## Inspect one pair

Run inside the private review process. Keep the approval source separate from exported evidence. Supply a restricted callback only when the sensitive snapshot is needed.

```ts
import {
  reviewLegacyOriginal, type LegacyApproval, type LegacyFiles, type LegacySnapshot,
} from './scripts/migration/legacy-evidence.js'

export async function inspect(
  approval: LegacyApproval,
  files: LegacyFiles,
  receivePrivately: (snapshot: LegacySnapshot) => void,
) {
  const report = await reviewLegacyOriginal(approval, files, receivePrivately)
  return report
}
```

Only the report is suitable for a general review queue. It contains fixed status and blocker codes, the remaining human checks and the issuance prohibition. The optional snapshot contains sensitive identifiers. Never log the callback value, input manifests, XML, credentials or filenames.

## What the machine checks

- The approval matches all three manifest byte pins. The manifests agree on seller, source, scope and delivery evidence. The invoice and receipt match their own exact lengths and digests.
- The [B2B message schema](../packages/fatturapa/references/MessaggiFatturaTypes_v1.0.xsd) and the correct RC or MC root must match the receipt type. The original `NomeFile`, receipt filename, SdI ID and embedded `Hash` must identify the same original. XMLDSig's own `DigestValue` cannot substitute for the invoice hash.
- The signed receipt's SdI arrival time must match the provider record. The delivery timestamp or availability date must fit between SdI receipt and archive observation. The [pinned Java verifier](../apps/sdi-signature/src/SdiSignature.java) checks the receipt's whole-document signature and signer at the archive observation time. An invoice date, filename date, file modification time or today's time cannot substitute for missing observation evidence.
- The historical XML must pass the vendored FPR12 schema active on its SdI receipt date in Rome, the local invoice checks and the narrower comparison rules. The seller's VAT and corporate tax code come from `CedentePrestatore`. A former provider may be the transmitter. Domestic business buyers use VAT and any supplied tax code. Non-VAT entities and private individuals use their respective tax-code forms.
- The register must match the complete number, issue date, role, document type, currency, regime, total, stamp amount and each VAT summary. The checker compares exact decimal line totals, per-category taxable amounts and VAT to the cent. It preserves negative adjustments, legal references and an explicit NB1 marker. It does not infer a stamp recharge or tax treatment from a series or description.

The supported subset covers single-body, supplier-issued domestic EUR sales in RF01 (TD01, TD02 or TD24) and the supported RF11 or RF18 TD01 activities. Missing evidence, sandbox markers, a rejected or pending delivery, PA receipts, PP or self-billing, signed invoice containers, XML-signed invoices, ZIP, P7M, multiple bodies, unsupported regimes, ambiguous tax data, withholding, cassa, split payment and unsupported adjustments stay on hold. Receipts for signed P7M originals may hash the entire container. Keep the container and signature evidence for specialist verification. Never substitute the extracted XML or suppress a digest mismatch.

## Required review before any future note

A machine-verified pair may yield a frozen `historical_sale_evidence_v1` snapshot for comparison. Its delivery key binds account, company, mode, issuer VAT and tax code, SdI ID and body index. Another export or approval of the same delivery shares this key. A conflicting digest requires investigation. Approval IDs and export row IDs cannot establish independent credit balances.

1. **Custody.** Confirm the protected source records, trusted receipt-time evidence, signer history, review authority, legal seller and live-company scope. Preserve the originals and all associated transport evidence. This offline check cannot establish a trusted timestamp, revocation status or preservation compliance by itself.
2. **Prior adjustments.** Reconcile all historic credits, debits and rejected or uncertain attempts across providers and registers. Look for an existing OpenFatture original or another SdI ID for the same legal seller, year and full number. Establish the remaining credit by gross amount and VAT category. Hold any gap or duplicate. A single verified pair cannot establish the available balance.
3. **Correction basis and timing.** Have the responsible reviewer determine the reason, allowed amounts, VAT treatment and applicable dates for the proposed correction. For 2026 consult [Article 26 of DPR 633/1972](https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art26) and the [Agenzia delle Entrate guidance on adjustments](https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/fatture-e-corrispettiviassistenza-on-line-9.html). Apply the rules in force for the relevant period. Retain the original number and date for `DatiFattureCollegate` and its SdI ID for traceability.

A future posting workflow would need separate authorization, immutable evidence storage, eligibility rechecks and atomic balance reservations. This offline tool never approves a correction.
