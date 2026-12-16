# ADR-0029: Company teams, verified invitations and employee permissions

- **Status:** Accepted
- **Date:** 2026-12-16
- **Roadmap items:** [Section 5.2 and the team portion of PR-33](../roadmap.md)
- **Related decisions:** [Account model](0017-account-layer-and-platform-model.md), [pilot registration](0019-invite-only-sign-up.md), [audit outbox](0028-events-outbox-stream-router-and-audit-archive.md)

## Context

A professional can own an activity, issue invoices for a second company and review the accounts of a third. Granting access to a whole account would expose every company under it. A practice needs a portfolio of the companies each person can already access. It has no additional authority over those companies.

## Decision

1. A membership is specific to one company, shared between its modes. Account administrators keep their inherited access. The current user's company list combines both sources and reports the more powerful role once. Only company owners can give or change an admin or owner role. Elevate an existing teammate to co-owner after they accept. No self-editing. Account roles cannot be withdrawn through company administration.
2. The access check reads the current membership on every request. Explicit employee grants narrow the `member` role. A new member defaults to reading the company and catalogues and editing drafts. Legacy role-only memberships keep their prior permissions until edited. Every grant is named. Drafting, issuing and submitting are separate decisions. Issuing covers numbering, reopening, voiding and first live XML release. Issuing or writing implies reading the resource. Submitting alone reveals only submission metadata.
3. Invitations have one active slot per company and normalized address and a seven-day expiry. The slot, a per-company ID lookup, a mailbox pointer, a daily counter, an event and an audit record commit together. The inbox requires the verified address from the configured [Cognito UserInfo endpoint](https://docs.aws.amazon.com/cognito/latest/developerguide/userinfo-endpoint.html), matched to the authenticated subject. Lowercase and trim the address. Preserve plus tags and dots. No email-based account discovery is exposed to the inviter.
4. The invitation ID is a locator. The optional fixed email contains only a sign-in link. A second registration gate remains in effect throughout the pilot. Batch mail and custom text are unsupported. The notification runs after commit. A failed submission returns `delivery: unavailable` and leaves the invitation usable in-app. The API role can invoke [SES SendEmail](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html) only for the configured domain, sender and configuration-set resources.
5. The transaction verifies the grantor's authority, the company, the pending invitation and both absent membership edges on acceptance. Removing an administrator invalidates acceptance of their outstanding grants while they lack authority. Cancel and reissue to change grants. Every change checks the prior role, membership creation time, version and reverse edge. A simultaneous owner change cannot remove the acting owner's authority unnoticed. Events and audit entries omit email addresses.

## Consequences

Portfolio lists are bounded to 1,000 membership pointers and 1,000 company links per account. The inbox shows at most 100 current invitations. The membership list supports signed cursors. No migration, table scan or new secondary index is required. Account owners who created a company retain inherited access. Offboarding them requires account administration. Removing a person does not rotate company credentials. Invoice readers can see the saved invoice's party details. Separate the invoice grant from address-book management.

The approach follows [OWASP's authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) on default denial and per-request authorization. The role presets and resource-level settings take inspiration from [Fingerprint's roles and permissions](https://docs.fingerprint.com/docs/roles-permissions). Fiscal approval workflows and live transport are separate work.

## Sintesi (IT)

Ogni persona può avere ruoli diversi per attività. Il ruolo di collaboratore consente di separare la preparazione delle bozze, la finalizzazione e l’invio. Il titolare può nominare un altro titolare dopo l’accettazione. L’invito scade dopo sette giorni e richiede l’indirizzo verificato del destinatario. L’email rimanda all’accesso e non contiene segreti. Il codice di registrazione del progetto pilota rimane separato.
