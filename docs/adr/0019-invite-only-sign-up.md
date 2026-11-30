# ADR-0019: Sign-up stays invite-only until onboarding, legal pages and the account decision exist

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-19 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ROAD-01
- **Roadmap items:** PR-15, PR-24, PR-30, PR-32, PR-50, OPS-F; open question Q-10

## Context

Opening public sign-up early would collect personal data without a privacy notice or a named controller (GDPR), and every extra user raises the cost of a later account migration ([ADR-0001](0001-aws-account-placement.md)) (ROAD-01).

## Decision

1. Sign-up is **invite-only**. The pre-sign-up trigger requires a valid invite code, stored hashed (`INVCODE#`) with a use count and an expiry.
2. The gate opens only when **all** of these hold (roadmap [§2.1.1](../roadmap.md#211-sign-up-hosted-only)):
   - onboarding is live (PR-30, PR-32);
   - the privacy notice, terms of service and DPA are published in Italian and English with a **named controller** (PR-24; the controller is open question Q-10);
   - the account decision D-01 is taken.
3. Opening the gate is an **owner-approved Identity deploy** (OPS-F). The preflight requires owner approval for that context key, and the build fails if controller placeholders remain while the gate is open.
4. Sign-ups through a platform activation link ([ADR-0017](0017-account-layer-and-platform-model.md)) use a signed token instead of an invite code. **While the gate is closed** this bypass is bounded, so that it cannot reopen the gate through the back door (roadmap §2.1.1):
   - only accounts that an operator has flagged `platform_pilot` can create activation links;
   - each flagged account has a cap on outstanding (unused, unexpired) links, 5 by default and operator-configurable;
   - the pre-sign-up trigger rejects a link token unless the gate is open or the issuing account is flagged;
   - activation-link users count toward the pilot population.

## Consequences

- The owner and reviewers receive invite codes for the pilot.
- Platform pilots need an explicit operator decision (the `platform_pilot` flag) before they can bring end-companies in.
- A moderated usability test with real forfettari is a human task before the gate opens.

## Sintesi (IT)

La registrazione resta solo su invito finché non sono pronti l'onboarding, le pagine legali in italiano e inglese con un titolare del trattamento indicato, e la decisione sull'account AWS. L'apertura è un deploy dello stack Identity approvato dal proprietario. Finché la registrazione è chiusa, i link di attivazione sostituiscono il codice d'invito solo se emessi da un account che l'operatore ha abilitato (`platform_pilot`), con un limite di link aperti per account; chi si registra così conta tra gli utenti della fase pilota.
