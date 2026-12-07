# API service

[Italiano](README.it.md)

Fastify + TypeScript, exposed as a local HTTP server or AWS Lambda handler. It serves two surfaces from one process:

- **`/v1`**, the public contract (below): RFC 9457 problems in English or Italian, `req_` request IDs, a committed OpenAPI 3.1 document. Hosted at `https://api.openfatture.com/v1`, behind a regional WAF.
- **`/api`**, the legacy routes the current web app uses, unchanged until PR-57 retires them. Their records are tenant scoped, and all currency values are integer euro cents.

## `/v1`: the public contract

The `/v1` plugin lives in `src/v1/` and is registered under the `/v1` prefix. Hosted, it is reached through the `ApiV1` REST API at `https://api.openfatture.com/v1` (see [infra/README.md](../../infra/README.md#public-v1-api)); locally, at `http://127.0.0.1:3001/v1`, also through the Vite proxy of the web app. A self-hosted deployment serves the same paths at `https://<host>/v1`.

| Method | Path | Credential | Returns |
| --- | --- | --- | --- |
| GET | `/v1/me` | session access token or API key (none issued yet) | `{object: "me", credential, user, locale}`: who the request authenticates as |
| GET | `/v1/meta/codes/{list}` | none | A FatturaPA code list (`tipo_documento`, `natura`, `regime_fiscale`, …) with Italian and English labels and its sources |
| GET | `/v1/meta/rules` | none | The fiscal rule packs, as a list. A stub: empty until the first rule pack ships |
| POST | `/v1/fatturapa/validate` | test API key or session; no company | `{object: "fatturapa_validation", valid, issues, …}`: the SdI-equivalent checks of a FatturaPA file ([below](#stateless-fatturapa-tools)) |
| POST | `/v1/fatturapa/render` | test API key or session; no company | `{object: "fatturapa_render", xml, validation, warnings, changes}`: an invoice derived, rendered as a FatturaPA test file and validated |

**Contract.** [`openapi/openapi.v1.yaml`](../../openapi/openapi.v1.yaml) is generated from the route schemas (Zod 4 through `fastify-type-provider-zod`, emitted by `@fastify/swagger`) and committed. After changing a route, run `npm run openapi:gen` and commit the result; `npm run check` fails while the file is stale. `npm run openapi:lint` runs Spectral with the house ruleset in [`openapi/.spectral.yaml`](../../openapi/.spectral.yaml) (snake_case properties, lowerCamelCase `operationId`, `x-openfatture-scopes`, a problem+json `default` response, examples, `id` patterns, a default sort on every paginated list). CI also runs `oasdiff breaking` against the pull request's base; it runs in bootstrap mode until `main` has a document. Changes inside `/v1` are additive only: clients must tolerate unknown fields, enum values and problem codes.

**Errors.** Every `/v1` error, including unknown routes (404) and validation errors, is `application/problem+json` (RFC 9457):

```json
{
  "type": "https://openfatture.com/docs/errors/authentication_required",
  "title": "Authentication required",
  "status": 401,
  "detail": "Send a session access token or an API key in the Authorization header.",
  "instance": "/v1/me",
  "code": "authentication_required",
  "request_id": "req_01JF9B6Z3V8Q4W2N7R5T0YXKCD",
  "retryable": false
}
```

The codes, their HTTP status, `retryable` and the Italian and English texts are in the problem catalogue, [`src/v1/errors/catalog.ts`](src/v1/errors/catalog.ts). Add codes there; never rename one. `title` and `detail` follow `Accept-Language` (`en` by default, `it` supported), and `Content-Language` names the language used. Field-level problems are in `errors[]`, with a JSON Pointer into the body (`pointer`) or the parameter name (`parameter`); raw validation messages are never returned. A few problems are produced by API Gateway itself, before the Lambda runs (an unknown path outside `/v1/…`, with or without `Authorization`, a WAF block, the stage throttle, an oversized body, an integration failure or timeout, and any other gateway error). They have the same shape and carry `OpenFatture-Version` and `Content-Language: en`, but they are always in English, have no `instance`, and carry API Gateway's request ID in `request_id` and `x-amzn-RequestId` instead of `Request-Id`. The `type` URL is a stable identifier; the error pages behind it come with the docs site (PR-12, tracked in [#16](https://github.com/mlenarciak/openfatture/issues/16)).

**Headers.** Every `/v1` response from the API, CORS preflights included, carries `Request-Id` (`req_` plus a ULID; quote it to support) and `OpenFatture-Version`. The date version `2026-12-01` is reserved and echoed: omit the header or send that value; any other value gets `400 unsupported_version`. Responses are `Cache-Control: no-store`.

**Authentication.** `Authorization: Bearer <access token>` of the current Cognito user pool (the new pool comes with PR-15, the session token handler with PR-19). API keys (`of_test_…`, `of_live_…`: 32 base62 characters plus a 6-character base62 CRC-32 checksum) are accepted as `Bearer` or as the Basic username (`curl -u of_test_…:`), but none is issued yet (PR-29). On every `/v1` path, public and unknown ones included, a key in the URL (query string or path) is refused with `400 api_key_in_query`, and an `of_` credential whose shape or checksum is wrong with `401 api_key_malformed`, before any lookup or database read. On an authenticated route, a well-formed unknown key gets `401 api_key_invalid`. Request logs record the path only, with any key masked. A session token must be an access token of the current pool and app client with the `openid` scope, the rule the HTTP API authorizer applies to `/api`. A missing or unsupported credential is `401 authentication_required`, an invalid or expired token `401 invalid_token`; every 401 carries `WWW-Authenticate: Bearer realm="openfatture"`. In local demo mode (never in production or Lambda), `/v1` accepts the literal token `demo`: `curl -H 'Authorization: Bearer demo' http://127.0.0.1:3001/v1/me`.

**CORS.** Only the origins in `CORS_ORIGINS`. Methods `GET`, `HEAD`, `POST`, `PATCH`, `DELETE`; request headers `Authorization`, `Content-Type`, `Accept-Language`, `Idempotency-Key`, `OpenFatture-Version`, `OpenFatture-Company`, `OpenFatture-Mode`; exposed headers `Request-Id`, `OpenFatture-Version`, `Content-Language`, `Idempotent-Replayed`, `RateLimit`, `RateLimit-Policy`, `Retry-After`, `Link`. No credentials (cookies): only the token handler's `/v1/session/*` routes will use them, with their own policy. The legacy `/api` CORS policy is unchanged.

**Limits.** Hosted, the WAF ACL `edge` blocks an IP after 2,000 requests in 5 minutes (100 for `/v1/session*`) and the stage throttles at 100 requests per second (bursts of 200); the in-process `@fastify/rate-limit` (120 per minute per container) remains a safety net on the `/v1` routes, answered as `429 rate_limited` with `Retry-After`. Its per-container `x-ratelimit-*` counts are not sent: they mean nothing across Lambda containers, and the contract's `RateLimit` headers come with the per-key limiter (PR-36).

**Paths.** Under Lambda, Fastify serves only the route API Gateway matched. A path that the gateway and Fastify's URL parser would read differently (`.` or `..` segments, plain or percent-encoded, or backslashes, such as `/v1/%2e%2e/api/companies`) gets `404 route_not_found` before authentication or any storage read, so the REST API never reaches `/api` and the HTTP API never reaches `/v1`.

### Stateless FatturaPA tools

`POST /v1/fatturapa/validate` and `POST /v1/fatturapa/render` are the online twins of the offline `@openfatture/fatturapa` (plan §2.2, UX-02): any test API key or dashboard session, no company and no `OpenFatture-Company`. A live key gets `403 live_key_not_allowed`. They read and store nothing: the work runs in the [fatturapa worker](../fatturapa-worker/README.md), a Lambda with no data access (SEC-12), invoked synchronously. Locally it runs in process.

- **validate** takes `{xml}` (text, read as UTF-8) or `{xml_base64}` (the exact bytes, for ISO-8859-1 or Windows-1252 files), an optional `file_name` (checked against the SdI naming rule, 00001), `send_date` (default today, Europe/Rome) and `adapter` (default `sandbox`). The send date plus the channel's allowance is the expected SdI reception date, which picks the XSD (1.2.4 from 2027-01-11; `aruba` also checks 1.2.3) and the SdI rule set and bounds the invoice date (00403). The answer is a `200` even for an invalid file: `valid`, then every failed check in `issues`, each with its SdI code (`00200`, `00423`, …), `layer` (L0 schema, L1 content, L2 checksums), the FatturaPA path of the element, the explanation (`message`, and `detail` for a schema error), the fix (`hint`) and the official source, in the language of `Accept-Language`. At most 200 issues are listed (`issues_truncated`). What needs SdI's registries is not checked: a reused file name (00002), a duplicate invoice (00404), a recipient code that does not exist.
- **render** takes `{issuer, invoice, number?, send_date?, adapter?}`. `issuer` is a fiscal profile or a developer preset ID (`forfettario_professional`, `forfettario_trader`, `srl`, `rf01_professional`) with a synthetic identity; `invoice` is the invoice input with an inline `customer`. The invoice is derived with the issuer's regime defaults, rendered as a **test** file (the first Causale is the test marker; the neutral `DatiTrasmissione`) and validated. `changes` lists what the sanitiser replaced (`’` to `'`, `€` to `EUR`). An invoice that cannot be derived or rendered is `422 validation_failed`, each error with a pointer into the request (`/invoice/customer/vat_number`, `/issuer/…`, `/number`), its code and, where it has one, `sdi_code` and `fatturapa_path`.
- **Limits.** The body is at most 5.5 MB, the file at most 5 MB (00003): a larger body is `413 payload_too_large`, from the app, or from the WAF at the edge for a body of 6,000,000 bytes or more (that problem comes as `application/json`, a WAF limit). Base64 adds a third, so with `xml_base64` the largest file is about 4.1 MB: send a larger UTF-8 file as `xml`, or validate it offline with `@openfatture/fatturapa`. Each credential (or IP before authentication) may make 30 requests a minute per container (`429 rate_limited`); hosted, the WAF also allows 300 requests per IP per 5 minutes on `/v1/fatturapa*`. When the worker is busy (its 20 executions in use) or not configured the answer is `503 service_unavailable` with `Retry-After: 5`.

```bash
curl -s -H 'Authorization: Bearer demo' -H 'Content-Type: application/json' \
  --data "$(jq -Rs '{xml: .}' IT01234567890_00001.xml)" http://127.0.0.1:3001/v1/fatturapa/validate
```

## Local development

From the repository root:

```bash
npm run dev -w @openfatture/api
```

The default local server binds `127.0.0.1:3001`. Local demo authentication is available only outside production/Lambda. Demo records are fictional and seed the JSON store until the first mutation persists it at `apps/api/.data/openfatture.json`. Set `DATA_FILE` to change the path. Run one local API process; the JSON store serializes writes within that process and uses atomic file replacement.

## Legacy `/api` HTTP contract

Successful list responses are arrays; successful item responses are objects. Failures use `{ "error": { "code": "...", "message": "...", "requestId": "..." } }`. `X-Request-Id` (a UUID) accompanies responses. Shared TypeScript types and Zod schemas live in `@openfatture/domain`.

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/health` | Public health and deployment mode |
| GET | `/api/companies` | Companies authorized for the verified subject |
| GET | `/api/dashboard` | Six-month chart, metrics, activity, upcoming balances |
| GET / POST | `/api/clients` | List or create company clients |
| GET / POST | `/api/documents` | List or create drafts; list supports search/status/kind query filters |
| GET | `/api/documents/:id` | Company-scoped document |
| POST | `/api/documents/:id/issue` | Mark a local draft ready; **does not issue or transmit a fiscal invoice** |
| GET | `/api/documents/:id/xml` | Draft XML attachment, marked `X-OpenFatture-Draft: true` |
| GET / POST | `/api/payments` | List or record payment; rejects overpayment and future dates |
| GET / POST | `/api/bulk-jobs` | List or save SMTS request drafts awaiting provider setup |
| GET | `/api/integrations` | Honest integration capability status |

The Fatture in Cloud read-through (`/api/integrations/fatture-in-cloud/companies`) and its `FIC_ACCESS_TOKEN` / `FIC_TENANT_ID` settings were removed: OpenFatture never calls the Fatture in Cloud API, and migration from it is file-based ([ADR-0012](../../docs/adr/0012-no-fatture-in-cloud-api.md)). The path now answers 404.

`X-Company-Id` selects a company from the caller’s memberships. Omitting it selects the first membership in multi-tenant mode, or the pinned company in self-host mode. Headers alone never grant access. Viewer memberships cannot mutate data. Payment creation accepts an optional `Idempotency-Key` header (8–128 letters, digits, `_` or `-`). Replaying the same key and payload returns the original payment, while reusing it with different data returns HTTP 409. Clients should retain the key across network retries.

## Production configuration

- `NODE_ENV=production`, `AUTH_MODE=cognito`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, and `TABLE_NAME` are required. The backend verifies access tokens with Cognito JWKS independently of API Gateway; on `/v1`, API Gateway has no authorizer at all and the backend is the only check.
- `MULTI_TENANT=true` is the default. Set `MULTI_TENANT=false` and `SELF_HOSTED_COMPANY_ID=<company-id>` for a pinned self-host deployment. Other companies are unavailable even when the subject holds their memberships. Normal membership proof is still mandatory.
- `CORS_ORIGINS` is a comma-separated allowlist of browser origins, for both `/api` and `/v1`.
- DynamoDB uses `pk` / `sk` string keys. The company aggregate item is `TENANT#<id>` / `STATE`. Memberships are `USER#<Cognito sub>` / `MEMBERSHIP#<id>` with `role` of `admin`, `editor`, or `viewer`.
- Every aggregate mutation uses a conditional version write. Conflicts return HTTP 409, preventing lost concurrent updates.
- The MVP aggregate is capped at 350 KB before DynamoDB’s 400 KB item limit. This bounds the starter’s company data capacity. Move documents/payments to individual items and paginated queries before substantial use.
- `ARTIFACTS_BUCKET` and `OUTBOX_QUEUE_URL` may be provisioned by infrastructure but are reserved; the service does not claim to upload or send records through them.

Provision an empty production company and its first membership with a full company profile. Set `AWS_PROFILE`, `AWS_REGION`, and `TABLE_NAME` in the environment:

```json
{
  "id": "company_example",
  "name": "Your Company S.r.l.",
  "vatNumber": "YOUR_11_DIGIT_VAT_NUMBER",
  "taxCode": "YOUR_TAX_CODE",
  "email": "amministrazione@example.com",
  "recipientCode": "0000000",
  "currency": "EUR",
  "taxRegime": "RF01",
  "address": {
    "street": "Your registered street and number",
    "city": "Milano",
    "postalCode": "20121",
    "province": "MI",
    "country": "IT"
  }
}
```

Replace the placeholders with real, verified company information. The seed command validates the format, not the fiscal truth or VAT checksum. The company ID accepts letters, digits, `_` and `-`, up to 80 characters.

```bash
npm run provision -- --company-file ./company.json --subject COGNITO_USER_SUB
```

Provisioning uses a DynamoDB transaction with existence guards; it cannot overwrite an existing tenant. Grant or revoke additional memberships with the separate administrator CLI. It first checks that the target company exists, then atomically changes only the membership. Grant requires an explicit role and refuses to overwrite an existing membership; revoke refuses a missing membership. To change a role, revoke and then grant deliberately.

```bash
npm run membership -w @openfatture/api -- --action grant --company-id company_example --subject ANOTHER_COGNITO_SUB --role editor
npm run membership -w @openfatture/api -- --action revoke --company-id company_example --subject ANOTHER_COGNITO_SUB
```

Use an AWS IAM role authorized to manage these records and record changes in your operational audit. The CLI can revoke the last application administrator; an authorized AWS operator can restore access by granting membership again. No company records are deleted or overwritten by membership administration. Cognito user provisioning and the service’s tenant membership provisioning are separate steps.

## Functional boundaries

The API is a working application foundation, not a certified accounting system. Draft invoice XML has not been validated against official invoice XSD, signed, sent to SdI, or conserved. Supported VAT rates are ordinary taxable 4%, 5%, 10%, and 22%; VAT exemptions, withholding, pension contributions, split payment, and other fiscal cases require extensions. Rounding is per net line, then per VAT rate group. Quotes do not affect revenue; credit notes reduce reported net revenue. Ready invoice balances can be paid locally; local readiness does not establish fiscal delivery.

SMTS requests are saved locally as `awaiting_configuration`. The app’s 90-day request window is a conservative local constraint, not a restatement of the official calendar-month rules. No provider request IDs, archives, receipt states, digital signature, certificates, delegations, legal conservation, or taxpayer portal actions are fabricated.
