---
title: Your team and Studio
description: Invite employees or an accountant, split drafting from dispatch, switch between a personal P.IVA and client companies, and review access.
sidebar:
  order: 2.5
---
Use one sign-in for your own business and for each client that invites you. You can own a P.IVA, administer one company and review another as a commercialista. The role shown beside a business applies **only to that business**.

## Join a client

1. Ask the client to invite your sign-in email address. An invitation lasts up to seven days. A shorter access term also shortens the invitation. Check the acceptance deadline and the access end separately. The optional email points to sign-in. It contains no access code.
2. Sign in at `/login` with the matching verified email. If you need a new account during the pilot, you also need a separate [sign-up code](/docs/en/guides/registrazione-e-configurazione/).
3. Review the business and role in **Your invitations** on Home, in **Studio**, or above the setup choices if this is your first business. Choose **Accept and open**. Decline an unexpected invitation. You can join before registering your own business.
4. Open **Studio** to switch between clients. Search by business name or company ID, or filter by role. Choose **Open**, then check the name and role before working. To enter a personal P.IVA, choose **Add another business**.

Studio shows up to eight businesses per page. The annual figures show drafts, issues to review and the value of numbered documents. Test and production views keep their figures separate. Rejected and failed transmissions need attention. Totals include numbered documents with these outcomes. They exclude voids and drafts and do not measure cash received. Check any partial-result warning. Restricted figures and unavailable figures are never counted as zero.

### Work through a client’s reviews

Accountants see pending work on Home. In Studio each business shows the queues you can read. In production, the current business opens first. Choose **Show production figures** on another active client to check that client’s access and counts. Opening the client’s documents can require a second confirmation of which business you want to enter. Test-only businesses have no production figures.

- **Transmission exceptions** opens the follow-up list. Unassigned and assigned cases are separate. A failed or delayed transmission can appear here even if it is outside the annual summary.
- **Supplier reviews** opens search. Filter by status or cost category. Missing metadata is a count of files. A file can contain multiple pending or held documents. Category reviews concern approved purchases. Those counts can overlap.
- **Partial count** means more pages are available. Choose **Count the next page** until you reach the end. Incomplete files may have more documents, even on the last page. After a change choose **Refresh counts** to restart from page one. Verify the source before acting.

### When a client is missing

- **No notification arrived.** Use **Refresh** in **Your invitations** or reload the page if the panel is hidden. Check that the client invited the verified address you use to sign in. Email is optional. Ask the client to withdraw a mistyped invitation and issue a new one.
- **The invitation is visible but you cannot join.** An expired or withdrawn invitation no longer works. The person or management key that invited you must still have permission. If the company already appears in Studio, ask the owner to edit your existing access.
- **The company is visible but figures are missing.** Clear any role filter, open the correct company and check your role. For a custom employee role, the owner can add invoice read access. You can refresh Studio after the change. The workspace also checks for new permissions on focus and every minute while active.

For large practices, the inbox shows up to 100 pending invitations. Studio includes up to 1,000 account and company memberships per person and up to 1,000 businesses per administered account.

## Build a review dashboard by API

Read a single business and mode at a time. These GET requests return counts without supplier names, document IDs, employee IDs, amounts or originals. They use the same read permissions as the underlying work.

| Request | Scope | Count |
| --- | --- | --- |
| [GET /v1/purchase_inbox/summary](/docs/en/api/operations/get-purchase-inbox-summary/) | `received_invoices:read` | `pending` and `held` concern document reviews. `unclassified` and `reopened` concern approved purchases. |
| [GET /v1/transmission_exceptions/summary](/docs/en/api/operations/get-transmission-exception-summary/) | `invoices:read` | `open` cases await assignment. `acknowledged` cases already have an owner. The reasons count those same unresolved cases, including outstanding customer notices after MC. |

Each response covers a **page**. Supplier files can have several bodies or a single file-wide review. `missing_metadata` counts files without a reference. If `incomplete_files` is positive, check the [supplier inbox](/docs/en/api/purchases/) for additional bodies. The transmission count examines only invoices with transmission history, one current attempt per invoice. A page may contain zero exceptions and still have a successor.

Use a server-side test key with both scopes for this Node.js 22 example. For a single permission keep just the matching call. The example stops without returning a partial total after 100 pages or any error.

```js
const token = process.env.OF_TEST_KEY
const company = process.env.OF_COMPANY
if (!token?.startsWith('of_test_') || !/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/.test(company)) throw Error('OF_TEST_KEY / OF_COMPANY')

async function counts(resource) {
  const sums = {}
  const seen = new Set()
  let cursor
  for (let n = 0; n < 100; n++) {
    const url = new URL('https://api.openfatture.com/v1/' + resource + '/summary')
    if (cursor) url.searchParams.set('cursor', cursor)
    const result = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000), headers: {
      Authorization: 'Bearer ' + token, 'OpenFatture-Company': company,
      'OpenFatture-Mode': 'test', 'OpenFatture-Version': '2026-12-01',
    } })
    if (!result.ok) throw Error(String(result.status))
    const row = await result.json()
    if (row.company !== company || row.livemode !== false || row.has_more !== !!row.next_cursor) throw Error('scope / page')
    for (const [field, count] of Object.entries(row.page)) {
      if (!Number.isSafeInteger(count) || count < 0) throw Error('count')
      sums[field] = (sums[field] ?? 0) + count
    }
    if (!row.has_more) return sums
    cursor = row.next_cursor
    if (seen.has(cursor)) throw Error('cursor')
    seen.add(cursor)
  }
  throw Error('incomplete')
}

console.log(await counts('purchase_inbox'))
console.log(await counts('transmission_exceptions'))
```

Keep cursors separate by route, business and mode. Each page has an `observed_at` time. A receipt can change the next page while you work. Refresh from the start to check current work, and use a [saved monthly report](/docs/en/api/period-exports/) for a reproducible close.

## Invite and assign work

In the chosen business, open **Team → Invite a person**. Enter the colleague’s email, choose a role and review the permissions. Send the optional notification or ask them to sign in directly. If mail submission fails, the invitation is still in the app. A company can create up to 20 invitations per UTC day. To change one, withdraw it in **Pending invitations** and send a new one.

| Role | What it allows |
| --- | --- |
| Owner | All company actions, including appointing admins, granting co-ownership to an existing member and managing management keys |
| Admin | Manage company data, operational credentials and ordinary members. Cannot promote a member to admin or owner |
| Employee | Only the permissions selected for the job. The initial preset permits drafting and reading the profile and catalogues |
| Billing manager | Manage customers, catalogue items, drafts, issuance and dispatch. Can read the profile |
| Accountant | Read profile, customers, catalogue and invoices across the businesses that granted this role |
| Viewer | Read the same company data without editing |

Membership covers **test and live** for that company. An owner with a verified direct mandate enters the production workspace for an active personal RF19 business or [limited company](/docs/en/guides/srl/). In the test workspace, [Check live SdI records](/docs/en/guides/srl/#check-live-records-after-cutover) opens a separate read-only view.

Standard company roles can consult both outgoing invoices and incoming files. For a scoped employee, outgoing lookup requires `invoices:read` or its implied read through `invoices:write` or `invoices:issue`. Sending alone grants no lookup. Supplier files require the separate **Read incoming invoices** permission (`received_invoices:read`), which the employee read preset omits. This permission also gives access to incoming originals through the API. Only grant it to people who may read those files.

The hosted API can send real invoices only for verified, enabled companies. A developer sandbox has test data only. Give a service a [scoped API key](/docs/en/api/keys/) when you want access to one environment.

### Work in production as a team

On Home, check the business name, ID, role and expiry. Choose **Open production workspace** for the selected business. This is available to a signed-in colleague with at least one readable section once the business has a verified, active direct mandate. A sandbox has no production area. An owner goes straight to the active workspace.

After a reload or a change to your grant, check the business again. The app asks before reopening a production section. A link without a current business selection grants no access. Each request still needs permission. Preparation, numbering and transmission remain separate.

For example, one employee can work only on supplier files with `received_invoices:read`. Add `received_invoices:review` to allow purchase decisions. No sales or tax profile access is necessary. For an accountant, use the read-only **Accountant** role and set an assignment end date where appropriate.

For a commercial reviewer, give an employee only `quotes:decide`. They can read [quotes](/docs/en/api/quotes/), see the personal and pricing details on each one, download its PDF and record the outcome. They cannot browse invoices, create a draft or open the customer directory with that permission alone.

### Invite a group

Open **Team → Group invitations**. Enter one email address per line. Only businesses you manage can be selected. Choose the businesses, one role, any employee permissions and the end date. Each address receives a separate invitation to every selected business. Choose a smaller group when the assignments differ. The app starts with read access to company, customers, catalogue and invoices. You can assign billing, a narrower employee role, an accountant or a viewer. Handle administrator and owner changes individually.

For example, add two accountants to three businesses by selecting those three and entering two addresses. The preview has six rows. Check each business ID and which environments it covers. One business can be a sandbox while the next allows work in production. In-app invitations are the default. Request email explicitly if useful. The browser allows 20 rows per review. Each company also has its own 20-per-UTC-day quota across all invitations.

Preview is read-only. The app checks available member emails, including expired grants, and pending invitations. Some older memberships and account roles lack email. Check those separately. Review again after any change. Acceptance cannot overwrite existing access. At confirmation the app rechecks the directories, session and authority. Each row is independent.

You can stop after the current request. Leaving the page stops the remaining requests. Completed invitations remain active. If an outcome is uncertain, check **Pending invitations**, **People** and **Activity** for that business before starting again. Email submission and final delivery are distinct.

### Temporary staff and accountants

Use **Access duration → Set an end date** to give someone a fixed assignment. Enter the date and time in Rome even when your browser is in another time zone. Review the displayed instant before saving. Choose another time if the clock skips or repeats an hour. To include a whole working day, choose midnight at the start of the following day.

The pending list and the recipient’s inbox show the deadline for acceptance and, for a temporary assignment, the end of access. The accepted grant appears in Studio. The deadline covers both environments of that business. When it arrives the workspace closes. Save unfinished work in advance. Access to other clients and independent account administration continue.

Use **People → Edit access** to keep an existing term or set a new date. An expired membership remains listed so you can renew it. To remove an existing deadline, explicitly confirm **No end date**. Owners and admins require ongoing access. Review keys, apps and account roles separately before considering an assignment closed. [API request examples](/docs/en/api/requests/) cover versioned updates.

## A three-person billing desk

| Person | Grant these employee permissions | Check the result |
| --- | --- | --- |
| Assistant | **Draft preparation**, optionally set Customers to **Write** | Can prepare a draft. Cannot allocate a number or send. Without customer write access, enter a one-off recipient on the invoice |
| Issuer | **Issue, reopen and void** | Can review and finalize the draft without changing it. Choose **Finalize without sending** |
| Dispatcher | **Dispatch only** | Enter a numbered invoice ID on Home and confirm the test submission. Include invoice read access if the person also needs the invoice list and timeline |

Writing includes reading the same resource. Issuance includes reading invoices. An invoice reader sees the recipient on that invoice. Address-book access is separate. An employee can delete only their own unnumbered drafts. A colleague with just **Catalogue → Write** can maintain prices independently. Existing invoice lines keep their saved prices. These permissions support a handoff, with no automatic second-person approval rule.

For a **production** handoff, the assistant can use `invoices:write` alone for a basic draft. Give the issuer `company:read` and `invoices:issue`. Give the dispatcher `company:read`, `invoices:read` and `invoices:send`. The browser requires a readable issuer and document for both confirmations. The ID-only dispatch shortcut above is for Test. A send-only API grant remains distinct from this browser flow.

## Review or end access

- In **Team → People**, choose **Edit access**. Review any existing role before saving. For legacy employees, saving replaces the former general privileges with explicit permissions. Only an owner can grant or change a privileged role. Confirm promotion explicitly.
- **Account access** is inherited across businesses owned by the account. Company administration cannot remove inherited access or change your own role. Review the account administrator separately.
- **Remove access** affects that one business. Check [company keys](/docs/en/api/keys/) separately. They belong to the organization and continue to work after the creator leaves.
- **Activity** shows the last 30 days of changes to company keys, people and invitations, with actor and target IDs. If someone else changed a record first, refresh and check the new details before saving again.

For programmatic administration, see [members and invitations](/docs/en/api/requests/) and [management keys](/docs/en/api/keys/).

### Check what remains after a departure

1. Open **Team → Access review** and verify the business name and ID. Select **Review access**. For a real company this includes both production and test. Read the note about account keys. A company admin may need a separate check by the account owner.
2. Filter by person. For current members you can match the email on screen. Someone who has already left can still appear by ID through linked keys, installations, invitations and webhook subscriptions. The report follows management keys to their children. Review any other credentials the person may have held separately.
3. Check inherited roles first. A company grant can end while the account role still provides access. Verify each integration owner and the permissions on its webhook. Replace or revoke shared credentials following the [key rotation guide](/docs/en/api/keys/). Remember any overlap for previous secrets.
4. **Refresh review** after changes. **Download full JSON** checks permissions and the report again. If a grant changed, review the new report before trying again. The file always contains the entire visible company inventory, including when a person is selected. Screen-only email labels stay out of the file. Restrict its distribution. [Report fields and checksum verification](/docs/en/api/requests/#review-access-before-removing-someone).
