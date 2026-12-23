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

Studio shows up to eight businesses per page. Each row has its own test figures for the current year, including drafts, issues to review and the value of numbered documents. Rejected and failed transmissions need attention. Totals include numbered documents with these outcomes. They exclude voids and drafts and do not measure cash received. Check any partial-result warning. Restricted figures and unavailable figures are never counted as zero.

### When a client is missing

- **No notification arrived.** Use **Refresh** in **Your invitations** or reload the page if the panel is hidden. Check that the client invited the verified address you use to sign in. Email is optional. Ask the client to withdraw a mistyped invitation and issue a new one.
- **The invitation is visible but you cannot join.** An expired or withdrawn invitation no longer works. The person or management key that invited you must still have permission. If the company already appears in Studio, ask the owner to edit your existing access.
- **The company is visible but figures are missing.** Clear any role filter, open the correct company and check your role. For a custom employee role, the owner can add invoice read access. You can refresh Studio after the change. The workspace also checks for new permissions on focus and every minute while active.

For large practices, the inbox shows up to 100 pending invitations. Studio includes up to 1,000 account and company memberships per person and up to 1,000 businesses per administered account.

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
