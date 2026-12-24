---
title: Requests, sessions and permissions
description: Choose an origin and version, check identity, select a company and page through lists with cursors.
sidebar:
  order: 2
---
For a complete first call use the [local quickstart](/docs/en/api/quickstart/). The [OpenAPI contract](/docs/openapi.v1.yaml) names `https://api.openfatture.com` as the hosted origin. Local examples use `http://127.0.0.1:3001`. Append the `/v1/…` path once. The older app uses separate `/api/…` routes.

## A session request

This example illustrates a local HTTP message. Replace `cmp_…` with the company ID returned at creation. Use `Bearer demo` only in the local pilot. Add `Content-Type: application/json` when sending JSON.

```http
GET /v1/invoices?limit=25 HTTP/1.1
Host: 127.0.0.1:3001
Authorization: Bearer demo
OpenFatture-Version: 2026-12-01
OpenFatture-Company: cmp_…
OpenFatture-Mode: test
Accept-Language: en
```

- Pin the contract with `OpenFatture-Version`. The available version is `2026-12-01`. An unknown version returns `400 unsupported_version`.
- `Accept-Language` controls problem messages and localized fields. Use `it` or `en`, the default. Machine codes stay stable. Keep `Request-Id` for support.
- Use decimal strings with a point for amounts (`"1000.00"`), `YYYY-MM-DD` dates and strings for postal codes, tax identifiers and invoice numbers. Preserve leading zeros. Treat IDs as opaque.
- On the hosted service put a session **access token** in `Authorization: Bearer …`. The ID token serves a different purpose. Keep tokens out of URLs, logs, repositories and shared screenshots. Examples copied from the app include a credential placeholder but can contain invoice data.

:::note[API keys]
For automation, [choose a scoped key](/docs/en/api/keys/). Operational credentials carry their mode. Management credentials can administer access only. The operation pages list the minimum scope and any extra conditions.
:::

## Record one API call

From your server, opt in on a single call with an [operational company key](/docs/en/api/keys/). Start with a synthetic business and use a test key. The following is an HTTP illustration. The ellipsis stands for the key you keep in server-side secret storage.

```http
GET /v1/me HTTP/1.1
Host: api.openfatture.com
Authorization: Bearer of_test_…
OpenFatture-Version: 2026-12-01
OpenFatture-Trace: record
```

Keep the **response** `Request-Id`. A company owner or administrator can use a session with `OpenFatture-Company` and `OpenFatture-Mode: test` to [look up that ID](/docs/en/api/operations/retrieve-request-log/) or [page through recent calls](/docs/en/api/operations/list-request-logs/). Use `live` to review live calls separately. Keys cannot read the log.

- `GET /v1/request_logs?method=POST&status=422&operation_id=createInvoice` finds draft validation failures. Add `api_key_id=key_…` for a single public key ID. Combine exact filters and keep them unchanged when passing `cursor`. A page may be empty and still have a `next_cursor`.
- For seven days the log shows the server request ID, company, mode, public key ID, HTTP method, OpenAPI operation ID, API version, status, server duration, replay indicator and recording and expiry times. It excludes paths, query strings, IP addresses, request and response contents, error text and secret values. `idempotent_replayed` reports the `Idempotent-Replayed` header only.
- Recording is optional per call. Authenticated successes and some failures such as validation errors can appear. Public routes, invalid credentials, account keys, management keys and session calls do not produce entries. A successful response may also lack an entry if recording failed. The log does not affect the invoice, usage or the existing operational logs.
- A missing entry or a `404` is inconclusive. Before retrying a write, check the resource and use the [same idempotency key and payload](/docs/en/api/errors/). Share only the request ID, environment, operation, status and a short description when asking for help.

## Hosted browser sign-in

1. The app starts managed login with PKCE. On return it verifies `state` and exchanges `code` and `code_verifier` at [POST /v1/session](/docs/en/api/operations/create-session/). This route accepts neither a password nor a six-digit email code.
2. All three session routes require the configured web origin, `OpenFatture-CSRF: 1` and browser credentials (`credentials: "include"`). The app keeps tokens in memory. The server sets the HttpOnly refresh cookie `__Host-of_rt`.
3. [POST /v1/session/refresh](/docs/en/api/operations/refresh-session/) issues fresh tokens and rotates the cookie. Coordinate tabs to avoid concurrent refreshes. On `401 session_expired`, return to sign-in.
4. [POST /v1/session/logout](/docs/en/api/operations/delete-session/) returns `204` with an empty body. Clear in-memory tokens and cached profile data. An existing access token can remain valid until expiry.

Use [GET /v1/me/consents](/docs/en/api/operations/retrieve-my-consents/) to check current versions. Record only explicit user choices, including the separate approval of specific clauses. On `legal_version_outdated`, retrieve the current texts before asking for confirmation again.

## Choose account, company and mode

| Operation with a session | Context |
| --- | --- |
| `GET /v1/meta/rules`, `GET /v1/meta/sandbox`, `GET /v1/meta/codes/natura` | Public. No credentials required. |
| [GET /v1/me](/docs/en/api/operations/retrieve-me/), consents, FatturaPA tools and VAT lookup | Credentials required. No company needed. Consents require a session. Management keys can identify themselves at `/v1/me`. |
| [GET /v1/companies](/docs/en/api/operations/list-companies/) and creation | Account-level. If you have several accounts, supply `account` in the list query or creation body. |
| `/v1/api_keys` and key actions | A session with `OpenFatture-Company` or an authorized management key. Omit the mode header. |
| `/v1/companies/{id}` | Company in the path. Mode defaults to the company’s home mode. Specify `test` for clarity. |
| `/v1/company`, profile, customers, products, invoices, quotes and test helpers | Session with `OpenFatture-Company` and `OpenFatture-Mode`. Neither has a default here. |

Read `memberships.companies` from `/v1/me` even if the account list is empty. Someone can have direct company membership only. Before writing, check [GET /v1/company](/docs/en/api/operations/retrieve-current-company/) and the test profile. Partition caches by user, company and mode. Stop the exercise if a resource returns `livemode: true`.

| Company role | Actions in test mode |
| --- | --- |
| `viewer`, `accountant` | Read, preview and validate |
| `member` | Check `scopes`. New employees can draft and read the company and catalogues by default. They can delete only their own drafts. Older memberships with no scopes retain full operational access and test-profile editing. |
| `approver` | Manage customers, products and invoices, including submission. This role cannot edit the test profile. The pilot has no separate approval queue. |
| `admin`, `owner` | Also manage company settings and send subject to state and mode rules |

An account role also grants administrative access to the account’s companies for these operations. The server checks permissions on every request. Sandboxes have test mode only. For [live sending via SdICoop](/docs/en/api/sdicoop/), the operator must first activate the company.

## Check a production workspace

A signed-in colleague can call [GET /v1/live_workspace](/docs/en/api/operations/retrieve-live-workspace/) with `OpenFatture-Company` and `OpenFatture-Mode: live`. The response identifies the current person, company and account, effective role, optional employee scopes and expiry. It checks the verified direct connection for the supported personal RF19 and ordinary S.r.l. profiles. Account administration applies independently of temporary company membership.

- A user with access only to supplier invoices or only to [quotes](/docs/en/api/quotes/) can check access without receiving the fiscal profile, VAT, tax code, recipient route or activation documents. `profile_version` is null without company read permission.
- Compare `revision` and the company, subject and assignment after a pause or before a decision. A change means reload and review. A 403, 404 or 409 means stop and check the membership, environment or connection. The comparison value grants no authority.
- Every resource still applies its own scopes. A key, sandbox, test session or person with no readable workspace section cannot open this screen. Integrations use their existing scoped operations directly. The endpoint does not enable sending or register a receiving code.

## Give someone access to one company

For the dashboard steps, see [Your team and Studio](/docs/en/guides/team-e-studio/).

[Invite a teammate](/docs/en/api/operations/invite-member/) as a company owner or admin. For example, an assistant who maintains the address book and prepares drafts could receive this grant.

```json
{
  "email": "giulia@example.invalid",
  "role": "member",
  "scopes": ["company:read", "customers:write", "products:read", "invoices:write"],
  "send_email": true,
  "locale": "it"
}
```

The employee can edit drafts. Grant `invoices:issue` separately for numbering, reopening, voiding and releasing the first live XML. Submission needs `invoices:send`. A send-only integration can submit an existing finalized invoice by ID without reading the full invoice.

The person has up to seven days to sign in, check [their inbox](/docs/en/api/operations/list-my-invitations/) and [accept](/docs/en/api/operations/accept-invitation/) with the invited, verified email. They still need a separate pilot code to register a new login. The 20-invitation daily limit resets at midnight UTC. If notification delivery is unavailable, the invitation is already in the app.

Review [members](/docs/en/api/operations/list-members/) and the separate `account_access` list before making a change. Only owners can grant or edit admin and owner roles. To add a co-owner, invite them in a lower role and [promote the existing member](/docs/en/api/operations/update-member/) after acceptance. A removal applies to that company only.

### Several invitations

The group screen uses the existing per-company operations. To automate this with a management key, use one authorized credential per business with `members:read` and `members:invite` and a ceiling covering the proposed roles. Follow every page of [members](/docs/en/api/operations/list-members/) and [pending invitations](/docs/en/api/operations/list-invitations/). Match normalized emails. Review rows without email separately. Skip existing and pending grants. Confirm the full recipient list and use [one request](/docs/en/api/operations/invite-member/) per remaining pair.

Record each `invitation.id` and `delivery` outcome. An `invitation_pending` response means an invitation already exists. Stop the affected company on `429` and respect `Retry-After`. After a lost reply check both lists before retrying. These requests commit independently. If you need to stop, withdraw each unwanted pending invitation by ID. An accepted invitation instead requires a separate member review.

### Temporary company access

For a fixed assignment add `"access_expires_at": "2030-07-01T00:00:00+02:00"` to the invitation. Use a future date with its UTC offset. The API returns UTC. This example ends access at the start of 1 July in Rome. Omission gives ongoing access. You can set a deadline on a `member`, `accountant`, `viewer` or `approver`. Owners and admins require ongoing access.

- `expires_at` is the last boundary for joining. It is the earlier of seven days or the access deadline, rounded down to the second. Accept before that instant. An old invitation cannot be used after replacement.
- `access_expires_at` is the end of the direct grant in both modes. At that instant it stops authorizing requests and disappears from `GET /v1/me`. A manager can still see the expired row and its version in `GET /v1/companies/{company}/members`. Inherited access, other companies, credentials and queued deliveries have their own rules.
- Read the current role, complete scopes and version. For version 3, send `If-Match: "3"` and the full role and scopes with `PATCH /v1/companies/{company}/members/{subject}`. Supply a future deadline to renew or `null` to make access ongoing. A wildcard or missing version for either operation yields `412`. Omitting the field preserves the current deadline. An expired grant requires explicit renewal or removal. Remove the old membership before issuing a fresh invitation to the same person.
- Clear cached company data when the deadline arrives. Reload the company list and drop pending edits if access changed. Acceptance, changes and removal enter the access log. The clock reaching the deadline does not generate another event.

## Review access before removing someone

Use `GET /v1/companies/{company}/access_report` in a company or account administrator’s session, including owners. API keys cannot read this report. Omit the mode header to review both environments for a real company. A sandbox or `OpenFatture-Mode: test` covers test operations only. The team, pending invitations and management grants are shared. Check `coverage.modes` and `coverage.account_keys` first. Only account administrators can see account credentials. `not_authorized` means an account administrator still needs to check them.

1. Find the person by `subject`. Read `company_status` alongside `account_role`. An expired or missing company role leaves independent account access intact. For the names behind IDs, consult the current [team roster](/docs/en/guides/team-e-studio/) separately.
2. Follow `created_by` to active keys and installations. Trace `parent_key` and `installation` to their children and `owner` to webhook endpoints. A creator’s departure does not end organizational credentials. Rotation can leave a second secret valid until `previous_expires_at` or `previous_until`. Review who may hold copies, even for credentials created by someone else.
3. Check `grant_active` separately from a webhook’s configured `status`. A subscription may remain enabled after its owner loses authorization. Pending invitations have the same authority check, with additional checks when accepted. Already accepted roles are independent.
4. Save the private snapshot only when needed. For integrity, remove `sha256` and encode compact JSON in UTF-8 with object keys sorted recursively and arrays in their original order. Compare its SHA-256 with the returned value. Anyone with the file can recompute it. Keep the expected digest separately if comparing evidence later.
5. Make the reviewed changes through the existing team, key, webhook and installation controls. Fetch a fresh report and verify again. The report neither changes access nor freezes it.

Two strongly consistent readings must agree on the reported fields. A concurrent change can produce `409 access_changed`. Refresh after checking your permissions. A pass exceeding 5,000 rows or 12 MiB of sources, or a response over 3 MiB, returns `422 access_report_too_large`. Use the individual lists and follow all cursors. The report omits email addresses, integration labels, callback URLs and credentials. Treat the remaining IDs and grants as confidential.

## Follow a list

The default limit is 25 items. Choose 1 to 100. Keep the same filters and headers and send `next_cursor` as `cursor` while `has_more` is true. Filtered pages may be short or empty. Encode the query once. On `invalid_cursor` restart from the first page and deduplicate by ID.

This helper expects a `get` function that preserves headers, checks the HTTP status and returns the parsed JSON. Use it with `pages(get, "/v1/invoices", { status: "draft" })` for example.

<a href="/docs/examples/http.mjs" download="http.mjs">Download the JavaScript helpers</a> to reuse this example and the XML reader.

```js
async function* pages(get, path, filters = {}) {
  const params = new URLSearchParams(filters);
  const seen = new Set([params.get('cursor')]);
  for (;;) {
    const page = await get(path + '?' + params);
    yield* page.data;
    if (!page.has_more) break;
    if (!page.next_cursor || seen.has(page.next_cursor)) {
      throw new Error('Invalid continuation');
    }
    seen.add(page.next_cursor);
    params.set('cursor', page.next_cursor);
  }
}
```

Lists may lag briefly. Immediately after a write prefer its response or a read by ID. See [errors and retries](/docs/en/api/errors/) for duplicate prevention and conflicts. Continue to [profiles, customers and products](/docs/en/api/records/).
