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
| GET, POST | `/v1/me/consents` | session access token only (an API key gets `403 permission_denied`) | `{object: "consent_status", documents, action_required}`: which versions of the terms of service, of the privacy notice and of the specific approval of the terms' onerous clauses the user gave; POST records the acceptance of the versions in force (`409 legal_version_outdated` for any other), with the time and an HMAC of the client IP address ([legal/README.md](../../legal/README.md#acceptance-records)) |
| GET | `/v1/meta/codes/{list}` | none | A FatturaPA code list (`tipo_documento`, `natura`, `regime_fiscale`, …) with Italian and English labels and its sources |
| GET | `/v1/meta/rules` | none | The fiscal rule packs, as a list. A stub: empty until the first rule pack ships |
| POST | `/v1/fatturapa/validate` | any API key or session; no company | `{object: "fatturapa_validation", valid, issues, …}`: the SdI-equivalent checks of a FatturaPA file ([below](#stateless-fatturapa-tools)) |
| POST | `/v1/fatturapa/render` | any API key or session; no company | `{object: "fatturapa_render", xml, validation, warnings, changes}`: an invoice derived, rendered as a FatturaPA test file and validated |
| POST | `/v1/session` | the web app only (below) | `{object: "session", access_token, id_token, token_type, expires_in}` from a PKCE sign-in code; sets the session cookie |
| POST | `/v1/session/refresh` | the session cookie, web app only | New tokens; rotates the cookie. `401 session_expired` when there is no session |
| POST | `/v1/session/logout` | the session cookie, web app only | `204`: revokes the refresh token and deletes the cookie |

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

The codes, their HTTP status, `retryable` and the Italian and English texts are in the problem catalogue, [`src/v1/errors/catalog.ts`](src/v1/errors/catalog.ts). Add codes there; never rename one. `title` and `detail` follow `Accept-Language` (`en` by default, `it` supported), and `Content-Language` names the language used. Field-level problems are in `errors[]`, with a JSON Pointer into the body (`pointer`) or the parameter name (`parameter`); raw validation messages are never returned. A missing field is `required`, whatever its type, unless a domain rule about it says more (`vat.nature_required`). A fiscal check can add `sdi_code`, `fatturapa_path` and `source_url`; on a render, an item about an element of the derived invoice also has `invoice_pointer`. A few problems are produced by API Gateway itself, before the Lambda runs (an unknown path outside `/v1/…`, with or without `Authorization`, a WAF block, the stage throttle, an oversized body, an integration failure or timeout, and any other gateway error). They have the same shape and carry `OpenFatture-Version` and `Content-Language: en`, but they are always in English, have no `instance`, and carry API Gateway's request ID in `request_id` and `x-amzn-RequestId` instead of `Request-Id`. The `type` URL is a stable identifier; the error pages behind it come with the docs site (PR-12, tracked in [#16](https://github.com/mlenarciak/openfatture/issues/16)).

**Headers.** Every `/v1` response from the API, CORS preflights included, carries `Request-Id` (`req_` plus a ULID; quote it to support) and `OpenFatture-Version`. The date version `2026-12-01` is reserved and echoed: omit the header or send that value; any other value gets `400 unsupported_version`. Responses are `Cache-Control: no-store`.

**Authentication.** `Authorization: Bearer <access token>` of `UsersV2`, the user pool of the Identity stack (PR-15), on a stage that has it, and of the legacy pool otherwise; the web app gets them from the session token handler (below). API keys (`of_test_…`, `of_live_…`: 32 base62 characters plus a 6-character base62 CRC-32 checksum) are accepted as `Bearer` or as the Basic username (`curl -u of_test_…:`), but none is issued yet (PR-29). On every `/v1` path, public and unknown ones included, a key in the URL (query string or path) is refused with `400 api_key_in_query`, and an `of_` credential whose shape or checksum is wrong with `401 api_key_malformed`, before any lookup or database read. On an authenticated route, a well-formed unknown key gets `401 api_key_invalid`. Request logs record the path only, with any key masked. A session token must be an access token of that pool and its app client (`WebClientV2`) with the `openid` scope, the rule the HTTP API authorizer applies to `/api`. `/api` verifies the same pool and client (PR-19), because the web app signs in once and still calls `/api` until PR-57. A missing or unsupported credential is `401 authentication_required`, an invalid or expired token `401 invalid_token`; every 401 carries `WWW-Authenticate: Bearer realm="openfatture"`. In local demo mode (never in production or Lambda), `/v1` accepts the literal token `demo`: `curl -H 'Authorization: Bearer demo' http://127.0.0.1:3001/v1/me`.

**CORS.** Only the origins in `CORS_ORIGINS`. Methods `GET`, `HEAD`, `POST`, `PATCH`, `DELETE`; request headers `Authorization`, `Content-Type`, `Accept-Language`, `Idempotency-Key`, `OpenFatture-Version`, `OpenFatture-Company`, `OpenFatture-Mode`; exposed headers `Request-Id`, `OpenFatture-Version`, `Content-Language`, `Idempotent-Replayed`, `RateLimit`, `RateLimit-Policy`, `Retry-After`, `Link`. No credentials (cookies), except on the token handler's `/v1/session*` routes: credentials, for the web app's origin (`SESSION_ORIGIN`) only, `POST` only, with the `OpenFatture-CSRF` request header. The legacy `/api` CORS policy is unchanged.

**Session token handler** (`src/v1/session.ts`, plan §4.7, [ADR-0020](../../docs/adr/0020-session-token-handler.md)). The web app runs PKCE against managed login and posts `{code, code_verifier}` to `POST /v1/session`. The API redeems the code at the pool's `/oauth2/token`, answers with the access and ID tokens (15 minutes; the app keeps them in memory) and sets the refresh token in the cookie `__Host-of_rt`: `HttpOnly; Secure; SameSite=Strict; Path=/`, host-only on the API host, AES-256-GCM encrypted with a key derived from the `session-cookie-key` secret and bound to the app client. `POST /v1/session/refresh` exchanges it at `/oauth2/token` (WebClientV2 rotates the refresh token: the cookie is rewritten each time, within the 30 days of the sign-in, which rotation never extends; a rotated-out token keeps working for a 10-second grace period). `POST /v1/session/logout` revokes the refresh token at `/oauth2/revoke` and deletes the cookie. All three answer `403 csrf_check_failed`, before the body is read or Cognito is called, unless the request carries `OpenFatture-CSRF: 1` and an `Origin` equal to `SESSION_ORIGIN`. A cookie that is missing, unreadable, past its 30 days, or holds a token Cognito refuses (rotated out, revoked, expired) gets `401 session_expired` and is deleted; a refused token is also revoked, as far as Cognito still knows it (see the [limits](../../infra/README.md#session-token-handler)). Access tokens are JWTs verified offline: one issued before a sign-out stays accepted until it expires (15 minutes at most). An unreachable or throttling Cognito is `503 service_unavailable` with `Retry-After`, and the cookie is kept; sign-out still answers `204` and deletes the cookie after waiting 2 seconds at most for the revocation, and logs a failed one as an error. The code exchange answers `400 sign_in_code_invalid` for a bad, used or expired code or a wrong verifier. Tokens are never logged. Without `COGNITO_OAUTH_DOMAIN` the routes do not exist.

**Limits.** Hosted, the WAF ACL `edge` blocks an IP after 2,000 requests in 5 minutes (100 for `/v1/session*`, 300 for `/v1/fatturapa*`), refuses a body of 6,000,000 bytes or more with `413`, and the stage throttles at 100 requests per second (bursts of 200); the in-process `@fastify/rate-limit` (120 per minute per container; 30 per credential on each `/v1/fatturapa` route) remains a safety net on the `/v1` routes, answered as `429 rate_limited` with `Retry-After`. Its per-container `x-ratelimit-*` counts are not sent: they mean nothing across Lambda containers, and the contract's `RateLimit` headers come with the per-key limiter (PR-36).

**Paths.** Under Lambda, Fastify serves only the route API Gateway matched. A path that the gateway and Fastify's URL parser would read differently (`.` or `..` segments, plain or percent-encoded, or backslashes, such as `/v1/%2e%2e/api/companies`) gets `404 route_not_found` before authentication or any storage read, so the REST API never reaches `/api` and the HTTP API never reaches `/v1`.

### Stateless FatturaPA tools

`POST /v1/fatturapa/validate` and `POST /v1/fatturapa/render` are the online twins of the offline `@openfatture/fatturapa` (plan §2.2, UX-02): any API key (test or live) or dashboard session, no company and no `OpenFatture-Company`. They read and store nothing: the work runs in the [fatturapa worker](../fatturapa-worker/README.md), a Lambda with no data access (SEC-12), invoked synchronously. Locally it runs in process.

- **validate** takes `{xml}` (text, read as UTF-8) or `{xml_base64}` (the exact bytes, for ISO-8859-1 or Windows-1252 files; line breaks are ignored), an optional `file_name` (checked against the SdI naming rule, 00001), `send_date` (default today, Europe/Rome) and `adapter` (default `sandbox`). SdI may receive the file on any day from the send date to the end of the channel's allowance (`pec` 1 day, `aruba` 2): the file is checked against every XSD in force in that window (1.2.4 from 2027-01-11; `aruba` also 1.2.3), and its date must not be after the send date (00403). A simplified invoice (`FatturaElettronicaSemplificata`) is checked against its own XSD 1.0.3 (`format: "FSM10"`). Signed (`.p7m`) and ZIP files are not opened yet: `422`, code `unsupported_container`. The answer is a `200` even for an invalid file: `valid`, then every failed check in `issues`, each with its SdI code (`00200`, `00423`, …), `layer` (L0 schema, L1 content, L2 checksums), the FatturaPA path of the element, the `line` when the parser gives one, the explanation (`message`, and `detail` for a schema error), the fix (`hint`) and the official source, in the language of `Accept-Language` (sent back as `Content-Language`). At most 200 issues are listed (`issues_truncated`). What needs SdI's registries is not checked: a reused file name (00002), a duplicate invoice (00404), a recipient code that does not exist.
- **render** takes `{issuer, invoice, number?, send_date?, adapter?}`. `issuer` is a fiscal profile or a developer preset ID (`forfettario_professional`, `forfettario_trader`, `srl`, `rf01_professional`) with a synthetic identity; `invoice` is the invoice input with an inline `customer`. The invoice is derived as of `send_date` (its date defaults to it and must not be after it) with the issuer's regime defaults, rendered as a **test** file (the first Causale is the test marker; the neutral `DatiTrasmissione`) and validated. `warnings` and `changes` (what the renderer's sanitiser replaced: `’` to `'`, `€` to `EUR`) point into the request; an element of the derived invoice has its place there in `invoice_pointer`, and `pointer` is empty when no request field gives it (a regime default, the derived stamp-duty line). A warning that depends on an item of the uncertainty register names it in `uncertainty` (`U-05`, …). A `fiscal.uncertain_default` also says what chose the value and where the request can choose it, and its `pointer` names that field: an invoice field, the issuer profile (a developer preset always takes the default), or none for a company setting (this route always applies the default). An invoice that cannot be derived or rendered is `422 validation_failed`, each error with a pointer into the request (`/invoice/customer/vat_number`, `/issuer/…`, `/number`), its code and, for a fiscal rule, `sdi_code`, `fatturapa_path`, `source_url` and, for an element of the derived invoice, `invoice_pointer`. The rendered file is valid FatturaPA marked as a test: never send it.
- **Limits.** The body is at most 5,767,168 bytes (5.5 MiB) and the file at most 5,242,880 (5 MiB, 00003): a larger body is `413 payload_too_large`, from the app, or from the WAF at the edge for a body of 6,000,000 bytes or more (that problem comes as `application/json`, a WAF limit). Base64 adds a third, so with `xml_base64` the largest file is about 4.1 MiB: send a larger UTF-8 file as `xml`, or validate it offline with `@openfatture/fatturapa`. A body full of quotes and backslashes can still get API Gateway's `502` under 6,000,000 bytes, because the gateway escapes the body again inside the Lambda event; a real FatturaPA file grows by a few percent. Each credential may make 30 requests a minute to each route, per container (`429 rate_limited`, with `Retry-After`); hosted, the WAF also allows 300 requests per IP per 5 minutes on `/v1/fatturapa*`, then answers `403 request_blocked` (`Retry-After: 60`). When the worker's 20 executions are all busy the answer is `503 service_unavailable` with `Retry-After: 5`.

```bash
curl -s -H 'Authorization: Bearer demo' -H 'Content-Type: application/json' \
  --data "$(jq -Rs '{xml: .}' IT01234567890_00001.xml)" http://127.0.0.1:3001/v1/fatturapa/validate
```

## Storage: the repository layer

`/v1` data lives in the retained `Ledger` table under the single-table design of roadmap §4.5 ([ADR-0006](../../docs/adr/0006-single-table-key-design.md)). Two layers keep access to it in one place:

- **The key-value port**, [`packages/storage`](../../packages/storage/README.md): `get`, conditional `put`/`update`/`delete`, `query` and `transact`, with DynamoDB and in-memory implementations held to one contract suite, plus the scheduler's temporary `scan` (PR-21, until GSI2).
- **The repository**, `src/repo/`, the only place that knows keys and tenants:
  - `scope.ts`: `TenantScope {account, company, mode}` and `AccountScope`, built only by the authentication layer from a verified credential (PR-25; the lint rule refuses `tenantScope()` and `accountScope()` elsewhere, and the repository refuses at run time a scope those functions did not build, such as a `{ ...scope }` copy; PR-25 takes a company's account from its `META` item, never from a membership). Items of the account, company and mode partitions carry the `tenant` stamp of their zone; `USER#` memberships, `IDEMP#` records and global guards carry none and are never returned by a scoped read or list (`idempotencyRecord` reads a record by its key, which holds the company and mode). A read returns an item only from a partition the scope may read (its mode and company partitions; of the account partition, an account scope all of it, a tenant scope only the account itself) and only when the item's stamp matches the scope, so a probe of another tenant's, account's or mode's ID is a 404, never a 403. Company items both modes see are stamped `mode: 'shared'`; a company item without a mode belongs to no scope. A test-mode scope cannot read the live fiscal profile (SEC-02). `Repository` keeps the store private: reads go through these checks, writes through a unit of work.
  - `keys.ts`: the §4.5 key builders, including the reserved `gsi1pk`/`gsi1sk` and `gsi2pk`/`gsi2sk` attributes. Each key component is checked and canonical: prefixed-ULID IDs, integers written one way (zero-padded where they sort), `YYYY-MM-DD` dates, an eleven-digit partita IVA, no `#`, control character or lone surrogate in free text. So one value has one key, and a uniqueness guard cannot be claimed twice under two spellings.
  - `unit-of-work.ts`: business operations commit in one transaction with an `EVT#` event (TTL 30 days), an `AUD#` audit record and, when given, the `IDEMP#` record. A failed condition writes nothing and names the failed operations by label (`UnitOfWorkConflict`); a conflict with a concurrent transaction is retried twice; when the store answers neither yes nor no (a timeout, `TransactionInProgress`), the unit stays closed and the caller reads the state back. Each operation must fall in one of the scope's zones (another tenant, API-key lookup items `APIKEY#` and pointers are refused), with exactly the stamp of its zone (company items of one mode, such as keys, bindings and verifications, take that mode's stamp, never `shared`, are put only on an absent key and never restamped); an unstamped update, or any update or non-creating put of the company or account item, applies to an existing item only; `gsi1pk` names a list of the item's own mode partition, and GSI2 attributes name a work queue (or, from a live unit, the operator queue of verifications and bindings) and end with the item's own key; business operations never write `EVT#` or `AUD#` items (the unit writes its own, with an event type of `src/events/types.ts`, both queued in `UNDISP#` until dispatched) nor put items in `UNDISP#`, and the company and account partitions take only their §4.5 items, the company and account items carrying their own `id`; the commit checks that the company belongs to the scope's account; the company item is created on an absent key, inactive and unverified, or else rewritten as the account's existing company, never taken over. Only webhook deliveries, invitations and idempotency records carry a `ttl` (events get theirs from the unit). The unit's scope, actor (validated) and capability are fixed when it is built, and a list of operations is added all or none. Each operation has exactly one kind (put, update, delete or check), the unit keeps its own copy of it, so what was checked is what commits, and the idempotency operation writes the scope's `IDEMP#` record only. Company settings, members, keys and the live fiscal profile need `{ administer: 'company' }`, as does the test profile from a live unit; the account, its links and memberships, the other mode's partition, and the live profile from a test unit need `{ administer: 'account' }`. The handler passes it after its role check (§5.2), per unit, never as a repository default; owner-only actions (live activation, bindings, deletion) stay the handler's check. **A test-mode unit never changes what live reads:** outside its own partition and profile it only creates absent items, and only in the unit that creates the company (§4.7), which seeds the live profile and default series; without creating the company it may create only its own API keys (company `KEY#` items stamped with its mode). A check (a condition without a write) needs no capability; it reads only the scope's mode partition, its own profile, the company's `META`, members and invitations, and the account item. Global guards are live-mode only: `FNAME#` is claimed for ever by its company; `VATCLAIM#` is claimed only on an absent key, for the claiming company, and released only by the company that holds it, always by a system actor, the verification worker (§5.1). The unit adds up to 2 terms and 2 levels to an operation's condition, so callers have 48 terms and 6 levels; an operation beyond the limits is refused when added, its label leading the message. With an API key as actor it refuses what §5.2 says is never done with a key: members of the company or the account, invitations, memberships, provider bindings and VAT verification, the company's live fields (`live_status`, `vat_verification`, `sandbox_only`, `live_adapter`), rewriting, deleting or unlinking the company, and rewriting or closing the account; a key may still create a company.
  - `guards.ts`: guard items (`UNQ#`, `NUM#`, `FNAME#`, `VATCLAIM#`), claimed with a conditional put in the business transaction, and the materialised `XCI#`/`XCV#` index items.
  - `cursor.ts`: list pages (`limit` 1–100, default 25) with `has_more` and an opaque `next_cursor`: the start key, without its partition attributes, encrypted and HMAC-signed. The signature binds it to the list, the scope, the filters and the query; a changed cursor, or one reused with other filters, another list or query, company or mode, is `400 invalid_cursor`. A filtered page may be short, even empty, and still have `has_more`. Lists run on the mode partition and its GSI1 lists (keeping only the scope's own items), on the company partition, or, for an account scope, on the account partition. `toList` gives the §2.2 list object; the first list route (PR-25) adds the `Link` header. The key is the `openfatture/<stage>/cursor-hmac` secret, generated by the stack and read only by the API (`CURSOR_HMAC_SECRET_ARN`); locally a random key per process is used.
  - `ttl.ts` and `entities.ts`: TTLs (idempotency 72 h, events and deliveries 30 days, invitations 7 days, audit buffer lines 90 days) and the account, company and fiscal-profile schemas.
  - `outbox.ts` and `stream-filter.ts` (PR-21, [ADR-0028](../../docs/adr/0028-events-outbox-stream-router-and-audit-archive.md)): what the stream router and the scheduler, system processes without a tenant scope, read and write. The unit of work queues its event and audit record in `UNDISP#`; `Outbox.dispatch` does an item's work (an event's `DLV#` deliveries, an audit record's line in the `AUDBUF#<UTC day>` buffer) and marks it `dispatched_at` in one transaction, only if it is not marked yet, so it happens once whoever calls it. It accepts only items whose key is an outbox key of a mode partition and whose stamp names that partition. `stream-filter.ts` is the router's event-source filter, which the App stack deploys and the tests evaluate.

**Events core** (PR-21): `src/handlers/stream-router.ts` routes the Ledger stream's outbox inserts (events and audit records dispatched, jobs to the Outbox, deliveries to `WebhookDeliveries`); `src/handlers/scheduler.ts` runs every minute: the `UNDISP#` sweep every 5 minutes (a filtered scan until PR-35 moves it to GSI2) and the daily audit archive to `FiscalArchive/audit/` with an 11-year governance retention. `src/events/types.ts` is the closed catalogue of event types (§4.4): the unit of work refuses any other. Operations: [infra/README.md § Events core](../../infra/README.md#events-core).

**Lint.** `npm run lint -w @openfatture/api` runs the `openfatture/no-raw-storage-keys` rule ([`eslint-rules/`](eslint-rules/no-raw-storage-keys.js)): outside `src/repo/` it refuses key literals (`'CMP#'`, `` `INV#${id}` ``), key attributes written in objects or assignments (`{ pk, sk }`, `key.pk = …`), scans (`ScanCommand`, `paginateScan`, PartiQL), DynamoDB imports, re-exports, `require()` and computed `import()`, `kv` access, and, outside the authentication module, `tenantScope`/`accountScope` (imported, aliased or called) and `TenantScope`/`AccountScope` type assertions. It is a guard rail, not a sandbox: review still catches keys assembled in roundabout ways. The legacy `/api` store (`store.ts`, `membership.ts`, `provision.ts`) keeps its own `TENANT#` keys until PR-57 and is exempt. The API's IAM grant on the table matches: item reads and writes and transactions only, no Scan (only the scheduler's role scans, until PR-35 moves the sweep to GSI2).

No `/v1` route uses the repository yet; the account and company routes of PR-25 are the first.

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

- `NODE_ENV=production`, `AUTH_MODE=cognito`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID` (the legacy pool), and `TABLE_NAME` are required. `COGNITO_V2_USER_POOL_ID` and `COGNITO_V2_CLIENT_ID` (both or neither) switch `/v1` and `/api` to `UsersV2`; the App stack sets them when the stage has the Identity stack's pool.
- The session token handler: `COGNITO_OAUTH_DOMAIN` (the sign-in pool's managed-login domain, `https://<prefix>.auth.<region>.amazoncognito.com`), `COGNITO_OAUTH_CLIENT_ID` (its app client, which must be the client the API verifies), `SESSION_ORIGIN` (the web app's origin), `SESSION_REDIRECT_URI` (`<origin>/auth/callback`) and `SESSION_COOKIE_KEY_ARN` (the `openfatture/<stage>/session-cookie-key` secret, read once per container with `secretsmanager:GetSecretValue`). All or none; the App stack sets them. `SESSION_COOKIE_KEY` (32+ characters) replaces the ARN in local development and tests only, and is refused in production and Lambda; locally an `http://` loopback domain is accepted for the e2e Cognito mock. The pool's Cognito triggers (pre-sign-up invite gate, IT/EN custom messages) live in `src/identity/` and are described in [infra/README.md](../../infra/README.md#user-pool-usersv2). The backend verifies access tokens with Cognito JWKS independently of API Gateway; on `/v1`, API Gateway has no authorizer at all and the backend is the only check.
- `CONSENT_IP_KEY_SECRET_ARN` (required in production and on Lambda; the App stack sets it) names the Secrets Manager secret whose value keys the HMAC of client IP addresses in acceptance records. It is read on the first `POST /v1/me/consents` of a container, never at start-up. Locally, without it, each process draws a random key.
- `MULTI_TENANT=true` is the default. Set `MULTI_TENANT=false` and `SELF_HOSTED_COMPANY_ID=<company-id>` for a pinned self-host deployment. Other companies are unavailable even when the subject holds their memberships. Normal membership proof is still mandatory.
- `CORS_ORIGINS` is a comma-separated allowlist of browser origins, for both `/api` and `/v1`.
- `FATTURAPA_WORKER_FUNCTION` is the ARN of the fatturapa worker; the App stack sets it. Under Lambda, `/v1/fatturapa/*` invokes it, and without it they answer `500 internal_error`. `npm run dev` and a self-hosted server run the worker in process and need nothing.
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
