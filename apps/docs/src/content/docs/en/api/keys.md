---
title: API keys and delegation
description: Choose permissions for a CRM, an invoicing service or a practice. Issue a test key, delegate staff provisioning and rotate a secret.
sidebar:
  order: 2.5
---
Start with one company, one application and one **test** key. Name the key after the process that uses it, for example `CRM Milano · staging`. A separate key per integration lets you stop or rotate one connection without interrupting the rest.

For a hosted S.r.l. example with PHP, TypeScript or curl, [send a first test invoice](/docs/en/api/first-sale/).

## Choose who can do what

| Job | Suggested access | What stays separate |
| --- | --- | --- |
| Commercialista reviewing several clients | Invite the person as `accountant` in each company | No shared password, issuance or team management |
| CRM syncing clients | `customers:write` | Cannot read invoices |
| Order system preparing drafts | `invoices:write` and `customers:read` for saved customer IDs | No numbering or submission |
| Billing specialist issuing approved drafts | `invoices:issue` | Reads invoices and fixes numbers. No draft edits or submission |
| Dispatch worker | `invoices:send` | Queues a finalized ID without reading the full invoice |
| [Connect a preservation provider via API](/docs/en/api/preservation-integrations/) | `exports:read`, `invoices:read`, `received_invoices:read` | Read-only preparation. No deposit or journal writes |
| [Delivery notes](/docs/en/api/delivery-notes/) | `delivery_notes:read`, `delivery_notes:write` or `delivery_notes:issue` | Preparing or numbering a DDT also requires `customers:read`. |
| [Foreign purchases](/docs/en/api/foreign-purchases/) | `self_invoices:read` or `self_invoices:write` | Also grant `company:read`. No live filing. |
| [Recurring invoices](/docs/en/api/recurring-invoices/) | `recurring_invoices:read` or `recurring_invoices:write` | Also needs invoice read. To generate drafts add `invoices:write` and `customers:read`. |
| [Quotes](/docs/en/api/quotes/) | `quotes:read`, `quotes:write` or `quotes:decide` | Separate the decision from preparation. Conversion also requires `invoices:write`. |
| [Statement import](/docs/en/api/statements/) | `statements:write`, `collections:read`, `invoices:read`, `received_invoices:read` | No cash posting or bank connection |
| Invoice lookup | `invoices:read` | No changes. First live XML release needs issuance rights |
| HR service onboarding assistants | Management key with `members:invite` and a narrow grant ceiling | Cannot grant an admin role or use invoice routes |
| Credentials service | Management key with `keys:create`, `keys:read`, `keys:rotate` | Can rotate its own children. Revocation is a separate right |

Use [the reference](/docs/en/api/reference/) to search by permission, such as `invoices:issue`. A write permission includes reading that resource. Issuance also includes reading. A send-only key cannot fetch invoices or use `finalize: true` on a draft. An invoice reader sees party data on the invoice. Resolving a supplied customer ID against the address book also needs customer read access.

## Try five services on one invoice

[Start the local pilot](/docs/en/api/quickstart/#start-the-pilot). In a second terminal at the project root, run the example with Node.js 22.12 or later.

```sh
npm run pilot:keys
```

You can also <a href="/docs/examples/team-keys.mjs" download="team-keys.mjs">download team-keys.mjs</a>, inspect it and run `node team-keys.mjs`. The script uses Node built-ins and the disposable API on `127.0.0.1`. It ignores any real API key. Use the same `API_PORT` as your pilot if you changed the port.

1. The local owner creates a test-only RF19 sandbox and a management key. The provisioning service uses that key to issue five temporary credentials and to create and withdraw an invitation with email disabled.
2. The CRM saves the customer. The order system drafts the invoice. Billing confirms the total and assigns a number. Dispatch receives only the ID, total and version. Provisioning rotates the archive key. The archive polls the invoice with its new key until it sees simulated delivery.
3. Four expected `403` responses confirm the boundaries. Provisioning and the CRM cannot list invoices. The order system cannot issue. Dispatch cannot read the document.

Look for `"status":"delivered"`, `"total":"1042.00"` and `"livemode":false`. Open the returned company in **Studio**. In **Developers**, the archive and management keys show as revoked. The other four keys are disabled because their parent was revoked. **Team → Activity** shows the changes until the local API restarts.

## Generate a key in the dashboard

1. Open a business in **Studio** and choose **Developers**. You need owner or admin access. For synthetic data, [create a sandbox](/docs/en/guides/registrazione-e-configurazione/) first.
2. Keep **This business** selected. Check the company ID. **Entire account** is available to account administrators and owners. Its keys reach current **and future** companies in that account, even if you open the tab from a sandbox.
3. Choose **Generate key**. Give it a name and keep **Operational**, **Test** and **90 days** for a first read. The initial selection grants only `invoices:read`. **Permission preset** replaces that selection. Review each resource and check issuance and sending separately.
4. Choose **Review access**. Verify the target ID, environment, exact permissions and expiry. Confirm broad access if prompted. Choose **Generate key** and **Copy secret**. Store it in your server’s secret manager before closing the window. A key ID or the four visible characters cannot authenticate a request.
5. Inject the secret as `OPENFATTURE_API_KEY`. Copy the **Check key** example from **First request** into your server environment. Verify `credential.company`, `livemode` and `scopes`. With an account key, verify `credential.account` and expect a null company. The invoice example selects this business and explicitly requests test mode.

You can choose 30, 90 or 365 days, enter a future date in your browser’s local time, or choose **No expiry**. The review shows Rome time. A non-expiring credential needs an explicit rotation schedule. **Restrict for an AI agent** clears incompatible permissions for issuance, sending, profile edits and company creation.

**Management** is a separate choice for a company owner. Select the administrative actions first. For invitations, membership changes and delegated keys, set **Maximum permissions to delegate**. For key creation or rotation, also check the permitted environments. The test-only restriction for child keys does not limit a person’s membership to test data.

To replace a secret, open **Details and permissions** to verify the ID, then **Rotate secret**. Set the overlap to zero for a suspected leak. Use **Revoke key** to stop every version. If you lose the response, refresh the list before trying again. A repeated request can return `secret_already_issued`. Rotate the listed key to recover access.

## Investigate a request

Open **Developers → This business → API request log** in the environment where the company key runs. On the server, [trace a request](/docs/en/api/requests/#record-one-api-call) by adding `OpenFatture-Trace: record`. Start with `GET /v1/me` in test mode.

1. Enter the complete response `Request-Id` to look up that call. Alternatively, filter by public key ID (`key_…`) or OpenAPI operation name and optionally HTTP method and status. Continue past empty filtered pages.
2. Expand a result to inspect the key ID, time, expiry and any idempotent replay. Select **Calls with this key** to look for related failures. The list is limited to the selected business and environment. Entries expire after seven days.
3. For pilot feedback, review the diagnostic note and copy it if useful. Include the behaviour you expected and a short synthetic example. The email link opens your email app without pre-filling the request details. Never send secrets, personal details, invoice contents or attachments.

## First key over HTTP

A signed-in owner or admin can [create a company credential](/docs/en/api/operations/create-api-key/). Send `OpenFatture-Company` with the company ID. Use the session access token for this initial request. The [local pilot](/docs/en/api/quickstart/) uses `Bearer demo` on loopback. Keep tokens out of URLs, logs, client-side code and browser storage.

```http
POST /v1/api_keys HTTP/1.1
Host: api.openfatture.com
Authorization: Bearer <session-access-token>
OpenFatture-Company: <company-id>
Idempotency-Key: <unique-request-id>
Content-Type: application/json

{
  "name": "CRM Milano · staging",
  "mode": "test",
  "scopes": ["customers:write", "invoices:write"],
  "expires_at": "2030-01-01T00:00:00Z"
}
```

Choose a future timestamp with a time zone. Set `expires_at` to `null` explicitly for no expiry. The `201` response contains `key`, the metadata, and `secret`, returned once. Store the latter in your server’s secret manager immediately. Give the app only its own credential. Use a fresh idempotency value for each issuance or rotation and keep it for retries. Repeating the same request within 72 hours returns `409 secret_already_issued`. If the first response was lost, inspect the list and rotate the key.

With the secret injected as `OPENFATTURE_API_KEY`, confirm the account, company, permissions and mode before making a write. This Node.js example prints only the metadata.

```js
const token = process.env.OPENFATTURE_API_KEY
if (!token?.startsWith("of_test_")) throw new Error("Expected a test key")
const base = "https://api.openfatture.com/v1"
const headers = { Authorization: `Bearer ${token}` }
const result = await fetch(`${base}/me`, { headers, redirect: "error" })
if (!result.ok) throw new Error(`HTTP ${result.status}`)
const { credential } = await result.json()
if (credential.livemode !== false || !credential.company) {
  throw new Error("Expected a test company credential")
}
console.log(credential)
```

The API also accepts HTTP Basic with the key as username and an empty password. A company key supplies its company and mode. An **account key** requires `?owner=account` on all key-management calls and an account administrator session. It can reach current and future companies under the account, subject to its scopes. On data requests it needs `OpenFatture-Company`. Use a company key when one company is enough.

## Operational permissions

| Scope | Granted actions |
| --- | --- |
| `company:read` / `company:write` | Read company and fiscal profile / edit permitted settings and profile. Test and live restrictions still apply |
| `customers:read` / `customers:write` | Read / manage customers |
| `products:read` / `products:write` | Read / manage catalogue items |
| `invoices:read` | List, retrieve, preview, validate, see summaries, transmissions and available XML |
| `invoices:write` | Read, create, update and delete eligible drafts |
| `invoices:issue` | Read, finalize, reopen, void and release the first live XML where lifecycle rules permit |
| `invoices:send` | Submit a finalized invoice and use the test notification helper |
| `received_invoices:read` | List incoming supplier files and retrieve the original XML in live mode. Grant this permission separately |
| `companies:read` / `companies:write` | Account keys only. List / create companies. Select both if the integration needs both |

`of_test_` uses simulated delivery. `of_live_` accesses live data. **Only verified companies with an active SdICoop connection can send live invoices.** A key never activates a company. Review [the live workflow](/docs/en/api/sdicoop/) first. Developer sandboxes have test mode only. Set `agent: true` for a constrained automated agent. This disallows issuance, sending and company or account writes at creation. Use [the invoice walkthrough](/docs/en/api/invoices/) for expected totals, state checks and retries.

## Provision people and keys

Only a **company owner** can create or rotate an `of_manage_` key. Management credentials have no data mode. Omit `OpenFatture-Mode`. They cannot use business, VAT or XML endpoints, create account or management keys, or accept an invitation. They can identify themselves at `/v1/me`.

For example, the owner can send this body to `POST /v1/api_keys` to let an internal service invite assistants and issue test-only credentials for them.

```json
{
  "name": "Staff provisioning",
  "kind": "management",
  "scopes": ["members:invite", "keys:create", "keys:read", "keys:rotate"],
  "grantable_scopes": ["company:read", "customers:read", "products:read", "invoices:write"],
  "grantable_modes": ["test"],
  "expires_at": "2030-01-01T00:00:00Z"
}
```

Use the resulting management secret in the Authorization header. An [invitation request](/docs/en/api/operations/invite-member/) looks like this.

```http
POST /v1/companies/<company-id>/invitations HTTP/1.1
Host: api.openfatture.com
Authorization: Bearer <management-key>
Content-Type: application/json

{
  "email": "giulia@example.invalid",
  "role": "member",
  "scopes": ["company:read", "customers:read", "products:read", "invoices:write"],
  "send_email": true,
  "locale": "it"
}
```

The same management key can call `POST /v1/api_keys` with an operational body such as `{"name":"Order import","mode":"test","scopes":["invoices:write"],"expires_at":"2029-01-01T00:00:00Z"}`. A child cannot outlive its parent. Choose future dates for both. The mode ceiling applies to keys. **Human memberships apply to both modes**, even when a management key can create test keys only.

| Management scope | Boundary |
| --- | --- |
| `members:read` | View the company roster and pending invitations |
| `members:invite` | Invite or withdraw a pending invitation within the ceiling |
| `members:write` | Change or remove a non-privileged member. Both current and proposed permissions must fit |
| `keys:read` | Inspect operational credentials, including last use and parent ID |
| `keys:create` | Issue operational children within the permitted scopes, modes and lifetime |
| `keys:rotate` | Rotate only this management key’s own children |
| `keys:revoke` | Revoke **any operational key of this company**, including a key another service created |

A management grant can cover scoped employees. Viewer and accountant roles require all four read grants. Admins, owners, approvers, legacy unscoped employees and inherited account roles are protected. Invitations last up to seven days and need the recipient’s verified mailbox. The optional `access_expires_at` can shorten this window. Acceptance creates an independent human grant that survives key rotation and revocation. Set its deadline before inviting. A separate pilot signup code may be required. See [people and roles](/docs/en/api/requests/).

## Rotate or offboard

1. [List keys](/docs/en/api/operations/list-api-keys/) and identify the correct ID by name, `last4`, company and mode. Check `parent_key`. The last-use timestamp can lag by one minute.
2. [Rotate](/docs/en/api/operations/roll-api-key/) with the quoted version in `If-Match`, a new idempotency value and `{"overlap_hours":24}`. Install the new secret, test `/v1/me` and move traffic. Old and new secrets share the same ID. Rotation preserves permissions and expiry. A further rotation ends the oldest overlap.
3. For suspected exposure, [revoke](/docs/en/api/operations/revoke-api-key/) immediately or use a zero-hour rotation. Revocation invalidates both secrets for new requests. An expired, disabled or revoked key cannot be rotated.
4. Removing a person leaves company keys intact. Review the keys they could access. Revoking a management key disables its children and prevents acceptance of its pending invitations. Review already accepted memberships separately. Human admins can inspect [30 days of company access changes](/docs/en/api/operations/list-access-events/).

On `401` check expiry, revocation and the prefix. On `403` compare the required permission and delegation ceiling. A different tenant’s resource can appear as `404`. Refresh metadata after `412`. See the [error guide](/docs/en/api/errors/) for request IDs and retry guidance.

See [Webhooks and event recovery](/docs/en/api/webhooks/) for `events:read`, `webhooks:write` and `webhooks:replay`.

For an external provider, [connect an app](/docs/en/api/apps/) first and issue each key from that installation. This lets you disable them together.
