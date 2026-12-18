# fatturapa worker

[Italiano](README.it.md)

The Lambda that runs untrusted or heavy FatturaPA work for the API, with **no data access** (plan §3.7, §5.1, SEC-12, roadmap PR-20). Its IAM role has no DynamoDB, Secrets Manager, KMS or S3 permission: only logs and X-Ray traces. Untrusted bytes are parsed here, so a bug in libxml2 WebAssembly (or, later, in the p7m and ZIP readers) cannot reach a tenant's data.

The API invokes it synchronously (`lambda:InvokeFunction` on its ARN, nothing else); no other role or service can. Everything it needs travels in the request, and everything it returns is in the response. Locally and when self-hosted, the API calls the same handler in process (`apps/api/src/server.ts`).

## Operations

| `op` | What it does | Response |
| --- | --- | --- |
| `validate` | L0 (XSD 1.2.3/1.2.4, or FSM 1.0.2/1.0.3 for a simplified invoice), L1 and L2 of a file given as text (`xml`) or exact bytes (`xml_base64`), using the API’s `schemas` or the optional `simplified_schemas` when the parsed root is `FatturaElettronicaSemplificata`, with `reception_date`, the latest allowed invoice date (00403; the API sends the send date, the earliest reception) and an optional `file_name` (00001) | `{ ok: true, report }`: `valid`, the result per schema, the issues (at most 200, then `truncated: true`), `file_bytes` |
| `render_check` | Renders a derived invoice (`@openfatture/fatturapa` `renderInvoice`) and validates the result | `{ ok: true, xml, report, warnings, changes }`, or `{ ok: false, error: 'render_failed', errors }` with pointers |
| `parse`, `unwrap`, `pdf` | Reserved for the parser (PR-23), p7m and XAdES unwrap (PR-42) and the PDF (PR-38) | `{ ok: false, error: 'not_implemented' }` |

A malformed request gets `{ ok: false, error: 'invalid_request' }`. The contract is `src/contract.ts` (types only; the API imports it without loading the worker). An unexpected failure fails the invocation with the error's type only (`fatturapa-worker failed (TypeError)`): libxml2 and the renderer can quote the document in their messages, and the document never reaches the logs.

## Limits

1024 MB, 25 seconds, 20 reserved concurrent executions (plan §4.9; the plan's 30 s is shortened so the worker gives up before its caller, which API Gateway stops at 29 s). A synchronous invoke carries at most 6 MB each way: the API forwards the file in the encoding it received (so the request is never larger than its own event), and a report lists at most 200 issues. libxml2 keeps only the first 64 errors of a file, without computing the rest, so a file of tens of thousands of failing elements costs no more than a valid one (`packages/fatturapa/src/libxml.ts`).

**Residual risk.** IAM keeps a compromised parser away from the data, not from the network or from later requests: the worker has internet egress (no VPC; an isolated subnet would need an X-Ray endpoint, about USD 8 per zone per month), and a warm execution environment serves later requests, which carry other callers' files. The defences are libxml2's hardening (no DTD, no network, no external entity; SEC-04), the WebAssembly sandbox, and Lambda's recycling of environments.

## Bundle

`src/bundle.ts` builds the Lambda code with esbuild, for the App stack (`infra/src/fatturapa-worker.ts`) and for the bundle test alike: ES modules with code splitting (libxml2-wasm starts its WebAssembly with a top-level `await`, which a single-file bundle of a lazy `import()` never settles), the vendored XSDs embedded as bytes (`src/lambda.ts`; they still pass the sha256 check of `references/sources.json`), no source map and repository-relative paths, so one commit always gives the same bytes and the same asset hash.

```bash
npm test -w @openfatture/fatturapa-worker   # operations, the issue cap, and the real bundle
```
