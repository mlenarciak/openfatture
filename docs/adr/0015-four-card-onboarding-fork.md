# ADR-0015: A four-card onboarding fork with one API contract

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-15 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** UX-01, UX-02, UX-03, FISC-03
- **Roadmap items:** PR-08, PR-17, PR-25, PR-30, PR-32 (flags `onboarding.pathO`, `onboarding.pathS`)

## Context

- Between the forfettario and the SRL sits the **ordinario individual** (a professional or a sole trader under RF01). Collapsing that group into the SRL path misconfigures withholding [R:ux-benchmark §7.4].
- Withholding depends on whether the issuer is a professional or a business, not on the regime alone (FISC-03).
- Studi associati and associations need withholding and cassa without a REA block (UX-03).
- Developers need sandbox companies without a fiscal identity (UX-02).

## Decision

Step 1 of onboarding asks "Chi emette le fatture? / Who issues the invoices?" with four cards (roadmap [§2.1.2](../roadmap.md#212-onboarding-fork-chi-emette-le-fatture--who-issues-the-invoices)):

| Card | Path | Effect |
| --- | --- | --- |
| Partita IVA forfettaria / Flat-rate VAT number | F | RF19 defaults; two screens to the first invoice, then cockpit cards (UX-01) |
| Ditta individuale o professionista / Sole trader or professional | O | RF01 and VAT defaults |
| Società, studio associato o ente / Company, partnership of professionals or entity | S | RF01, series, team roles, approvals; extended legal-form list; REA only for forms in the Registro Imprese |
| Sto integrando OpenFatture / I'm a developer | D | Sandbox-only companies with synthetic, checksum-valid identities and a test key on the next screen |

- Paths F and O ask **"professionista o impresa?"** (`activity_kind`), which drives withholding, cassa and the c.67 wording.
- Side doors: "Non so", "Non ho ancora la P.IVA", a commercialista waitlist, and "Altro regime (es. minimi RF02)", which is recognised but not issued in v1 ([ADR-0016](0016-v1-1-deferrals.md)).
- **The API contract is identical across segments.** The segment changes defaults, the dashboard, the AdE checklist and the onboarding questions only.

## Consequences

- Paths O and S ship behind feature flags until PR-32, so `main` never shows a half-built path.
- Developer sandboxes can never be activated for live ([ADR-0005](0005-test-and-live-partitions.md)).

## Sintesi (IT)

L'onboarding parte da una scelta tra quattro schede: forfettario (F), ditta individuale o professionista in regime ordinario (O), società/studio/ente (S) e sviluppatore (D, solo sandbox con identità sintetiche). In F e O si chiede "professionista o impresa?", che determina ritenuta, cassa e diciture. Il contratto dell'API è lo stesso per tutti i segmenti.
