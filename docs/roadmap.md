# OpenFatture roadmap: master product plan v2

> **Italiano:** una sintesi in italiano è in [roadmap.it.md](roadmap.it.md).

- **Status:** final plan, adopted on 2026-11-30. Every decision is recorded as an ADR in [`docs/adr/`](adr/README.md). Progress is tracked in [issue #2](https://github.com/mlenarciak/openfatture/issues/2).
- **Repo baseline:** `mlenarciak/openfatture`, `origin/main` at `39c5ae6` (PR #1 merged, CI green). Every PR starts with `git fetch` and a baseline check (PR-02).
- **What this file is:** the in-repo copy of the master plan written during the overnight planning run, **sanitised for publication**. Account identifiers, the pilot user's personal situation, commercial terms beyond public list prices and concrete secret names (only generic patterns remain) are removed or generalised. "The operator" is the party that runs the hosted service at `openfatture.com` and holds the Aruba reseller Premium account; "the owner" is the project owner who approves owner-gated deploys and decisions.
- **Inputs:**
  - plan v1;
  - an adversarial review (6 blockers, 34 major, 20 minor findings);
  - nine research reports: `fattureincloud-api`, `aruba-api`, `fatturapa-sdi-rules`, `forfettario`, `ade-setup`, `dx-benchmark`, `ux-benchmark`, `repo-map`, `aws-live-state`, cited as `[R:<key> §n]`. The reports are internal planning artifacts and are not published in this repository; the primary sources behind them are listed in §12;
  - the repo (`infra/src/data-stack.ts`, `infra/src/application-stack.ts`, `infra/src/custom-domain.ts`, `infra/src/app.ts`, `docs/deployment.md`).
- **Review response:** every review finding is either applied here or rebutted with evidence in [roadmap-review-response.md](roadmap-review-response.md). Review finding IDs are cited inline as `(SEC-01)`, `(API-04)` and so on, so each change can be traced.

### How to read the fiscal claims

| Tag | Meaning |
| --- | --- |
| **[V]** | Verified by a research agent against a primary source (law, AdE or INPS document, official XSD or spec) |
| **[S]** | Agreed by several secondary sources |
| **[U]** | Uncertain. The product **must not** hard-code it: it ships as a configurable default, shows a visible warning, and is listed in the fiscal uncertainty register (§3.9) |
| **[P]** | Pending legislation. Not law on 2026-11-30 |
| **[reviewer, unverified]** | Raised by the reviewer from practice and not checked against a primary source. Treated as [U] and put to the commercialista |

Rule of the plan: when fiscal correctness and breadth conflict, correctness wins. Anything [U] or [P] is guarded by a warning, never applied silently.

### What changed from v1 (summary)

The full finding-by-finding table is in [roadmap-review-response.md](roadmap-review-response.md). The changes that reshape the plan:

1. **Proof of P.IVA control before any provider transmission** (SEC-01). Companies carry a `vat_verification` state. Aruba bindings, automated live transmission, system emails to third parties and inbound VAT routing all require `verified`.
2. **A platform model from day one** (API-01, UX-02). An `account` owns companies. `POST /v1/companies` exists in v1. Account keys plus the `OpenFatture-Company` header serve SaaS integrators. A hosted activation link lets each end-company verify itself and accept the mandate. A "developer" entry at sign-up creates sandbox-only companies with synthetic identities.
3. **Test mode cannot touch the real world** (SEC-02). No email leaves to non-members. Test PDFs and XML are watermarked. The fiscal profile is partitioned per mode.
4. **Hosted live starts with the `manual` adapter** (upload on Fatture e Corrispettivi), which needs no human at the operator. Aruba becomes "invio automatico, su richiesta", after verification (UX-05). **Self-host v1 ships PEC** instead of own-Aruba (UX-06).
5. **Infrastructure re-spec:**
   - a separate **Identity stack**, with SES verified in an earlier deploy and no `ALLOW_REFRESH_TOKEN_AUTH` (ARCH-01);
   - the public API on a **REST API with a regional WAF** shared with the Cognito pool (SEC-05);
   - **index design from an access-pattern table**, with uniqueness enforced by guard items (ARCH-02);
   - job and delivery state in DynamoDB rather than in SQS redeliveries (ARCH-03, ARCH-04);
   - three new buckets, with **Object Lock only on live fiscal originals after the SdI outcome** (SEC-10);
   - an HttpOnly-cookie **token handler** (UX-07).
6. **Fiscal fixes:**
   - the chronology check is a warning, not a block (FISC-01);
   - finalized-but-unsent invoices can be reopened, and voided when they hold the highest number (FISC-09);
   - three named XML artifacts, so the fiscal original is unambiguous (FISC-05);
   - withholding is driven by "professionista o impresa" and a per-customer flag (FISC-03);
   - EU B2B advisories for forfettari (FISC-04);
   - the €100k exit produces a banner only, no automatic documents (FISC-12);
   - seven new register items, U-19 to U-25.
7. **Roadmap:**
   - **61 smaller PRs in 13 waves**, with milestone **M1, the walking skeleton**, delivered first (ROAD-02);
   - sign-up stays **invite-only** until onboarding, legal notices and the account decision exist (ROAD-01);
   - licence, publishing, CLI name and pricing are explicit decisions (ROAD-03);
   - a written deploy boundary: Data, Identity, DNS and Cognito changes need the owner's approval (ROAD-04).

---

## 0. Executive summary

1. **What we are building.** OpenFatture is an API-first, open-source e-invoicing platform for Italy (FatturaPA via SdI). It ships in two forms:
   - a hosted multi-tenant service at `openfatture.com`. Live invoices go out by guided manual upload on day one, and by Aruba under the operator's reseller Premium once a company is verified and bound;
   - a self-hosted single-company Docker install, which transmits by PEC or by manual upload.

   The wedge is a **regime-aware API**. A forfettario posts a customer and some lines. The server derives every fiscal field and explains each one in `defaults_applied[]`:
   - `RF19`, 0% + `N2.2`;
   - the mandatory *causali*;
   - virtual stamp duty when due;
   - the optional INPS 4% surcharge (*rivalsa*, Gestione Separata only, default off);
   - no withholding.

   A **deterministic sandbox reproduces SdI outcomes with real SdI codes**, including the ones local validation cannot predict. No competitor does both [R:dx-benchmark §0.5].
2. **Four entry paths at sign-up, three fiscal segments:**
   - **forfettario**: the bulk of Italian freelancers, and the first pilot users;
   - **ordinario individual** (professional or sole trader);
   - **società** (SRL/SPA/…, studi associati, associations);
   - **developer**: sandbox-only companies with synthetic identities, a test key on the first screen.

   The segment changes the defaults, the dashboard, the AdE checklist and the onboarding questions. It does not change the API contract.
3. **Where the repo stands.** The repo is a good prototype, not yet a product. Nothing sends or receives invoices. A forfettario invoice cannot be expressed. Every company is one 350 KB DynamoDB item. There is no sign-up, no API keys and no webhooks [R:repo-map §0]. Production is **empty**: 0 Cognito users and 0 DynamoDB items [R:aws-live-state §1.3]. This is the cheapest moment to fix immutable choices:
   - the Cognito pool, which is case-sensitive and does not require email;
   - the key and index design;
   - AWS account placement (D-01, an owner decision to take **before public sign-up opens**).
4. **Plan shape: 61 PRs in 13 waves, organised in milestones.**

   | Milestone | Content |
   | --- | --- |
   | **M0** | Safety rails, the urgent SdI pin support, mail identity |
   | **M1, the walking skeleton** | Forfettario profile → draft → preview → finalize → sandbox send → status, through API and web, on the new identity, storage and event plumbing |
   | **M2** | Developer surface: keys, idempotency, webhooks, SDK/CLI/MCP |
   | **M3** | Complete issuing |
   | **M4** | Receiving |
   | **M5** | Live: verification, manual adapter, activation, Aruba |
   | **M6** | Docs, self-host with PEC, legacy removal |

   Every PR leaves `main` green and deployable. Stateful resources only ever change additively, and each stateful change deploys alone with the owner's approval of the saved diff.
5. **Time-critical items:**
   - The SdI TEST peer pin expires **2026-12-05 10:24 UTC**. PR-06 adds overlapping pins. The replacement certificate comes from the accreditation kit, which is a human task.
   - From **2027-01-01** the TU IVA (D.Lgs. 10/2026) and the new TUIR (D.Lgs. 117/2026) change the legal references printed on invoices. The commercialista chooses the wording (U-01).
   - From **2027-01-11** XSD 1.2.4 and the SdI rules 1.8.5 / Elenco controlli 2.1 apply. The XSD is chosen by **expected reception date** (ARCH-10).
   - The DDL Bilancio 2027 forfettario changes are **[P]**: the engine supports separate thresholds, but we ship 2026 values only.
6. **Human dependencies the agents cannot resolve.** Each is gated, not blocking. §9.3 has the full list:
   - Aruba DEMO credentials and the answers to the commercial and legal questions;
   - the replacement SdI TEST certificate;
   - the account-placement decision;
   - the legal controller identity for the privacy notice and terms;
   - operator KYC for the pilot;
   - a commercialista sign-off on the [U] defaults;
   - the licence and publishing decisions.

---

## 1. Vision, positioning, personas, non-goals

### 1.1 Vision

> "Stripe-grade developer experience, with the fiscal correctness of a commercialista, for any Italian SaaS, and the simplest invoicing app a forfettario has ever used."

The one product has three faces:

1. **API and dev tools.**
   - A REST `/v1` API with OpenAPI 3.1 as the source of truth.
   - Test and live keys, at company and account level.
   - Transactional idempotency, cursor pagination, problem+json errors and signed webhooks.
   - A deterministic SdI simulator with per-send scenarios.
   - A TS SDK, a CLI with **offline** `validate`/`render`/`parse`, and a local MCP server.
2. **The web app.**
   - A two-screen forfettario onboarding, with a first validated invoice in minutes.
   - Honest SdI states, a receiving inbox and the forfettario cockpit.
   - A guided path to live that needs no human at the operator.
3. **Self-host.** The same API, web app and docs in one Docker image. Only the transmission adapter changes: sandbox, manual upload or PEC in v1; own SdI channel and own Aruba later.

### 1.2 Positioning

| Competitor | Their strength | Their weakness (evidence) | OpenFatture's answer |
| --- | --- | --- | --- |
| **Fatture in Cloud** (TeamSystem) | Mature OAuth, 8 SDKs, CloudEvents webhooks, a large UI [R:fattureincloud-api §0] | No sandbox (`dry_run` needs a paid plan). Forfettario logic is in the UI only, not the API: VAT `id 66`, a bollo "line hack". Money as floats. No idempotency. Thin webhooks with no body integrity. 300 req / 5 min per company. Renewal price ×2. Received invoices count against plan limits [R:fattureincloud-api §11, §14.2; R:ux-benchmark §3.1] | A regime-aware API, a free deterministic sandbox, money as decimal strings only, Standard Webhooks with body HMAC, unlimited received invoices, no renewal traps |
| **Aruba FE** | Cheap, conservation included, a DEMO simulator [R:aruba-api §11] | Password grant, 1 auth/min/IP, 12 searches/min, 2-day search windows, static-key callbacks, a 24 h SLA, 87% of recent App Store reviews at 1–2★ [R:aruba-api §5; R:ux-benchmark §0.4] | Aruba is one **transport** among several. Users never see Aruba-isms. We own the status layer, queueing, rate budgets and UX |
| **A-Cube / Openapi.com** | The best SdI simulator: any notification on demand, custom NS XML [R:dx-benchmark §4.1] | User passwords as API credentials, offset pagination, thin errors, FatturaPA-shaped JSON | API keys with scopes; a business-fact JSON; the simulator plus magic codes, magic identifiers, per-send scenarios and a test clock |
| **Invoicetronic** | Best Italian DX: `ik_test_`/`ik_live_`, restricted keys, HMAC webhooks, idempotency, RFC 9457, CLI/MCP, an OSS UI [R:dx-benchmark §4.3] | Hourly random simulator, NS always 00404, Basic auth, offset pagination, charges for validation | An instant deterministic simulator with real SdI codes, free validation, cursor pagination, regime awareness, a platform model |
| **Fiscozen / Quickfisco / Xolo** (service + software, €264–€599/yr) | Anxiety relief through the tax forecast, an accountant included [R:ux-benchmark §3.5–3.8] | Weak apps, Italian-only support, lock-in | The forecast and calendar as software, the user's own accountant as a free seat, EN+IT, open source |
| **AdE free tools** | Free, official, 15-year conservation [R:ade-setup §5.6] | Spartan UX | We guide the user into AdE's free conservation, and the hosted manual path uses F&C as the transport |

**Legal note on FIC.** FIC's API Acceptable Use Policy §6 forbids using TeamSystem APIs to build a competing product [R:fattureincloud-api §13]. OpenFatture therefore **never calls the FIC API**. Migration from FIC is **file-based only**: the FIC ZIP export, SdI XML/p7m, AdE bulk downloads and CSV. The existing FIC proxy route is **removed** in PR-10; it also leaked per-company `access_token`s to the browser [R:fattureincloud-api §13.2].

### 1.3 Personas

| Persona | Who | Jobs to be done | Success metric |
| --- | --- | --- | --- |
| **P1 Developer / platform** ("Luca, building a vertical SaaS for gyms") | Integrates invoicing for their own customers, usually as a **platform with many end-companies** | Create companies and customers from their system, invoice from an order, react to the SdI outcome by webhook, receive supplier invoices, test in CI without a fiscal identity, onboard each gym to live with one link | First sandbox key without a fiscal identity in < 2 min; time to first `invoice.delivered` in sandbox ≤ 10 min; zero FatturaPA knowledge needed for common cases |
| **P2 Forfettario** (freelance developer, consultant, designer) | Natural person, RF19, INPS Gestione Separata or a cassa, low volume | A correct invoice without studying the law, knowing how much to set aside, never missing a bollo or tax deadline, handling the AdE steps once | Median time from confirmed email to first validated preview ≤ 5 min, measured in production funnels; no NS caused by the regime |
| **P3 SRL admin and accountant** | Company (RF01), several users, a commercialista | VAT invoicing, credit notes, numbering series, team roles, a supplier inbox, accountant export | Correct VAT invoices; a 4-eyes option; an accountant seat at no cost |
| **P4 Self-hoster** (an integrator or a technical forfettario) | Runs OpenFatture for one company | Install, connect a channel (PEC or manual), complete the AdE steps | Install to first PEC-sent invoice ≤ 45 min, with every AdE step documented with exact labels |

### 1.4 Non-goals for this iteration (v1)

Each is a candidate for v1.1+.

1. **Sending to the PA (FPA12).** The model carries FPA12 fields: 6-character office code, CIG/CUP, split payment. Sending stays behind a disabled flag, because CIG/CUP rules, split-payment scope and the DM 132/2020 refusal reasons were not researched [R:fatturapa-sdi-rules §21.7]. Receiving invoices *as* a PA (EC01/EC02) is also out.
2. **Electronic corrispettivi, Sistema Tessera Sanitaria transmission and SMTS bulk download.** Health professionals get a *block* plus a PDF-only path.
3. **Filing tax returns or paying F24 forms.** We produce calendars, estimates and an accountant pack (an LM/RR/RS worksheet draft flagged [U]). We never file.
4. **Simplified invoices (TD07), quotes, recurring invoices, multi-currency** (Divisa is EUR only [R:fatturapa-sdi-rules §5.2]), OCR and payment links. **Pro-forma is now in v1** as a non-fiscal PDF of a draft (UX-09).
5. **TD16 and TD02/TD06.** TD16 (domestic reverse-charge integration) moves with its N6.x trigger to v1.1 (UX-04).
6. **A remote MCP server with OAuth** (Cognito lacks DCR/CIMD; unverified [R:dx-benchmark §7.17]). v1 ships a **local stdio MCP** using API keys.
7. **Own Aruba Premium and own SdI channel for self-hosters** (UX-06). Self-host v1 ships `sandbox`, `manual` and **`pec`**. The `sdi-direct` and own-credentials `aruba` adapters are v1.1.
8. **PEC as a hosted transport.** Storing a user's PEC mailbox password, a mailbox with legal value, in a multi-tenant service needs its own security review. v1.1 candidate.
9. **The direct SdI channel for hosted third-party tenants.** The accredited channel belongs to the operator's own company; there is one WS channel per P.IVA [R:ade-setup §10.6.10]. It stays a TEST reference.
10. **Native mobile apps.** v1 is a mobile-first responsive web app plus a PWA [R:ux-benchmark §7.10].
11. **A Python SDK.** The OpenAPI spec makes one generatable. The PyPI name `openfatture` is taken [R:dx-benchmark §0.7].
12. **Any FIC-API-based importer or FIC-compatible API shim** (legal, §1.2).
13. **An accountant multi-client workspace.** v1 has an accountant *seat* per company.
14. **Issuing under RF02 (minimi) and other special regimes.** The fork recognises RF02, but the regime's invoice wording and rules were not researched, so v1 explains this and offers a waitlist (UX-03).
15. **Billing.** The hosted service is **free during the pilot**, and the sign-up page says so (ROAD-03).
16. **Zero-signup ephemeral sandboxes** (`POST /v1/sandboxes` for CI agents). The developer path (§2.1.2) covers the need in v1.

---

## 2. Product specification

### 2.1 End-user features (hosted and self-hosted web app)

#### 2.1.1 Sign-up (hosted only)

- **Invite-only until the gate opens** (ROAD-01). The pre-sign-up trigger requires a valid invite code (hashed in DynamoDB, with a use count and an expiry). The owner and reviewers get codes. The gate opens only when all of these hold, and opening it is an owner-approved Identity deploy:
  - onboarding is live (PR-30 and PR-32);
  - the privacy notice, terms of service and DPA are published in IT and EN with a named controller (PR-24, plus human legal input);
  - the account decision D-01 is taken.
- **Activation links while the gate is closed** (PR-01 review): a platform activation link (§4.8) replaces the invite code only when the issuing account carries the operator-set `platform_pilot` flag. Each such account has a cap on outstanding (unused, unexpired) links, 5 by default and operator-configurable. The pre-sign-up trigger rejects a link token unless the gate is open or the issuing account is flagged. Activation-link users count toward the pilot population.
- **Methods:** email plus password, or passwordless email OTP (Cognito Essentials choice-based sign-in).
  - Password policy: **minimum 12 characters, no composition rules** (SEC-08).
  - Optional MFA with any TOTP app; we never force a proprietary authenticator [R:ux-benchmark §3.1].
  - Passkeys follow once a custom auth domain exists (§4.7).
- **Visible before any data entry:** "Gratis durante la fase pilota · nessuna carta di credito richiesta · nessun rinnovo a sorpresa" / "Free during the pilot · no credit card required · no surprise renewal" (ROAD-03), plus links to the privacy notice and terms. The accepted terms version is recorded per user.
- **Email verification:** a 6-digit code, so a signed-in user always has a confirmed email. `AttributesRequireVerificationBeforeUpdate=["email"]` means a later email change cannot skip verification [R:aws-live-state §6].
- **Language:** IT/EN switch on every screen. Managed login v2 is driven with `lang`; emails are localised by the custom-message trigger using the `locale` attribute. Managed login pages are outside our accessibility control; that limitation is documented (UX-11).
- **Self-hosted:** no public sign-up. The first-run wizard is unlocked by a bootstrap token printed once in the container log; the admin then signs in with OIDC (PR-52).

#### 2.1.2 Onboarding fork: "Chi emette le fatture? / Who issues the invoices?"

Step 1 is a single choice, using large keyboard-navigable radio cards [R:ux-benchmark §7.4; R:forfettario §13.0]:

| Card (IT / EN) | Path | Defaults applied |
| --- | --- | --- |
| **Partita IVA forfettaria** / Flat-rate VAT number | F | RF19, 0%/N2.2, diciture, bollo auto, no withholding, forfettario cockpit |
| **Ditta individuale o professionista (ordinario/semplificato)** / Sole trader or professional (standard) | O | RF01, VAT 22% default; **"professionista o impresa?"** decides withholding and cassa (FISC-03, UX-03) |
| **Società, studio associato o ente** / Company, partnership of professionals or entity | S | RF01, VAT, series, team roles, approval option. The legal-form list includes SRL, SRLS, SPA, SAPA, SNC, SAS, cooperativa, **studio associato / associazione professionale** (enables withholding and cassa; no REA), and **associazione / ente** (no REA) |
| **Sto integrando OpenFatture** / I'm a developer | D | Creates an account plus **sandbox-only companies** with synthetic, checksum-valid identities and regime presets: forfettario professional, forfettario trader, SRL, RF01 professional with withholding. A test key is shown on the next screen. These companies can never be activated for live (UX-02) |
| Side doors | — | "Non so" helper (2–3 questions); "Non ho ancora la P.IVA" (explainer plus the F demo; no dead-end account); "Sono un commercialista" (waitlist); **"Altro regime (es. minimi RF02)"** under F: recognised, not yet supported in v1, with a waitlist and an explanation |

**Accounts and companies** (API-01). Every user acts within an **account**, which owns one or more companies, keys and billing. A solo forfettario is one account with one company. One user can belong to several accounts, with a switcher. A freelancer who also works inside an SRL is exactly this case: their own forfettario account, plus membership of the SRL's account [R:forfettario §13.0].

**Path F, forfettario: two screens to the first invoice, then cockpit cards** (UX-01)

The profile is split into **invoice-critical** data, asked now, and **cockpit-critical** data, asked after the first validated invoice. Only the first group is needed to issue a correct invoice.

*Screen 1, "Identità fiscale"* (about 8 inputs)
- P.IVA, with a checksum and an optional VIES pre-fill that shows its source; manual entry if VIES has no record ("se l'hai aperta da pochi giorni è normale").
- Codice fiscale, with a checksum and coherence with name and birth date where derivable.
- Nome and Cognome (natural persons use Nome+Cognome, not Denominazione).
- Tax-domicile address (Indirizzo ≤ 60, NumeroCivico, CAP, Comune ≤ 60, Provincia).
- **"Che attività svolgi? Professionista (lavoro autonomo) / Impresa (commercio, artigianato, servizi d'impresa)"**. This sets `activity_kind`, which drives the c.67 dicitura variant and later withholding questions (FISC-03).

*Screen 2, "Come fatturi"* (about 5 inputs)
- Social-security scheme: Gestione Separata / Cassa professionale (TC picker) / Artigiani o Commercianti / Non lo so. This decides whether rivalsa 4% or a cassa block is possible. "Non lo so" adds a checklist item; invoices still validate.
- Rivalsa INPS 4% (Gestione Separata only; default **No**).
- Who bears the bollo: default **charge the client** [U on Natura, U-02].
- Next invoice number for the year (prevents collisions for mid-year switchers). It defaults to 1 and explains why it matters.
- IBAN (optional).

The flow finishes on **[Crea la prima fattura]**. The first preview is in test mode, and the screen says so.

*Cockpit cards* (asked from the dashboard after the first validated invoice, each card with a "Perché?" drawer and the line "Completa per vedere quanto mettere da parte"):

1. **Attività e coefficiente.**
   - ATECO 2025 code (typeahead over vendored ISTAT data).
   - If the code is one of the **191 ambiguous codes**, a second question: "which description matches what you actually do?", showing each candidate's coefficient [R:forfettario §4.3].
   - The derived coefficient is shown as "Il 67% di ciò che incassi è reddito".
2. **Aliquota.** The three 5% conditions, stored as an attestation (who, when, answer, rule-pack version).
3. **Contributi.** The Gestione Separata 24%/26.07% follow-up, or the cassa rate with "aggiornato al".
4. **Requisiti.** An amber/red checklist, never a blocking gate:
   - employment income above €35k last year (cap for regime years 2025–2026; €30k from 2027 unless extended [V]/[P]);
   - invoicing a current or former employer, or an SRL the user is a paid director of (this enables the prevalence monitor);
   - stakes in partnerships or a controlled SRL;
   - residency.
5. **Anno finora.** Collections already received this year (seeds the €85k meter).
6. **Fornitori esteri.** Foreign suppliers and VIES status (enables the foreign-purchase reminders).
7. **Salute.** A health-professional flag (enables the SdI block for private patients). This card is also offered on Screen 2 whenever the chosen cassa is a health cassa, because it changes what can be sent.
8. **Commercialista.** Invite your commercialista (optional; a free seat).

Measuring success (UX-01):
- a production funnel metric: the median time from confirmed email to first validated preview;
- a **moderated usability test with three real forfettari**, a human task before the gate opens.

The Playwright suite tests function and accessibility, not timing.

**Path O, ordinario individual:**
- Screen 1 is Path F's identity screen.
- Screen 2 covers VAT: default rate and esigibilità (I, or D for IVA per cassa).
- Then **"professionista o impresa?"**.
  - Professionals get withholding defaults (RT01 20% [U, U-13 on the CU code]) and a cassa block if they have one.
  - Traders get neither.
- There is no forfettario cockpit; a VAT summary replaces it.

**Path S, società / studio / ente: four steps** [R:ux-benchmark §7.5 C]
1. Dati: P.IVA (VIES pre-fill), legal form, Denominazione ≤ 80, PEC (required for registered companies), registered office.
   - The **REA** block (Ufficio, Numero, CapitaleSociale, SocioUnico SU/SM, StatoLiquidazione LS/LN) is **required only for legal forms registered in the Registro Imprese** (UX-03).
   - A studio associato also gets the withholding and cassa questions.
2. IVA e documenti: default rate and esigibilità; **numbering series** (default `FV`, optional `NC`), with start numbers.
3. Team: invite users by email with a role (§5.2); optional "fatture approvate prima dell'invio" (4-eyes, enforced server-side, creator ≠ approver).
4. Pagamento: bank accounts (IBAN) and payment terms. An optional XML/ZIP import of this year's documents is offered from the dashboard.

The path ends with an **AdE lead-time warning** that forfettari never see: "La società deve essere registrata a Fisconline/Entratel e avere un Gestore incaricato: la seconda parte del PIN arriva per posta entro 15 giorni" [V: R:ade-setup §4.3].

**Path D, developer** (UX-02):
1. Account name.
2. Choose regime presets (multi-select).
3. **Test key shown, with a copy button and a ready `curl`.**

More sandbox companies can be created at any time, and via `POST /v1/companies {"sandbox_only": true, "preset": "…"}`. Going live always means creating a real company through Path F, O or S, or through the platform activation link (§2.2).

#### 2.1.3 Persistent activation checklist

Shown on Home and under Impostazioni → Agenzia delle Entrate [R:ux-benchmark §7.6; R:ade-setup §12]:

1. Profilo fiscale ✓
2. Prima fattura preparata (test) ✓
3. **Scegli come inviare le fatture vere / Choose how real invoices are sent.** Two hosted options:
   - **"Invio guidato da Fatture e Corrispettivi" (`manual`), the default and available immediately.**
     - OpenFatture prepares the correctly named XML.
     - You upload it in F&C (Fatturazione elettronica e Conservazione → Trasmissione → "Invia il file", ≤ 5 MB) with your own SPID/CIE [V: R:ade-setup §9].
     - Then you import the SdI receipt from "Monitoraggio delle ricevute dei file trasmessi" (or paste the IdSdI).
     - No verification step is needed, because the upload happens under your own identity.
   - **"Invio automatico tramite Aruba" (`aruba`), on request** (UX-05).
     - It requires **proof that you control this P.IVA** (§4.8, SEC-01) and an operator step at OpenFatture with a stated turnaround ("di solito entro 2 giorni lavorativi durante il pilot"), plus your consent email from Aruba.
     - Its status is shown as a tracker: requested → verification → operator → your consent → active.
     - Turnaround and availability depend on the Aruba commercial answers (§9.3 Q-1).
4. **Attiva la modalità live / Activate live mode** (§4.8):
   - accept the mandate summary for the chosen route;
   - type the company VAT number;
   - confirm with an email OTP.
5. **Ricevi le fatture qui** (only for the Aruba route): register **`KRRH6B9`** under "Registrazione dell'indirizzo telematico dove ricevere tutte le fatture elettroniche", with the exact labels from the December 2025 AdE guide [V: R:ade-setup §5.3].
   - **Order guard:** shown only once the Aruba binding is `active` [U-17: R:aruba-api §9.2].
   - Clicking "Fatto" sets the status to **"confermato da te"**. It upgrades silently to "verificato" on the first inbound invoice. There is no nagging timer (UX-10).
   - "Lo farà il mio commercialista" emails the instructions to the invited accountant only.
   - Warning: "se avevi già registrato un altro codice o una PEC, da ora le fatture arriveranno solo qui. Annota il valore precedente: ti servirà se cambi servizio".
   - Manual-route users receive invoices in F&C, and the inbox offers "Importa da F&C" (ZIP/XML).
6. **Conservazione gratuita AdE:** "Accedi alla sezione conservazione" → Accordo di servizio. Backdating to 1 Jan of the second year before is allowed [V]. Recommended on every route [R:aruba-api §15].
7. Invita il commercialista (optional; a free seat). If the user relies on an AdE delegation, show the Delega Unica warning: legacy deleghe end **by 28 Feb 2027** [V: R:ade-setup §5.9].
8. **(SRL only)** Fisconline company registration and Gestore incaricato: an info item with deep links.
9. **(Forfettario, from cockpit cards)** Gestione Separata enrolment if not done; VIES inclusion if buying EU services or selling services to EU businesses (FISC-04) [R:forfettario §7.5, §8.3]; the INPS 35% request reminder (artigiani/commercianti, by 28 Feb).

OpenFatture **never asks for SPID credentials** and **never asks for an AdE delega**. None is needed to use a provider, and registering the indirizzo telematico can only be delegated to art. 3 c.3 intermediaries [V: R:ade-setup §0.5–0.6].

#### 2.1.4 Issuing invoices

**Collections and document types in v1** (API-03)

| Collection | `type` | TD | Notes |
| --- | --- | --- | --- |
| `invoices` | `invoice` | **TD01** | Default |
| `invoices` | `invoice` | **TD24** | Deferred invoice (DDT/same-month services); warns about the 15th-of-next-month deadline |
| `invoices` | `credit_note` | **TD04** | Mandatory `DatiFattureCollegate` (IdDocumento, Data); `Data` ≥ original (00418). Amounts are positive in the XML by convention [S], with `totals.revenue_effect` **negative** in the API. Same or separate series. Never after NS: an NS invoice was never issued [V] |
| `invoices` | `debit_note` | **TD05** | Variation increasing the amount; no automated "uscita oltre €100k" document in v1 (FISC-12) |
| `self_invoices` | `self_invoice` | **TD17 / TD18 / TD19** | **Beta.** Generated from the foreign-purchase form (§2.1.5). Cessionario = the user; the foreign party is `supplier_details`; P.IVA required (00475); supplier IdPaese ≠ IT (00473); separate series `AF`. The foreign supplier block uses RegimeFiscale **RF18** by default [U-10]. `revenue_effect` is 0; excluded from revenue summaries |
| — | — | TD06 / TD02 / TD16 | v1.1 |

**Customers (counterparties)** (FISC-03, FISC-08)

| `type` | Delivery | Validation | `is_withholding_agent` default |
| --- | --- | --- | --- |
| `it_business` | 7-character recipient code, or PEC (never `sdiXX@pec.fatturapa.it`, 00330), or empty → `0000000` | P.IVA checksum; optional VIES | `true` (editable, e.g. for a forfettario customer) |
| **`it_entity`** (condominium, association, other body with a CF but no P.IVA) | `0000000` or PEC | CF checksum (11-digit numeric CF for entities) | `true` |
| `it_individual` | `0000000`; CodiceFiscale only, Nome+Cognome; courtesy copy **ON** by default | CF checksum (SdI checks Anagrafe, 00306) | `false` |
| `foreign_business` / `foreign_individual` | `XXXXXXX`; IdPaese ≠ IT; CAP `00000`, no Provincia; a foreign individual's CodiceFiscale equals the IdCodice [R:fatturapa-sdi-rules §12] | 00313/00476. **`tax_id` is optional for `foreign_individual`**; when it is absent, the company's configured placeholder is used, with a `defaults_applied` entry and warning [U-22] | `false` |
| `public_administration` | 6-character office code, FPA12 | **Send disabled in v1** (flag) | n/a |

**Invoice editor** (UX-11)
- **Mobile:** a single column with a "Anteprima" step before send.
- **Desktop:** two panes with a live PDF/XML preview and checks (dati cliente, totali, numerazione, formato SdI).
- Regime chips come from the profile, so a forfettario never sees VAT fields; "Dettagli tecnici" reveals RF19/N2.2.
- **Derived lines** (bollo recharge) are shown greyed with "aggiunta automaticamente: perché?" and cannot be edited as normal lines (API-02).
- **Smart customer field:** a pasted P.IVA triggers a VIES lookup; a pasted 16-character CF switches to private-client mode.
- **Reverse calculator** ("Calcola dal totale"), via `target_total` on preview.
- **Sanitiser preview:** typographic apostrophe → `'`, `€` → `EUR`, en dash → `-`, all shown before saving. Fiscal identifiers are never silently truncated.
- "Vedi come API" on every object.
- **Pro forma** (UX-09): any draft can be downloaded or emailed (per the email policy below) as a PDF headed "Pro forma – documento non valido ai fini fiscali", with no number and no SdI.

**Numbering** (FISC-01, FISC-09)
- Per **series × calendar year**. Assigned at `finalize`, never at draft.
- **Chronology is a warning, not a block** (L3 rule `numbering.date_order`).
  - If a document's date is earlier than the last finalized date in its series and year, the editor explains the situation and suggests a separate series for deferred invoices.
  - Hard errors remain for a date in a different year than the series year, and for a date in the future (Europe/Rome). A future date would also fail 00403 at SdI.
  - Whether date-ordered numbering is required is put to the commercialista as U-24 **[reviewer, unverified: Circ. 14/E/2019]**.
- The Numero must contain a digit (00425) and be ≤ 20 BasicLatin characters.
- **Finalized but not sent:**
  - `reopen` returns the invoice to `draft` with its number and series kept, as a new revision;
  - `void` is allowed **only** while it holds the highest number of its series and year, and releases the number;
  - otherwise the document must be sent, and the UI says so before finalize ("Una volta finalizzata, la fattura va inviata: il numero non si può liberare se ne emetti altre dopo").
- After an NS, "Correggi e reinvia" keeps the same number and date. It creates a new transmission attempt with a new file name, preferably within 5 days [V: R:fatturapa-sdi-rules §9.2].

**Guardrails before sending** (blocking unless marked as warnings, each with a fix):
- duplicate number;
- invoice date more than 12 days before today **plus the adapter's latency allowance** (Aruba 2 days, PEC 1 day, manual 0) for an immediate invoice (warning). The reason is shown: "Aruba può impiegare fino a 48 ore" (FISC-10);
- **forfettario €100k crossing**: if this invoice's collection would cross €100k, a hard warning plus accountant advice [V rule: R:forfettario §3.4];
- **health professional + private client**: SdI is blocked and the PDF-only path is offered [V: D.Lgs. 81/2025 art. 2];
- forfettario with a VAT rate ≠ 0 or with DatiRitenuta: impossible from the UI and rejected by the API (`regime.rf19.vat_forbidden`, `regime.rf19.withholding_forbidden`);
- `expected_total` mismatch (API only), with the computed breakdown.

**PDF courtesy copy and the email policy** (SEC-02)
- IT/EN, bilingual for foreign clients. It carries the mandatory reminder that the electronic original is in the AdE reserved area [V: R:fatturapa-sdi-rules §11].
- PDFs are generated untagged (a pdfmake limitation); the accessible alternative is the HTML view, and the docs say so (UX-11).
- **Test mode:**
  - email goes **only to verified members of the company**;
  - every other message is captured in an in-app **"Posta di test"** viewer;
  - PDFs carry a diagonal watermark "TEST – documento non valido ai fini fiscali";
  - downloaded test XML carries a first `Causale` "DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI".
- **Live mode:** automatic courtesy emails to customers are sent only when:
  - the company is `vat_verification=verified`;
  - the send is within the per-company rate limit (start at 50/day, raised only with a bounce/complaint-clean history);
  - the subject is fixed ("Fattura n. {number} di {company legal name}"), with no free text in the subject or the sender name.

  The Reply-To is the company's verified contact email. Otherwise the user downloads the PDF or uses "Invia dal tuo client" (`mailto:` with the PDF to attach).
- A not-delivered (MC) invoice shows "**la fattura è emessa**" and offers to send the copy.

**SdI status timeline**
- Honest states only: *bozza*, *finalizzata*, *in coda*, *in invio*, *inviata*, *consegnata*, *non consegnata ma valida*, *scartata: non emessa*, *annullata (numero liberato)*.
- Colour is never the only signal, and "sent but unknown" is never shown in green [R:ux-benchmark §7.7].
- Each transmission attempt is visible ("Tentativo 2 di 2"), with its file name and receipts (SEC-06).
- A bilingual rejection catalogue keyed by SdI code gives a plain-language cause, a fix, the JSON pointer and the FatturaPA path.

#### 2.1.5 Receiving invoices (inbox "Ricevute") and foreign purchases

- **Sources:**
  - Aruba `createInvoice` callbacks plus polling reconciliation (hosted, Aruba route);
  - sandbox fixtures (test mode);
  - **manual import** of XML, `.p7m` (DER, base64 or PEM-armoured CAdES), **XAdES-signed XML** (enveloped `ds:Signature`) and ZIP (cassetto fiscale / F&C download / FIC export) (SEC-04);
  - in self-host, the PEC adapter (IMAP).
- **Dedupe** on (supplier IdFiscale, year, Numero, TipoDocumento) and on `IdentificativoSdI`. The MT metadata `TentativiInvio` handles redeliveries [V: R:ade-setup §8].
- **Readable view**, rendered **only from the parsed model**; processing instructions (`<?xml-stylesheet?>`) are ignored. The original XML, the p7m and the attachments are downloadable **only through short-lived presigned S3 URLs** with `Content-Disposition: attachment`, `application/octet-stream` for attachments and `nosniff`. They are never served inline from `openfatture.com` or `api.openfatture.com` (SEC-04).
- Actions: record a payment (`payments`, API-08), category, note, forward to the accountant, archive.
- **Purchase register number.** Forfettari must number and keep purchase invoices (c.59 / new TUIR art. 234 c.2) [V: R:forfettario §8.1]. Each received invoice gets a progressive `register_number` per year.
- **"Registra acquisto dall'estero / Record a foreign purchase"**: the **primary** entry for foreign suppliers (UX-04).
  - AWS, Google, GitHub, Stripe and similar suppliers send PDFs by email, not SdI files [R:forfettario §8.3].
  - The form asks for supplier, country, VAT ID, document number and date, amount, goods or services, and an optional PDF attachment. It produces a TD17/TD18/TD19 **self-invoice draft**:
    - VAT at the Italian rate chosen by the user (default 22%);
    - the `Data` default depends on the case: EU services take the receipt date of the supplier invoice (or any date in that month); extra-EU services take the date of the operation [S: R:forfettario §8.3; U-25];
    - the explanation is shown with the default.
  - Advisories:
    - purchases not relevant in Italy under **€5,000 per operation** are exempt from reporting [S: R:fatturapa-sdi-rules §12; R:forfettario §8.3]. The form offers "non serve inviare" with the source;
    - the VAT lands in an "IVA da versare" calendar item. Quarterly payment, by the 16th of the second month after the quarter, is the default reading [S]; U-21 records the competing monthly rule (FISC-07);
    - the **F24 codice tributo is shown as "da confermare"** [U-08: R:forfettario §2.1.2];
    - "Lo gestisce il commercialista" dismisses the prompt.
  - A received SdI invoice from a foreign supplier also offers "Prepara integrazione".
  - The v1 N6.x trigger (domestic reverse charge) is **removed**; TD16 is v1.1.
- **Withholding flag on received parcels.** If a forfettario receives a parcel showing a ritenuta: "non sei sostituto d'imposta: paga l'importo lordo". The payee CF and amount are recorded for quadro RS [V: R:forfettario §8.1].
- **Unlimited received invoices** on every plan.

#### 2.1.6 Customers, products, series, collections and payments

- **Customers:** CRUD, VAT lookup, delivery-method helper, `client_reference_id` (unique per company and mode), and a frozen snapshot inside each invoice. Several customers may share a VAT number (for example different offices or recipient codes); the API warns on duplicates (`warnings[].code = "duplicate_vat"`) rather than refusing them.
- **Products (catalogue):** name, unit price (≤ 8 decimals), unit, default VAT/Natura. They are a convenience only and never change finalized invoices.
- **Numbering series:** CRUD with formats such as `{seq}/{year}` or `FV{seq:4}-{year}`, a yearly reset and a start number.
- **Collections (incassi)** on issued invoices are a first-class entity, because the forfettario cash principle needs them [V: R:forfettario §4.1].
  - Fields: `collected_on` (Europe/Rome date), amount, method (mapped to MP codes), allocation to invoices, `source`.
  - **Collection date for PSPs:** default to the date funds reach the processor balance; editable [U-09].
  - An invoice's payment status is derived: `unpaid`, `partially_paid`, `paid`, `overdue`.
- **Payments** on received invoices are the purchase-side counterpart (API-08).

#### 2.1.7 Forfettario dashboard (cockpit)

Every widget is fed by the versioned rule pack. Every number has a "Come lo calcoliamo" drawer with sources and a disclaimer ("stime informative, non sostituiscono il commercialista") [R:forfettario §14; R:ux-benchmark §7.9]. Widgets that need cockpit-critical data show their card prompt until it is completed.

1. **Threshold meter.**
   - Measures **eligible collections YTD** against €85k (exit next year) and €100k (immediate exit) [V].
   - Includes rivalsa and recharged bollo [V/S].
   - Excludes analytic reimbursements (Risposta 213/2026 [V]), the cassa integrativo [U-07, configurable] and maternity indemnity.
   - Also shows issued-not-collected amounts and a year-end projection.
   - Bands: info at 70%, warn at 85%, critical at 95% of €100k.
   - **At €100k crossed:** a blocking banner with the explanation and sources, "contatta il commercialista", and an option to switch the company to Path O from a chosen date. **No document is generated automatically** (FISC-12).
   - The engine already supports **separate VAT and income-tax thresholds** for the 2027 DDL [P]; this stays dormant until the law is published in the GU.
2. **Set-aside.**
   - `c × (g + t)` in the conservative first year; `c × (g + t − g·t)` in steady state, where c = coefficient, g = INPS rate, t = 5% or 15%.
   - A toast after each recorded collection: "Hai incassato 1.502 €: mettine da parte circa 364 €".
3. **Tax and INPS estimate.**
   - Imposta sostitutiva = max(0, Σ collections_g × coeff_g − contributions paid in the year − prior losses) × rate [V formula].
   - Gestione Separata at 26.07% or 24% on gross forfettario income [V].
   - Artigiani/commercianti: fixed contribution plus a percentage above €18,808 [S].
4. **Calendar** (ICS feed), with codes:
   - imposta sostitutiva 1790/1791/1792 [V];
   - INPS (PXX/P10 [S]);
   - bollo 2521–2524, plus 2525/2526 [V];
   - reverse-charge VAT (code [U-08], frequency [U-21]).

   Deadlines are rule-pack data with "proroga" overrides, because they moved in 2024–2026 [R:forfettario §9].
5. **Year-2 cash-shock card.** In year 1 there are no acconti; June of year 2 brings the saldo plus the first acconto. Worked example from [R:forfettario §11]: €40k collected → about €11,791 due in June/July 2027.
6. **Bollo quarterly card.**
   - Count × €2 **by SdI delivery date (RC) or MC availability date**, not by invoice date [V].
   - Due dates with the €5k deferral rules [V]; the elenco B review window; a "Paga in Fatture e Corrispettivi" deep link; invoices above €77.47 with no bollo flag.
7. **Receivables and ageing**, with a December/January collection-timing hint.
8. **Client concentration and linked parties** against the 50% prevalence rule [V rule].
9. **5% window:** start year plus 4.
10. **Year-end accountant pack.** Collections CSV, issued and received XML (fiscal originals), receipts, F24 paid (user-entered), and a **draft LM/RR/RS worksheet** (JSON + PDF) marked "bozza da verificare" [U-11].
11. **2027 wording banner:** one dismissible banner per company in December 2026 about the new legal references, never a badge on each invoice (FISC-06).

**Ordinario and società dashboards:** a VAT period summary (debit vs credit), receivables and payables ageing, an approval queue, per-series numbering. No personal tax estimates.

#### 2.1.8 Accountant and team

- Roles and their permissions are in §5.2.
- The accountant seat is **free**: read access plus export, no send.
- **Team invitations** (SEC-08, [ADR-0029](adr/0029-team-access.md)) are single-use inbox entries. An optional SES message uses a fixed template with a sanitised, length-capped company name and a link to sign in. Limit 20 per company per UTC day.
  - **The accepting account's verified email must equal the invited email.**
  - Forwarding the message conveys no authority. A different mailbox cannot see the invitation.
- **4-eyes:** when enabled, the creator of an invoice cannot approve its send. Owner and admin do **not** bypass the rule.

#### 2.1.9 Offboarding (UX-08)

A checklist that mirrors onboarding, under Impostazioni → Chiudi o cambia servizio:

1. **Export everything:** issued and received XML (fiscal originals), receipts, PDFs, CSV, JSON, and Aruba PdD packages and ZIPs for Aruba-route companies.
2. **Change or delete the indirizzo telematico** in F&C, with exact labels and the previously recorded value ("prima di OpenFatture avevi registrato: …").
3. **Confirm with an attestation.** Only then does OpenFatture unbind the provider.
4. For Route A, the operator's "remove cedente" action is **blocked** until the user attests the AdE change, or 30 days pass after two reminders, because removal erases the cedente's Aruba data within 7 days [V: R:aruba-api §14.1].
5. **Operator alarms and tenant notices:** an alarm 90/60/30 days before the operator's Premium expiry, and a tenant notice at 60 and 30 days. After expiry, every Route A tenant's data is deleted after 90 days read-only [V: R:aruba-api §14.5].
6. Account closure per §5.6.

### 2.2 Developer features

Developer behaviour follows the DX spec in [R:dx-benchmark §7], with the amendments below.

| Area | v1 spec |
| --- | --- |
| **Hosts** | `https://api.openfatture.com/v1`, served by an API Gateway **REST API** (regional custom domain; ACM certificate in eu-south-1 created in-stack) with a **regional WAF** ACL (SEC-05). Self-hosted: `https://<host>/v1`. The web app uses the same `/v1` |
| **Contract** | OpenAPI **3.1** generated from Zod 4 (`fastify-type-provider-zod` + `@fastify/swagger`), **committed** as `openapi/openapi.v1.yaml`. CI regenerates it and runs `git diff --exit-code`, `oasdiff breaking` against `main`, and Spectral with house rules (snake_case, prefixed IDs, `operationId`, examples, `x-openfatture-scopes`, problem types, documented default sort per list). Webhooks are declared in the OpenAPI `webhooks` object |
| **Versioning** | `/v1` path; additive changes only (clients must tolerate unknown enum values). `OpenFatture-Version: 2026-12-01` is reserved and echoed. **Fiscal rule packs are versioned separately** (`rules_version: "it-2026.1+sdi-1.8.4"`). The SdI rule set and XSD are chosen by **expected reception date** (send time plus the adapter allowance) and re-validated at send (ARCH-10). `GET /v1/meta/rules` lists them |
| **Platform model** (API-01) | **Accounts** (`acct_`) own **companies** (`cmp_`), members and keys. `GET/POST /v1/companies` and `GET/PATCH /v1/companies/{id}`; `/v1/company` is the alias for the company the credential resolves to. A live company created by a platform starts `inactive`. Live transmission needs the **end-company** to open a **hosted activation link** (`POST /v1/companies/{id}/activation_links` → a URL valid 7 days). There the company's representative signs in or signs up, completes VAT-ownership verification and accepts the mandate. The docs say plainly that hosted Aruba transmission involves a per-company human step at the operator (§4.2.3); `manual` and self-host adapters do not |
| **Auth** | Operational keys (`of_test_…`, `of_live_…`) are bound to one company or an account. Company management keys (`of_manage_…`) have separate permissions. See [ADR-0030](adr/0030-delegated-api-keys.md). Use a bearer token or HTTP Basic with the key as username and an empty password. A checksum catches typos before lookup. Keys have explicit scopes and a future expiry or explicit null. Dashboard sessions use an access token from the token handler (§4.7). |
| **Company selection** (API-08) | **Every company-scoped session call must send `OpenFatture-Company: cmp_…`**. There is no default; a missing header → `400 company_required`. Account keys must send it too. Company keys may send it, and it must name their own company, otherwise `403 company_mismatch`. **Account-scoped routes take no company header:** `/v1/session/*`, `/v1/me` and `/v1/me/*`, `GET/POST /v1/companies` and `/v1/companies/{id}/…` (the company is in the path), and the stateless `/v1/fatturapa/*` and `/v1/lookups/*` (amended in PR-28). A company the credential cannot see is `404 resource_not_found`, never 403; a user in several accounts names one in `POST /v1/companies` (`400 account_required`); a test key creates only developer sandboxes, a real company needs a session or a live account key (amended in PR-25) |
| **Mode** | Test and live are separate data partitions, including **separate fiscal profiles** (§4.5). A key's mode comes from its prefix; a key that also sends a different `OpenFatture-Mode` → `400 mode_mismatch`. A dashboard session sends `OpenFatture-Mode: test\|live` on every company-scoped call; there is no default (never live), and a missing header → `400 mode_required`. Objects never cross modes. Writing the live profile requires a live credential. The test profile is a copy, editable freely and reset with `POST /v1/company/profile/test/reset_from_live` (SEC-02). `?mode=` on `/v1/company/profile` defaults to the credential's mode; a test credential never addresses the live profile (`403 live_credentials_required`), a live one may also read and edit the test copy; a developer sandbox has no live mode (`403 sandbox_only`) (amended in PR-25). In live, sandbox magic values have **no special meaning** and are not rejected (API-07) |
| **Resources** | `companies` (+ `activation_links`, `vat_verification`), `company` (alias), `company/readiness` (including the remaining provider budget and queue estimate), `customers`, `products`, `numbering_series`, `invoices` (+ actions `finalize`, `send` (with optional `finalize: true`, API-10), `reopen`, `void`, `mark_sent`, `credit_note`, `debit_note`, `duplicate`; files `xml`, `pdf`, `proforma.pdf`; `transmissions`, `sdi_events`), `self_invoices` (same actions), `invoices/validate`, `invoices/preview` (with `target_total`), `received_invoices` (+ `xml`, `original`, `attachments/{n}` as presigned redirects; `integrate`), `foreign_purchases` (form → self-invoice draft), `collections`, `payments`, `sdi_notifications`, `forfettario/{year}/summary`, `deadlines`, `stamp_duty/{year}/{quarter}`, `exports`, `webhook_endpoints` (+ `roll_secret`, `test`), `events` (+ `redeliver`), `api_keys` (+ `roll`), `members`, `invitations`, `approvals`, `provider_bindings`, `live_activation`, `offboarding`, `lookups/vat`, `meta/rules`, `meta/codes/{list}`, `meta/ateco/{code}`; stateless `fatturapa/render`, `fatturapa/parse`, `fatturapa/validate` (usable with any test key, including a developer sandbox, no company setup required); `test_helpers/*`; `session/*` (web only) |
| **IDs and objects** | Prefix plus ULID (`inv_01J…`). Every object carries `object`, `livemode`, `created` and `updated` (RFC 3339 UTC). Fiscal dates are `YYYY-MM-DD` Europe/Rome. Invoices carry `type` and `document_type` (API-03) |
| **Money** (API-05) | **Decimal strings only**; JSON numbers are rejected with `422 invalid_decimal`. Patterns: amount `^-?\d{1,11}\.\d{2}$`; unit price `^-?\d{1,11}(\.\d{1,8})?$`; quantity `^\d{1,12}(\.\d{1,8})?$` (never negative, per the XSD); percentage `^\d{1,3}\.\d{2}$`. Values are canonicalised before fingerprinting. **Negative unit prices are allowed** (advance deductions, discount lines), with rounding **half away from zero**. A TD01/TD24 document total must be > 0 (otherwise `422 total_not_positive`, which suggests a credit note). `totals.revenue_effect` is signed per type |
| **Derived amounts** (API-02) | Server-derived lines (bollo recharge) carry `derived: true` and `derived_by`. They are **stripped from input on every write**, with a `warnings[]` entry, so JSON Merge Patch round-trips are safe. Derivation is idempotent: `derive(derive(x)) = derive(x)`, enforced by a property test. Per-invoice overrides: `overrides: {stamp_duty: {charge_customer: bool}, social_security: {recharge: bool}}`, with the same shape in the request and in the invoice, so a Merge Patch against the representation stays consistent (amended in PR-09). **`expected_total`** on create, update, finalize and send returns `422 total_mismatch` with the computed breakdown when it differs. `target_total` on preview solves for the unit price of a single-line draft (or returns `422 target_total_unreachable` with the nearest totals). Drafts are re-derived on every write and at finalize; a read returns `derivation_stale: true` if the profile or rule pack changed since (API-10) |
| **Idempotency** (API-04) | `Idempotency-Key`, 1–255 characters. **Required** on `POST` creates and fiscal actions in live mode (`400 idempotency_key_required`), optional elsewhere. Scope: company + mode + method + **concrete path**. Fingerprint: sha256 of the canonical body. The `IDEMP#` record is written **in the same `TransactWriteItems`** as the business change and stores the status code and resource ID. A replay returns that status with the resource's current representation and `Idempotent-Replayed: true`. An in-progress marker has a **60 s lease and a fencing token**, so a crash frees the key within a minute; a concurrent request gets `409 idempotency_request_in_progress` with `Retry-After: 1`. A different body → `422 idempotency_key_reused`. TTL 72 h. `POST /v1/companies` has no company yet: its record is per user (a session) or per account and mode (an account key), written in the creation's transaction (amended in PR-25); required only with a live account key, optional for sessions; no in-progress lease: a concurrent retry with the same key replays the `201` with `Idempotent-Replayed: true`, to a credential that still sees the company |
| **Pagination and sort** | `limit` (1–100, default 25) plus an opaque **HMAC-signed cursor** bound to the filter hash → `{object:"list", data, has_more, next_cursor}` plus a `Link` header. **Default sort per list** (API-10): invoices and self-invoices by `date desc, number desc`; received invoices by `received_at desc`; collections and payments by date desc; customers by name asc; products by `created asc` (amended in PR-28); events by `created desc`. Filtered pages may hold fewer than `limit` items, even none: a page reads at most 1,000 items, and `has_more: true` means the page stopped before the end of its key range, so the next page may be empty (amended in PR-14). No totals on lists; aggregates live on summary endpoints |
| **Errors** | RFC 9457 `application/problem+json`: `type` (docs URL), `title`, `status`, `detail`, `instance`, `code`, `request_id`, `errors[{pointer, code, detail, sdi_code?, fatturapa_path?, hint?}]`, `retryable`. Localised by `Accept-Language` (`en` default for the API; the dashboard sends `it`). Raw Zod issues are never leaked. A JSON body with a lone surrogate anywhere is `422 validation_failed` with `invalid_unicode` items, and one nesting objects and arrays more than 64 deep is `422 validation_failed` with a `nesting_too_deep` item, on every `/v1` route (amended in PR-28). **Status codes** (API-08): `403 live_mode_not_activated`; `503 provider_unavailable` with `Retry-After`; `409` only for state conflicts |
| **Rate limits and the provider queue** (API-06) | Pre-Lambda: WAF per-IP rate rules and the REST stage throttle (100 rps / burst 200). In-app: a per-key DynamoDB token bucket for writes, with `RateLimit`/`RateLimit-Policy` headers (IETF draft-12) plus `Retry-After` on 429. **`send` is never refused because of provider budget.** The invoice is accepted as `status: submitting` with `sdi.phase: "queued"` and `sdi.scheduled_for`, and `invoice.queued` is emitted. The scheduler drains within budget, ordered by legal deadline. Only if the estimated send time would breach the 12-day term is `send` refused, with **`429 sdi_deadline_at_risk`**: `retryable: false`, no `Retry-After`, and the estimated `scheduled_for` and the legal deadline in the body, because waiting cannot fix it. `GET /v1/company/readiness` exposes the remaining budget and the queue estimate. Hosted quotas are published in the docs |
| **Webhooks** | Standard Webhooks **v1**: `webhook-id` = `evt_` (dedupe key), `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256(id.ts.body)>`, `whsec_` secrets, rotation with dual signatures for 24 h (up to 7 days). Snapshot-lite payloads under 20 KB, no XML or base64; an optional `payload: "thin"`. `data.object.version` is monotonic, so consumers can drop stale deliveries. Retries: 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 14 h, 20 h, 24 h (≈3 days), with delivery state per (event, endpoint) in DynamoDB (§4.4). 410 disables the endpoint; it auto-disables after 5 days of failures, with an email to the owners. A per-endpoint circuit breaker and concurrency cap. Redeliver API. Delivery log in the dashboard. **HTTPS only, in both modes**; **SSRF guard** (§5.4). Event types are listed in §4.4 |
| **Sandbox** (API-07) | Built-in simulator, the same validator as live, `instant` by default (also `realistic`, seeded by invoice ID). Three ways to choose an outcome: (1) **magic recipient codes** (`RC00000`, `MC00000`, `NS`+5-digit SdI code, `TF00000` transmission failure, `SL00000` slow, 48 h on the sandbox clock); (2) **magic identifiers** that behave like production: a reserved test P.IVA yields 00305, a reserved CF yields 00306, an unknown-recipient magic code yields 00311 (the list is published in the docs and in `GET /v1/meta/sandbox`); (3) a **per-send scenario**: `POST …/send {"test_scenario": {"outcome": "NS", "errors": ["00404"], "delay": "PT2H"}}`, accepted only in test. Test helpers fire any notification (including custom NS errors or raw XML), deliver a received-invoice fixture (`b2b_22`, `b2b_eu_supplier`, `utility_bill`, `xades_signed`, `p7m_pem`) or raw XML/p7m, **advance the sandbox clock**, and reset. Notification XML follows `MessaggiFatturaTypes_v1.0`, with deterministic `IdentificativoSdI` and file names. **SLO:** sandbox `delivered` p95 ≤ 5 s after `send`; `sdk.invoices.waitFor(id, status)` hides the latency (API-10) |
| **SDK** | `@openfatture/sdk` (TS, zero runtime dependencies: fetch). Generated types (`openapi-typescript`) plus a hand-written layer: an auto `Idempotency-Key` reused across retries, retries with jitter on 409-in-progress/503/429/5xx (never on a problem with `retryable: false`, such as `429 sdi_deadline_at_risk`), auto-pagination iterators, `waitFor`, `webhooks.verify()` and `constructEvent()` with typed unions, `OpenFattureError` subclasses by `code`, `testHelpers` refused with live keys, decimal helpers, and a `companies.activationLink()` helper for platforms |
| **Offline libs** | `@openfatture/domain` (derivation, totals, validators, rule packs) and `@openfatture/fatturapa` (render, parse, XSD validate, p7m, XAdES envelope stripping), usable without any account: **the "dev tool" hook** |
| **CLI** (ROAD-03) | Package `@openfatture/cli`, binary **`ofa`**. It avoids the `openfatture` command installed by the unrelated PyPI project; the final name is an owner decision (D-24). Commands: `login`; `validate fattura.xml`, `parse`, `render` (**offline**); `invoices create\|finalize\|send\|watch`; `receive --out`; `listen --forward-to` (long-polls `/v1/events` and re-signs locally); `trigger invoice.rejected --sdi-code 00423`; `clock advance 15d`; `api get …`; `--json` everywhere; exit codes mapped to the problem `code` |
| **MCP** | Local stdio server `@openfatture/mcp`, **test keys by default**. Task-level tools: read (`list_invoices`, `get_invoice`, `explain_sdi_rejection`, `get_revenue_summary`, `validate_fatturapa_xml`, …), write (`create_customer`, `create_invoice_draft` returning `defaults_applied` and validation as a preview, `record_collection`), fiscal (`finalize_invoice`, `send_invoice`: `destructiveHint`; **agent key ⇒ approval required**). All invoice text is treated as untrusted data |
| **Quickstarts** (EN + IT) | Developer path: sandbox key in under 2 minutes → customer → invoice → `send{finalize:true}` to `RC00000` → `ofa listen` shows `invoice.delivered` → resend with a `test_scenario` NS 00404. Forfettario in 10 minutes; SRL quickstart; **platform quickstart** (account key → create company → activation link); receive invoices; webhooks in Node/Lambda (raw-body pitfalls); offline validation in CI; MCP with Claude. Every quickstart also has an "agent prompt" version |

### 2.3 Operator features (hosted operator and self-hoster)

- **The operator role** (SEC-08):
  - a Cognito group `operators` in the hosted pool, managed **only by an AWS administrator** (no API grants it);
  - TOTP is mandatory: the operator console refuses users without a verified software token;
  - operators have no tenant data access by default; break-glass read access is time-boxed and audited.
- **Verification queue** (SEC-01): VAT-ownership requests with their evidence, plus a recorded checklist (§4.8).
- **Provider configuration:**
  - The hosted operator keeps the Aruba Premium credentials in Secrets Manager (names in code, values set by a human) and configures callbacks in the Aruba panel (OTP).
  - Self-hosters choose `sandbox`, `manual` or `pec` in v1.
  - Adapters declare capabilities (§4.2.1). The UI and API offer only what an adapter supports.
- **Environment matrix** (SEC-07):

  | Stage | Test mode | Live mode | Aruba secrets present |
  | --- | --- | --- | --- |
  | `prod` | sandbox simulator | `manual`; `aruba` **production** when `arubaEnabled=true` | `aruba/prod/*` only. **No DEMO secret** |
  | `dev` (optional, owner-approved) | sandbox simulator | `aruba` **DEMO** when `arubaDemo=true` | `aruba/demo/*` only |
  | CI (scheduled workflow) | — | DEMO contract suite only | GitHub Actions secret, set by a human |

  The worker refuses to build an Aruba client unless (stage, mode, host) is one of these combinations; an infra test and a unit test enforce it.
- **Provider bindings** per company (§4.2.3):
  - `planBinding` produces human steps (actor, place, OTP, detector);
  - `checkBinding` uses **read calls only** in production (`/auth/multicedenti`, a search scoped to the VAT). **No synthetic upload is ever sent to production Aruba**, with or without `dryRun` (SEC-07).
- **Operator console** (`/admin`, operator role only):
  - the verification queue;
  - bindings awaiting operator action (Aruba "add cedente");
  - transmissions in `reconciling` needing a decision (SEC-06);
  - quarantined inbound events for unknown VATs;
  - provider budget usage (hourly and annual tier counts, 429s, queue depth, sweep lag);
  - Aruba account expiry and space (`/auth/userInfo`);
  - DLQ and stream-failure redrive;
  - certificate and pin expiry.
- **Self-host first-run wizard:** health checks, bootstrap token, OIDC connection test, single company creation, adapter choice, AdE checklist.
- **Deploy profile and preflight guard:** `infra/deploy/prod.context.json`, non-secret, plus `npm run deploy:prod`. It refuses a diff that touches `Ledger`, `DataKey`, `Artifacts`, `Workspace`, `FiscalArchive`, `Backups`, `ProviderInbox`, the user pools, an export in use or the domain context unexpectedly [R:aws-live-state R9].

---

## 3. Domain model

### 3.1 Packages

| Package | Contents | Runtime |
| --- | --- | --- |
| `packages/domain` (`@openfatture/domain`) | Code lists, decimal-string money, parties, two-tier company fiscal profile, document model, totals engine, **derivation engine**, rule packs, validators L2/L3, sanitiser, identifier checks, Europe/Rome civil dates, the uncertainty register as data | Pure TS, browser + Node, no I/O |
| `packages/fatturapa` | XML renderer, XML parser (invoices FPR12/FPA12, receipts PA v1.1 and B2B v1.0, MT), vendored XSDs with a sha256 manifest, runtime XSD validation (libxml2 WASM), CAdES p7m unwrap (`pkijs`/`asn1js`; DER, base64 and PEM input), XAdES enveloped-signature stripping and signer metadata, SdI receipt-signature check (advisory), file-name rules, the PDF renderer | Browser + Node |
| `packages/providers` | Provider SPI contract, transmission-attempt model, `sandbox`, `manual`, `aruba` and `pec` adapters, budget scheduler interfaces | Node |
| `packages/storage` | The **key-value port** (get, conditional put/update/delete, prefix query on a sorted key, transact, TTL) with `dynamo`, `memory` and `sqlite` implementations and **one shared contract suite** (ARCH-06) | Node + browser (memory) |
| `packages/sdk`, `packages/cli`, `packages/mcp` | Clients | Node / browser (SDK) |
| `apps/api` | Fastify `/v1`, the entity repositories (above the KV port), handlers (`http`, `stream-router`, `webhook-deliverer`, `provider-worker`, `ingest`, `scheduler`, `cognito-triggers`), and the self-host server | Lambda + Node |
| `apps/fatturapa-worker` | A Lambda **with no DynamoDB permissions** that runs parse, p7m/XAdES unwrap, ZIP expansion, XSD validation and PDF rendering for untrusted or heavy inputs. The API, the ingest worker and finalize invoke it (SEC-12) | Lambda |
| `apps/web` | SPA, plus the public demo running `domain` + `fatturapa` + `storage/memory` + the sandbox adapter in the browser: **one implementation**, ending the current double maintenance [R:repo-map §7] | Browser |
| `apps/docs` | Astro Starlight EN/IT | Static |

### 3.2 Code lists

Generated from XSD 1.2.4 plus Allegato A 1.10, with a test asserting a 1:1 match with the XSD enumerations.

- `TipoDocumento` TD01–TD29. TD10–TD12 are excluded as invalid [R:fatturapa-sdi-rules §4.1].
- `Natura`: N1, N2.1, N2.2, N3.1–N3.6, N4, N5, N6.1–N6.9, N7. **Generic N2/N3/N6 are excluded** (00445).
- `RegimeFiscale` RF01–RF21 (RF03 absent). **RF21 is gated to transmission ≥ 2027-01-11** and offered only behind "ente del terzo settore", never as "forfettario" [V].
- `TipoCassa` TC01–TC22. TC22 = INPS; TC20 = ENPAPI; TC21 = ENPAP. ENASARCO goes in `AltriDatiGestionali CASSA-PREV`, not in a cassa block [V: R:forfettario §6.3].
- `TipoRitenuta` RT01–RT06; `CausalePagamento` (CU codes; descriptions [U]); `ModalitaPagamento` MP01–MP23; `CondizioniPagamento` TP01–TP03; `EsigibilitaIVA` I/D/S; `SocioUnico`; `StatoLiquidazione`; `AltriDatiGestionali` TipoDato values with meaning (INTENTO, NB1–NB3, ESENZSPORT, …).

### 3.3 Core types

These are sketches; Zod schemas are the source of truth and carry `.meta()` for OpenAPI.

```ts
type Mode = 'test' | 'live';
type Decimal = string;    // canonical "1500.00"; JSON numbers are rejected. Internal: BigInt scaled 1e8 (price/qty), 1e2 (amounts)
type CivilDate = `${number}-${number}-${number}`;   // Europe/Rome

type LegalForm = 'individual' | 'srl' | 'srls' | 'spa' | 'sapa' | 'snc' | 'sas' | 'cooperative'
               | 'studio_associato' | 'association' | 'other_entity';
type Segment = 'forfettario' | 'ordinario' | 'societa';
type ActivityKind = 'professional' | 'business';      // lavoro autonomo vs impresa (FISC-03)

interface Account { id: `acct_${string}`; name: string; kind: 'standard' | 'developer'; created: string; }

interface Company {                                    // mode-independent metadata
  id: `cmp_${string}`; account: `acct_${string}`; display_name: string;
  sandbox_only: boolean;                               // developer sandboxes can never go live (UX-02)
  live_status: 'inactive' | 'pending_provider' | 'active' | 'suspended';
  vat_verification: { state: 'unverified' | 'pending' | 'verified' | 'rejected';
                      method?: 'aruba_delegation' | 'pec_challenge' | 'operator_kyc'; verified_at?: string };
  live_adapter?: 'manual' | 'aruba';                   // hosted; self-host adds 'pec'
}

interface CompanyFiscalProfile {                       // stored twice: PROFILE#live (authoritative) and PROFILE#test (copy)
  // invoice-critical (asked at onboarding)
  segment: Segment; legal_form: LegalForm; tax_regime: RegimeFiscale; activity_kind: ActivityKind;
  identity: { vat_number: string; tax_code: string; country: 'IT';
              name: { denomination: string } | { first_name: string; last_name: string; title?: string } };
  seat: Address; rea?: Rea;                             // required only for Registro Imprese legal forms
  contacts: { email: string; pec?: string; phone?: string };
  bank_accounts: Array<{ iban: string; bic?: string; label?: string; default: boolean }>;
  social_security: { scheme: 'gestione_separata' | 'cassa' | 'artigiani_commercianti' | 'unknown'; cassa?: TipoCassa };
  forfettario?: { inps_recharge: { enabled: boolean; rate: '4.00' }; stamp_duty_policy: 'charge_customer' | 'absorb';
                  eu_services_nature: 'N2.2' | 'N2.1'; recharge_in_social_security_base: boolean; // U-05, U-19
                  c67_on_business_invoices: boolean };                                              // U-23
  ordinario?: { vat_default_rate: '22.00'|'10.00'|'5.00'|'4.00'; esigibilita_default: 'I'|'D';
                withholding?: { type: 'RT01'|'RT02'; rate: Decimal; causale: string };
                cassa?: { type: TipoCassa; rate: Decimal; withholding_on_cassa: boolean } };
  foreign_consumer_placeholder?: string;               // U-22
  approval_required?: boolean;                         // 4-eyes
  // cockpit-critical (asked later, from dashboard cards, UX-01)
  cockpit?: { ateco2025?: string[]; ateco2007_for_coefficient?: Array<{ code: string; coefficient: Decimal; evidence: 'unique'|'user_choice' }>;
              start_date?: CivilDate; startup_rate?: '5'|'15'|'unknown'; startup_attestation?: Attestation;
              gs_rate?: '24.00'|'26.07'; health_professional?: boolean; linked_parties?: LinkedParty[];
              prior_collections_this_year?: Decimal; eligibility_flags?: EligibilityFlags; foreign_suppliers?: boolean; vies_registered?: boolean | 'unknown' };
}

type Party =
  | { type: 'it_business'; name: string; vat_number: string; tax_code?: string; address: Address;
      delivery: { recipient_code: string } | { pec: string } | { none: true }; is_withholding_agent?: boolean }
  | { type: 'it_entity'; name: string; tax_code: string; address: Address;            // condominium, association (FISC-03)
      delivery: { pec: string } | { none: true }; is_withholding_agent?: boolean }
  | { type: 'it_individual'; first_name: string; last_name: string; tax_code: string; address: Address; email?: string; courtesy_copy: boolean }
  | { type: 'foreign_business'; name: string; country: string; tax_id: string; address: ForeignAddress }
  | { type: 'foreign_individual'; first_name: string; last_name: string; country: string; tax_id?: string; address: ForeignAddress } // FISC-08
  | { type: 'public_administration'; name: string; tax_code: string; office_code: string; address: Address; cig?: string; cup?: string };

interface InvoiceLineInput { description: string; quantity?: Decimal; unit?: string; unit_price: Decimal;   // may be negative
  discounts?: Array<{ percent?: Decimal; amount?: Decimal }>; vat?: { rate: Decimal } | { rate: '0.00'; nature: Natura };
  kind?: 'standard' | 'expense_reimbursement_analytic' | 'expense_reimbursement_flat';   // 'stamp_duty_recharge' is derived-only
  period?: { from: CivilDate; to: CivilDate }; activity_ateco?: string; item_code?: string; }

interface InvoiceInput { type?: 'invoice' | 'credit_note' | 'debit_note'; document_type?: 'TD01' | 'TD24' | 'TD04' | 'TD05';
  customer: string /* cus_ */ | Party; date?: CivilDate; series?: string; lines: InvoiceLineInput[];
  overrides?: { stamp_duty?: { charge_customer?: boolean }; social_security?: { recharge?: boolean } };  // per-invoice overrides (API-02), same shape as Invoice.overrides
  expected_total?: Decimal; payment?: PaymentTerms; notes?: string[]; references?: References;
  altri_dati_gestionali?: AltriDatiGestionali[]; fatturapa_overrides?: AllowlistedOverrides;  // SEC-03
  client_reference_id?: string; metadata?: Record<string, string>; }
```

Limits (ARCH-05): at most **500 lines** per document and a 256 KB serialised JSON cap; above that, `422 invoice_too_large`. Event snapshots never carry lines.

`Invoice`, the derived and persisted object, follows the response shape in [R:dx-benchmark §7.6]:
- `type`, `document_type`, `customer_details` (frozen snapshot), `lines` (with `derived`), `social_security[]`, `withholding_taxes[]`, `stamp_duty`, `notes[]` (each ≤ 200 characters, split automatically), `vat_summary[]`;
- `totals` (with signed `revenue_effect`), `payment`, `status`, `sdi` (`phase`, `scheduled_for`, `best_attempt`), `fiscal_issuance`, `payment_status`;
- `validation`, `defaults_applied[]`, `warnings[]`, `rules_version`, `derivation_stale`, `version`, `revision`;
- `related_document` (for TD04/TD05) and `artifacts` (§3.7).

`SelfInvoice` has the same shape with `supplier_details` in place of `customer_details`, and `related_purchase` (the foreign document it integrates).

### 3.4 Derivation engine (regime-aware defaults)

`derive(input, profile, customer, rulePack, today) → { invoice, defaults_applied[], warnings[], errors[] }` is pure and deterministic. It runs in the API, the SDK (preview), the CLI and the browser demo. It strips derived lines from its input first, so `derive(derive(x)) = derive(x)`.

**Evaluation order** (FISC-02), fixed and tested:
1. Normalise lines, then compute `PrezzoTotale` per line.
2. Compute social security on the lines: rivalsa or cassa on Σ non-derived lines.
3. Compute the **bollo trigger**: Σ of non-VAT line amounts (excluding derived lines) plus, if U-04, the social security from step 2. The bollo applies when the sum is > €77.47.
4. If the bollo applies and the policy is `charge_customer` (or the per-invoice override says so), add the derived **recharge line** of €2.00.
5. **Final social security** = rate × (Σ lines, plus the recharge line if `recharge_in_social_security_base` [U-19]).
6. Riepilogo, Imposta and totals (§3.6).
7. Withholding (RF01 only).
8. `expected_total` check.

**Forfettario (RF19).** All [V] unless marked [R:fatturapa-sdi-rules §17; R:forfettario §7]:

- RegimeFiscale `RF19`. Every line gets `AliquotaIVA 0.00` + `Natura N2.2`.
  - EU B2B services use `profile.forfettario.eu_services_nature`: **default N2.2**, N2.1 selectable with a warning [U-05]. A Natura the line sets itself (N2.2 or N2.1) warns with U-05 too; once U-05 is verified, only a line that departs from the profile's Natura warns.
  - Any explicit VAT > 0 is an error.
- `Causale` diciture, **date-switched by invoice `Data`**:
  - First Causale [V for Data ≤ 2026-12-31]: "Operazione effettuata in regime forfettario ai sensi dell'articolo 1, commi da 54 a 89, della Legge n. 190/2014 e successive modificazioni" (138 characters).
  - Second Causale, the **c.67 declaration**: "Operazione non soggetta a ritenuta alla fonte a titolo di acconto ai sensi dell'articolo 1, comma 67, Legge n. 190 del 2014 e successive modificazioni" (150 characters).
    - It is **printed for professionals and, by default, for businesses too** (U-23). c.67 (new TUIR art. 235 c.4) concerns the revenues of the regime generally, the declaration is harmless where no withholding would apply, and it covers forfettario agents whose commissions would otherwise suffer withholding (FISC-03).
  - For `Data` ≥ 2027-01-01 (U-01, FISC-06): **the commercialista chooses** between (a) keeping the AdE-published 2026 wording until AdE publishes new wording, and (b) a dual citation of the new TUIR articles 232–243 (D.Lgs. 117/2026) with the old references.
    - The rule pack ships **option (a) as the default** until that sign-off, because (b) is our own drafting, not AdE text.
    - Spelling stays "forfettario" in both.
    - The swap is a rule-pack change. A single dismissible banner per company explains it, never a per-invoice badge.
  - All Causali are validated for Latin-1 and ≤ 200 characters.
- **EU B2B services by a forfettario** (FISC-04), when the customer is `foreign_business` in an EU country:
  - an L3 advisory about **VIES registration** (normally needed for intra-EU B2B services [S: R:forfettario §7.5]);
  - an L3 advisory about the **Intrastat list of services rendered** (Circ. 10/E 2016 §4.1.2 lett. c [V for 2016]; current thresholds [U]);
  - a third `Causale` "Inversione contabile" **[reviewer, unverified: art. 21 c.6-bis DPR 633/72; renumbered in the TU IVA from 2027]**, on by default as U-20;
  - a checklist entry.
- `DatiRiepilogo` gets `RiferimentoNormativo` (≤ 100 characters), date-switched the same way. Allegato A requires it for the Natura operations; SdI does not check it [V].
- No `DatiRitenuta`; adding one is an error (`regime.rf19.withholding_forbidden`).
- **INPS 4% rivalsa** (Gestione Separata only): a `DatiCassaPrevidenziale` block `TC22`, `AlCassa 4.00`, `ImportoContributoCassa`, `ImponibileCassa`, `AliquotaIVA 0.00`, `Natura N2.2`.
  - The default is the cassa block, matching the AdE web tool [S]; a line-based alternative is configurable [U-06].
  - Its amount enters the N2.2 riepilogo (00422) [V].
  - Rivalsa is **impossible** for artigiani/commercianti and mutually exclusive with a cassa integrativo [V].
  - Order casse (TC01–TC21) use their integrativo rate from the profile ("da verificare").
- **Bollo:**
  - **Trigger** (step 3 above): non-VAT amounts are lines whose Natura is in the rule pack's `stamp_duty_natures` = {N2.1, N2.2, N3.5, N3.6, N4}, plus cassa amounts with those natures if U-04 applies; any derived recharge line is excluded; the bollo applies above **€77.47** [V threshold].
    - Including cassa amounts is a conservative legal reading [U-04]. AdE's elenco B automation sums only line `PrezzoTotale`. Over-applying costs €2; under-applying exposes the user to sanctions.
    - N1 lines raise a "verifica bollo" warning [U].
    - Excluded from the trigger: self-invoices and integrations TD16–TD19 and TD28 [V].
    - **`XXXXXXX` (foreign-customer) documents are NOT excluded.** AdE's elenco B *automation* skips them, but elenco A includes them when flagged, and the bollo is due on non-VAT amounts above €77.47 [V: R:fatturapa-sdi-rules §15].
    - Export and intra-EU goods natures (N3.1/N3.2) are not in the trigger set (Tabella B exemption [S]).
  - **Output:** `DatiBollo/BolloVirtuale=SI`, `ImportoBollo=2.00` [V].
  - **Policy `charge_customer` (default):**
    - adds the derived line "Rimborso imposta di bollo" €2.00 at 0% with Natura **N2.2** (N1 configurable [U-02]);
    - **includes the €2 in `ImportoTotaleDocumento`** (AdE Dec 2025 guide [V]);
    - counts the €2 as revenue (Risposta 428/2022 [V]).
  - **Policy `absorb`:** no line, and the €2 is **not** included in the total [U-03]; a warning explains this. The issuer still pays.
- **Analytic expense reimbursements:** a line `kind: expense_reimbursement_analytic` at 0% + N2.2 [U on Natura]. It is excluded from thresholds and income only if the user attests traceable payment (Risposta 213/2026 [V]). Flat reimbursements and kilometre allowances are ordinary revenue [V].
- **Delivery and blocking:** a courtesy-copy flag for `0000000` without PEC; **`XXXXXXX`** for foreign customers; health-professional + `it_individual` → `sdi_blocked: true` (the PDF-only document type `paper_health`, outside SdI) [V].
- **Foreign consumer without `tax_id`:** `IdCodice` and `CodiceFiscale` take the company's `foreign_consumer_placeholder`, recorded in `defaults_applied` and warned [U-22] (FISC-08).

**Ordinario and società (RF01):**

- The line rate defaults from the profile. Zero-rate lines require a Natura, with `RiferimentoNormativo` required by our rules (AdE "obbligatorio", not SdI-checked [V]).
- Reverse-charge sales use N6.x with a note. N6.x with EsigibilitaIVA S is blocked (00420).
- **Withholding** (FISC-03): RT01 at the profile rate applies **only when** `activity_kind = professional` (including a studio associato) **and** the customer's `is_withholding_agent` is true.
  - The flag defaults to true for `it_business` and `it_entity`, and false for `it_individual` and foreign parties. It is editable per customer, for example for a forfettario customer, who is not a withholding agent.
  - The CausalePagamento default is 'A' [U-13].
  - `ImportoTotaleDocumento` does **not** subtract withholding; `ImportoPagamento` = total − withholding [V: R:fatturapa-sdi-rules §6.6].
  - A sole trader (`activity_kind = business`) never gets a default withholding.
- Cassa for professionals: `DatiCassaPrevidenziale` with the profile rate and the line VAT rate; `Ritenuta=SI` on the cassa block only if configured.
- REA block for Registro Imprese legal forms. EsigibilitaIVA from the profile (S only for PA, which is v1.1).
- **ContattiTrasmittente is never filled from the tenant** (the Aruba 0094 check) [V].

**Explainability and overrides.** Every derived field appends `{pointer, rule, source_url, confidence}` to `defaults_applied`. Experts override through:
- typed blocks (`references.purchase_order|contract|agreement{id,date,cig,cup}`, `altri_dati_gestionali[]`);
- **`fatturapa_overrides`, which is an allowlist** (SEC-03): `DatiOrdineAcquisto`, `DatiContratto`, `DatiConvenzione`, `DatiRicezione`, `DatiDDT`, `DatiTrasporto`, `AltriDatiGestionali`, `Allegati` and `DatiVeicoli`, each typed by its XSD fragment. Any other path is `422 override_path_not_allowed`. Identity, regime, transmission data, number, date, totals and riepilogo can **never** be overridden.

**Last-line invariant** (SEC-03): after `prepare()` and before `submit()`, the worker parses the final bytes and asserts all of the following. A failure fails closed and raises an alarm.
- `CedentePrestatore/IdFiscaleIVA` and `CodiceFiscale` equal the company's **verified** identity (or, for `manual`, the live profile identity);
- `Numero` and `Data` equal the allocated values;
- `RegimeFiscale` equals the profile;
- the mode is live;
- the SHA-256 equals the attempt record.

### 3.5 Validation layers

Each rule has an ID equal to its SdI code where one exists, bilingual messages, and a JSON pointer plus a FatturaPA path [R:fatturapa-sdi-rules §19].

| Layer | Content | Blocking |
| --- | --- | --- |
| **L0 schema** | XSD 1.2.3 and 1.2.4, checksum-pinned, chosen by **expected reception date** (send time + adapter allowance; 1.2.4 from 2027-01-11) and re-checked at send. Choice rules (Denominazione XOR Nome+Cognome, 00200) | yes |
| **L1 SdI-equivalent** | Every "Local? yes" code in [R:fatturapa-sdi-rules §7]: 00001/00002/00003 (naming), 00200/00201, 00305/00306 (checksum only), 00313, 00330, 00400/00401, **00403 (date not after today; this is the only date rule SdI applies)**, 00404/00409 (own registry), 00411/00413/00414/00415, 00417/00418/00419/00420, **00421/00422/00423 (we generate with zero tolerance; the validator mirrors ±0.01/±1.00)**, 00424/00425/00427/00428/00429/00430, 00437/00438, 00443/00444/00445, 00460, 00471–00476 (with the broader TD list for 00471) | yes |
| **L2 identity** | P.IVA checksum, CF checksum and omocodia, VIES for EU IDs (advisory), IPA (v1.1) | checksum: yes; lookups: advisory |
| **L3 fiscal advisories** | **`numbering.date_order` (warning, FISC-01)**, bollo trigger vs flag, Natura without RiferimentoNormativo, deadline hints with adapter allowance (12 days, TD24 by the 15th, foreign purchases by the 15th, TD29 90 days), RF21 before 2027-01-11, forfettario guards (VAT > 0, €100k crossing, linked-party prevalence), EU B2B (VIES, Intrastat), health guard, every [U] default | errors for regime violations; warnings otherwise |
| **Sanitiser** | Per-field projection to BasicLatin or Latin-1 (`’`→`'`, `“”`→`"`, `€`→`EUR`, `–—`→`-`, NBSP → space, C0 controls stripped); length limits (Denominazione 80, Nome/Cognome 60, Indirizzo/Comune 60, Descrizione 1000, Causale 200 repeatable, Numero 20 BasicLatin). It **never truncates identifiers**; text truncation requires the user's confirmation | — |

### 3.6 Totals and rounding (SdI algorithms, zero tolerance)

From [R:fatturapa-sdi-rules §6]:

1. **Line:** `PrezzoTotale = round((PrezzoUnitario ⊖ discounts) × Quantita, 2)`, half-up for positive values and **half away from zero for negative values** (API-05). Quantita defaults to 1. Discount amounts are summed; discount percentages cascade; when a block has both, the amount wins. Computed in BigInt micro-units (1e-8) and emitted with 2 decimals.
2. **Riepilogo groups** by (AliquotaIVA, Natura, EsigibilitaIVA), and a Natura group by RiferimentoNormativo too: `ImponibileImporto = Σ PrezzoTotale + Σ ImportoContributoCassa` (the lines and cassa shares of the block). A block has one RiferimentoNormativo, required for the Natura operations [V: Allegato A §2.1.8], so lines of one Natura citing different norms get a block each; a cassa block on fees under several norms is shared among their blocks pro rata to the fees, to the cent, as it is part of the fees' base and follows their treatment [S: art. 13 c.1 DPR 633/1972]. A taxable rate keeps one block (Imposta rounded once per rate) with the first norm given; `vat.legal_reference_not_in_summary` warns about another. SdI accepts several blocks per rate: 00419 counts at least one, and 00422 sums every block of the rate [V: Elenco controlli 2.1; Allegato A App. 1, 00422].
3. **Imposta** per group: `round_half_up(rate × ImponibileImporto / 100, 2)`. Every rate and Natura used appears in the riepilogo (00419/00443/00444).
4. **Document total:** `ImportoTotaleDocumento = Σ Imponibile + Σ Imposta`. When the bollo is charged to the customer, the €2 is already in the totals through its derived recharge line (N2.2, part of the riepilogo), so it is **never added a second time**. Withholding is not subtracted.
5. **Payment amount:** `ImportoPagamento = total − Σ ritenute`.
6. **`revenue_effect`:** `+total` for `invoice` and `debit_note`, `−total` for `credit_note`, `0` for `self_invoice`.

The existing integer-cent code and its half-up logic are kept and extended [R:repo-map §14]. A property-based suite (fast-check) checks that render → parse → re-validate passes 00421/00422/00423 for random inputs, including negative lines, and that derivation is idempotent. A golden fixture set is cross-validated in CI by the Python preflight oracle.

### 3.7 XML generation, artifacts and parsing

- **Renderer.** A structured object model is serialised with a safe XML writer, not string concatenation. Output: `versione=FPR12` (FPA12 is model-only in v1), namespace `…/fatture/v1.2`, `SistemaEmittente=OPENFATT`.
  - The `DatiTrasmissione` block is **owned by the adapter's transmission profile**. Aruba: `IdTrasmittente IT01879020517`, no ContattiTrasmittente, a unique `ProgressivoInvio` ≤ 10 characters. Manual and PEC: the transmitter's codice fiscale [V: R:aruba-api §6.1].
  - Multiple `Causale` elements for long notes; `DatiPagamento` from terms/method/IBAN; `DatiFattureCollegate` for notes and integrations; `Allegati` optional (counts toward 5 MB).
- **Three named artifacts per document** (FISC-05):

  | Artifact | What it is | Where | Mutable? |
  | --- | --- | --- | --- |
  | `canonical` | Our render with an adapter-neutral transmission profile; regenerable from the model | `Workspace` bucket, content-addressed key | Re-rendered on each revision |
  | `prepared` (one per transmission attempt) | The bytes handed to the adapter after `prepare()`: transmission data set, file name assigned | `Workspace`, referenced by the attempt record | Immutable once submitted |
  | `fiscal_original` | **The file as accepted by SdI**: downloaded from Aruba with `includeFile` (the `.xml.p7m` Aruba signed); for `manual`, the prepared bytes whose SHA-256 matches the `Hash` in the imported SdI receipt, or the file the user uploads if they changed it; for `pec`, the bytes we sent, matched by receipt `Hash` | Copied to **`FiscalArchive`** with Object Lock **only at the terminal SdI outcome** (RC/MC) (SEC-10) | Immutable |

  - `GET /v1/invoices/{id}/xml` returns the fiscal original once it exists, otherwise the canonical render. The response header `OpenFatture-Artifact: fiscal_original|prepared|canonical` says which one was returned.
  - Where a receipt carries `Hash` (B2B RC/MT [V: R:fatturapa-sdi-rules §0]), the stored hash is verified against it. A mismatch raises an alarm and is shown to the user.
- **File names** (FISC-11).
  - For client-named channels (manual, PEC): `IT<CF transmitter>_<5 alphanumeric>.xml`.
  - The 5 characters are **allocated randomly** within the 62⁵ space and guarded by a conditional put on `FNAME#<prefix>#<chars>`, never reused, never derived from the invoice number (00002) [V]. The user may fix the first character (Impostazioni → Invio) to separate OpenFatture's names from other tools they use.
  - The docs explain the 00002 error and its fix.
  - For Aruba, **Aruba assigns the name** (`uploadFileName`), so we store it and never invent it [V].
- **Parser** (SEC-04), run only inside `apps/fatturapa-worker`.
  - Hardened: no DTD or entities, depth, tag and size caps, strict namespaces; **processing instructions are ignored**; reuses the gateway's parser posture [R:repo-map §8].
  - Handles UTF-8 and ISO-8859-1/Windows-1252 declared encodings, FPR12 and FPA12, lotto (N bodies → N received invoices), and Allegati extraction (stored as opaque bytes, never rendered).
  - CAdES p7m: unwrap (`pkijs`) from DER, base64 or PEM-armoured input; keep the original; record signer, signing time and certificate validity. Full trust validation is advisory.
  - **XAdES-BES enveloped** (`.xml` with `ds:Signature`): verify the structure, strip the signature for parsing, keep the original, record signer metadata.
  - **Receipts:** PA `MessaggiTypes v1.1` and B2B `MessaggiFatturaTypes v1.0` (RC/NS/MC/MT/NE/DT/AT/EC/SE; `IdentificativoSdI` as a **string**) [V].
  - SdI receipts are themselves signed; signature verification is **advisory** [U: the SdI signing certificate chain was not researched]. Receipt import for `manual` relies on the `Hash` match plus the IdSdI format.
  - Fixtures cover script-in-XML (XHTML namespace), an SVG attachment, a stylesheet PI, XAdES and PEM p7m.
- **Vendored references** (PR-13): XSD FPR12 1.2.3 and 1.2.4, VFSM10 1.0.3 (parse-only), both receipt XSDs and Elenco controlli 2.1 metadata, each with a URL, retrieval date and sha256 in `references/sources.json`. The stale README is fixed [R:fatturapa-sdi-rules §0.2].

### 3.8 Lifecycle

There is a single fiscal `status`, with payment as a separate axis. Transmission attempts are records of their own (SEC-06). From [R:dx-benchmark §7.6], amended:

```
draft ──finalize──▶ finalized ──send──▶ submitting ──▶ submitted ──RC──▶ delivered
  │                    │  │                (phase: queued → in_flight → reconciling)
  │                    │  └─reopen─▶ draft (number kept, revision+1)          (FISC-09)
  │                    └─void (only highest number in series/year)─▶ voided (number released)
  └─send{finalize:true}─▶ (finalize, then send)                              (API-10)
submitting ──provider rejects synchronously──▶ transmission_failed ──send──▶ submitting (new attempt)
finalized ──mark_sent (manual: user uploaded on F&C)──▶ submitted ──receipt import──▶ delivered | not_delivered | rejected
submitted ──MC (B2B)──▶ not_delivered   (fiscally ISSUED; available in the recipient's AdE area)
submitted ──NS──▶ rejected              (NOT issued; edit allowed except number/date; resend = new attempt, new file name)
PA (v1.1): delivered ─EC01─▶ accepted | ─EC02─▶ refused | ─DT─▶ deadline_passed ; not_delivered ─AT─▶ undeliverable
```

- **Attempts.** Each `send` creates `TX#<inv>#<n>`: prepared SHA-256, provider file name, IdSdI, provider state, outcome, notifications.
  - The invoice status is **derived from the best attempt**, ranked delivered > not_delivered > submitted > in flight > rejected > failed.
  - An NS on attempt *n* **never** overrides an RC/MC on another attempt.
  - An NS **00404 (duplicate) on a resubmission** is classified as `duplicate_of_earlier_attempt`: it triggers a lookup of the earlier attempt, and the invoice is not marked rejected.
- **`reconciling`.** An `unknown` submit outcome forces `reconcile()` before anything else. After **one** unsuccessful reconcile the attempt stays `reconciling`, an operator alarm fires, and **nothing is resubmitted automatically** until Aruba answers the 0034 question (§9.3 Q-4). The console then offers "resubmit the same bytes" or "mark failed" (SEC-06).
- `fiscal_issuance` is one of `not_issued | pending | issued | contested`:
  - `issued` for RC and B2B MC;
  - `not_issued` for draft, finalized-not-sent, voided and NS;
  - `contested` for PA EC02, whose handling is [U].
- Bollo quarter attribution uses `sdi.delivered_at` (RC) or `sdi.available_at` (MC) [V].
- Aruba status mapping:

  | Aruba status | OpenFatture status |
  | --- | --- |
  | Presa in carico | `submitting` (`phase=in_flight`, `provider_state=accepted`) |
  | Errore elaborazione | `transmission_failed` |
  | Inviata | `submitted` |
  | Scartata | `rejected` |
  | Non consegnata | `not_delivered` |
  | Recapito impossibile | `undeliverable` |
  | Consegnata | `delivered` |
  | Accettata | `accepted` |
  | Rifiutata | `refused` |
  | Decorrenza termini | `deadline_passed` |

  Status strings are matched case-insensitively [V: R:aruba-api §7.1].
- Received invoices: `received` → (PA receivers, v1.1) `outcome_sent` | `outcome_rejected` | `terms_expired`.
- Event names follow status names: `invoice.submitting`, never `invoice.sending` (API-08).

### 3.9 Fiscal uncertainty register (shipped as guarded, configurable defaults)

Each item ships with a warning in the UI, an explanation drawer, a configurable value and a "verificato dal commercialista" toggle per company. Changes go through rule-pack PRs, never hot-fixes.

| ID | Item | Default | Guard |
| --- | --- | --- | --- |
| U-01 | Forfettario diciture from 2027-01-01 (new TUIR artt. 232–243, D.Lgs. 117/2026) | **Keep the AdE 2026 wording** until the commercialista chooses or AdE publishes (FISC-06) | One banner per company in December 2026; rule-pack swap |
| U-02 | Natura of the bollo recharge line | N2.2 | Configurable N1 |
| U-03 | Bollo `absorb`: is the €2 included in ImportoTotaleDocumento? | Not included | Warning |
| U-04 | Cassa/rivalsa amounts toward the €77.47 trigger | Included (conservative) | Explanation |
| U-05 | Forfettario EU B2B services: N2.2 vs N2.1 | N2.2 | Configurable |
| U-06 | Rivalsa encoding: cassa block TC22 vs line | Cassa block | Configurable |
| U-07 | Contributo integrativo counted as revenue for thresholds | Excluded | Configurable per cassa |
| U-08 | F24 code for quarterly reverse-charge VAT for forfettari | "Da confermare" | Never invented |
| U-09 | PSP collection date (Stripe/PayPal) | Processor balance date | Editable |
| U-10 | RegimeFiscale of the foreign supplier block in TD17/18/19 | RF18 | Configurable |
| U-11 | LM/RR/RS worksheet line mapping | Draft only | Watermark "bozza" |
| U-12 | INPS GS acconto 80% (40+40) and causali PXX/P10 | As stated [S] | "Stima" label |
| U-13 | Withholding CausalePagamento default for professionals | 'A' | Configurable |
| U-14 | Credit-note effect on cash revenue and bollo on TD04 | Revenue reduced when refunded; bollo applies over €77.47 | Warning |
| U-15 | PA EC02 handling | Out of v1 | — |
| U-16 | DDL Bilancio 2027 thresholds (€100k income / €85k VAT; €115k/€100k exits; €35k cap) [P] | 2026 values only | Ship after GU publication |
| U-17 | Fate of invoices arriving at KRRH6B9 before the cedente is active | Order guard in the checklist | Ask Aruba (Q-6) |
| U-18 | Health ban scope (which professions and services) | Profile flag set by the user | Explanation with source |
| **U-19** | Is the recharged bollo part of the rivalsa/cassa base? (FISC-02) | **Excluded** (rivalsa on fees only) | Configurable `recharge_in_social_security_base`; both variants in the golden table |
| **U-20** | "Inversione contabile" annotation on forfettario services to EU businesses (FISC-04) **[reviewer, unverified]** | Included as a third Causale | Configurable; put to the commercialista with U-05 |
| **U-21** | Frequency of reverse-charge VAT payments for forfettari: quarterly (c.58 e-bis; TUIR art. 234 c.1 f) vs monthly (c.60; art. 234 c.3) (FISC-07) | Quarterly [S: R:forfettario §2.1] | Calendar label "da verificare" |
| **U-22** | Placeholder identifier for foreign consumers with no tax ID (FISC-08) | **No silent default.** The company sets `foreign_consumer_placeholder` once, with a suggested value shown as "valore in uso nella prassi, da confermare" **[reviewer, unverified]**. SdI does not check foreign `IdCodice` [V: R:fatturapa-sdi-rules §12] | `defaults_applied` entry and warning on each use |
| **U-23** | c.67 "non soggetta a ritenuta" Causale on forfettario invoices for business (non-professional) activity (FISC-03) | Included | Configurable `c67_on_business_invoices` |
| **U-24** | Whether invoice numbers must follow date order within a series (FISC-01) **[reviewer, unverified: Circ. 14/E/2019]** | Warning only | Commercialista confirms |
| **U-25** | TD17/18/19 `Data` default per case (EU services: receipt date or any date in that month; extra-EU: date of operation) (FISC-07) | As stated [S: R:forfettario §8.3] | Explanation shown with the default |

### 3.10 Rule packs

`packages/domain/rules/IT/{2026,2027}.ts` hold typed data. Each parameter has `value`, `effective_from`, `effective_to`, `source_url`, `confidence` (V/S/U/P) and `last_reviewed`. The pack covers:

- thresholds (85k/100k, employment cap 35k for 2025–2026 and 30k for 2027 [V] unless the DDL changes it [P]);
- tax rates and coefficient groups (ATECO 2007 groups per Allegato 4 [V]);
- INPS 2026 rates and amounts;
- bollo (€2, €77.47, natures, quarter calendar, €5k deferrals, F24 codes);
- diciture by `Data`, with the U-01 option;
- the SdI rule-set and XSD selection by **expected reception date** (`sdi-1.8.4` → `sdi-1.8.5` and XSD 1.2.4 on 2027-01-11);
- per-adapter latency allowances (Aruba 2 days, PEC 1 day, manual 0);
- the deadline calendar, with business-day roll-forward and the August 1–20 shift.

Vendored ISTAT ATECO 2025↔2022 correspondence: a build script downloads the official xlsx (pinned URL and sha256) and emits `ateco-2025.json`, including the ambiguity flag. We do **not** copy the research agent's derived file.

---

## 4. Architecture on the existing stack

### 4.1 Topology (target)

Stacks and their dependency order: **Data → Identity → App**, plus the independent **SdiTest** stack (ARCH-01).

```
Data (retained, existing):  Ledger (pk/sk, TTL, Stream NEW_IMAGE, GSI1, GSI2), DataKey, Artifacts (truststore; unchanged), Outbox + DLQ,
                            legacy Users pool (empty, export kept until OPS-B)
Data (new, additive):       Workspace (unlocked, lifecycle per prefix), FiscalArchive (Object Lock enabled, no default retention),
                            Backups (90-day expiry), ProviderInbox (raw callbacks, EventBridge-enabled, 90-day expiry)
Identity (new):             SES identity openfatture.com (DKIM, MAIL FROM mail.openfatture.com, config set "openfatture-<stage>"),
                            UsersV2 pool + triggers (pre-sign-up invite gate, custom message IT/EN), managed login v2 + branding,
                            prefix domain, WebClientV2, "operators" group
App:                        CloudFront openfatture.com ── S3 web (SPA); /docs/* behaviour with its own response-headers policy (CSP hashes)
                            api.openfatture.com ── REST API (regional) ── ANY /v1/{proxy+}, /health ── Lambda "api" (Fastify)
                            Regional WAF ACL "edge": associated with the REST API stage AND the UsersV2 pool
                            Legacy HTTP API /api/{proxy+} (until PR-57)
                            Lambdas: api, fatturapa-worker (no DynamoDB), stream-router, provider-worker, webhook-deliverer, ingest,
                                     scheduler, ops (expiry monitor, exports) — each with reserved concurrency (Σ ≤ 150)
                            DynamoDB Stream (INSERT filter: EVT#, JOB#, DLV#, AUD#) ─▶ stream-router ─▶ Outbox (jobs) | WebhookDeliveries SQS
                            EventBridge Scheduler rate(1 minute) ─▶ scheduler (due jobs and deliveries from GSI2, sweeps, budgets)
                            hooks.openfatture.com (REST API, regional) ── POST /aruba/prod/{method} ── IP resource policy + REQUEST authorizer
                               └─ S3 PutObject service integration ─▶ ProviderInbox ─▶ EventBridge rule ─▶ ingest
                            SNS openfatture-<stage>-alarms (fixed name)
SdiTest (existing):         unchanged except overlapping pins and desiredCount
```

There are no cross-stack cycles:
- the Identity triggers read the Ledger (Identity → Data);
- the WAF association and the JWT issuer are in App (App → Identity);
- the ProviderInbox notification goes through EventBridge, so it needs no Data → App reference.

A synth test fails on any cycle (PR-02).

### 4.2 Provider adapters

#### 4.2.1 Contract

The contract follows the SPI in [R:aruba-api §16.2], adopted as `packages/providers/src/contract.ts` with these clarifications:

- **The core owns state.** Adapters are stateless translators. Token cache, rate limiter, secrets, artifacts, clock and HTTP are injected through `ProviderContext`.
- **Canonical input is validated FatturaPA XML.** `prepare()` rewrites only `DatiTrasmissione` and returns the prepared bytes, which the core stores as the attempt's `prepared` artifact before calling `submit()`.
- `submit()` returns one of `accepted`, `validated`, `duplicate`, `rejected`, `deferred` or `unknown`.
  - **`unknown` forces `reconcile()` before anything else**; after one failed reconcile, the attempt waits for an operator (§3.8).
  - The idempotency key is `invoiceId:attempt`, never random per retry.
- Push and poll converge to `ProviderEvent`s with stable dedupe keys. Raw payloads are stored before processing.
- Capabilities are declared, not probed: signing, file-name authority, lotto, dryRun, duplicate guard, `schemaVersions`, receive routing, limits, **latency allowance** (FISC-10).
  - Aruba stays on `FPR12@1.2.3` until Aruba confirms 1.2.4. We never emit RF21, so the output is valid under both.
- `ArchivePort` is separate, because Aruba's conservation is contract-bound.

#### 4.2.2 Adapters in v1

| Adapter | Where | Transport | Verification needed | Notes |
| --- | --- | --- | --- | --- |
| `sandbox` | every test mode | in-process simulator | — | §2.2: magic codes, magic identifiers, `test_scenario`, clock, fixtures; **the same validator as live** |
| `manual` (B4) | **hosted live default**; self-host | none. The user downloads the prepared XML (or a ZIP), uploads it in F&C ("Trasmissione → Invia il file", ≤ 5 MB), then calls `mark_sent` (IdSdI optional) and imports the receipt from "Monitoraggio delle ricevute" | none (the user's own SPID/CIE upload is the control) | File names use the user's CF prefix (random 5 characters). Receipt import matches `Hash` and promotes the fiscal original |
| `pec` (B3) | **self-host** | SMTP to `sdi01@pec.fatturapa.it` for the first send, then the SdI address returned in the first reply; IMAP for receipts and inbound invoices with MT metadata | — (self-host: the operator is the company) | ≤ 30 MB per message; honours `TentativiInvio`; moves processed mail out of the mailbox per AdE advice [V: R:ade-setup §8] |
| `aruba` | hosted live, on request | Aruba REST v2 (`/services/invoice/upload` + v2 search/detail) | **`verified`** | §4.2.3–4.2.6 |
| `sdi-direct` | v1.1, self-host | SDICoop via the existing gateway plus a new `SdIRiceviFile` client | — | The operator's channel stays TEST |

#### 4.2.3 Bindings and onboarding modes (Aruba)

Preconditions for **any** binding request reaching the operator: `vat_verification=verified`, plus the mandate accepted by the company's representative.

- **Route A, `managed-sub-account`** ("cedente aggiuntivo" in the operator's Premium, public list price €15 + IVA/year):
  1. operator: add the cedente in the panel (OTP), using **only the verified contact** (email or PEC) from the verification record, never a free-text email;
  2. customer: consent email from Aruba;
  3. `GET /auth/multicedenti?vatCode` moves from PENDING to ACTIVE;
  4. customer: register KRRH6B9 on F&C (only now);
  5. read-only verification (search scoped to the VAT). **No probe upload.**

  Caveat: **the Premium holder owns the data**, and deletion erases it within 7 days [V: R:aruba-api §14.1]. This needs legal review (§9.3 Q-9).
- **Route B, `delegated-account`.**
  - The customer buys, or is resold, an Aruba Base account, completes the 9-step setup (SMS OTP) and enables the delega option. The operator runs "Connetti P.IVA" with WS ciclo attivo and passivo, and the customer accepts with an OTP.
  - Detection: a successful read call scoped to the VAT (error 0093 means "not yet").
  - The customer owns their data.
  - **An accepted delega is itself proof of VAT control** (`vat_verification.method=aruba_delegation`), because Aruba validated the Base account [R:aruba-api §14.2].
- `own-credentials` (self-host B1): v1.1.
- The binding model holds the actions `{actor, place, requiresOtp, detector, state}`. The UI turns them into a progress tracker. The operator console lists `pending_operator` actions with their age.
- **Pilot turnaround:** stated in the UI as "di solito entro 2 giorni lavorativi", tracked as a metric, and alarmed after 3 business days.

#### 4.2.4 Aruba adapter specifics

From [R:aruba-api §4–§10, §16.3, §17]:

- **Hosts.** A typed table (production auth/ws, DEMO auth/ws), a test that guards against swapping (one third-party library did swap them), and the environment-matrix assertion (§2.3).
- **Auth broker.**
  - One token per Aruba user, stored KMS-encrypted in DynamoDB with a conditional-write lease for single-flight refresh.
  - Refresh at about 25 minutes (refresh tokens last 60 minutes); a password sign-in at most once every 60 s.
  - On 401: invalidate, then one controlled re-auth.
  - Never sign in per request or per cold start.
- **Submit.**

  | Aruba result | Outcome |
  | --- | --- |
  | `0000` (or `""`) **with** `uploadFileName` | `accepted` |
  | 0034 | `duplicate` → reconcile |
  | 0002 / 0033 / 0092 / 0094 / 0096 / 0098 / 413 | `rejected` (synchronous), with the issue mapped to a pointer where possible |
  | 0093 | `deferred(binding_inactive)` |
  | 0095 | `deferred(provider_unavailable)` |
  | 0097 | `deferred(storage_full)` plus an operator alarm |
  | 0012 | re-auth once |
  | 0001 / 0013 / 5xx / timeout | `unknown` → reconcile |
  | **HTTP 429** | `deferred(rate_limited)`; **stop the bucket** and never retry with backoff, because each request extends Aruba's leaky-bucket TTL |

  Async FATRSM codes become `transmission_failed` with a bilingual explanation.
- **Reconcile** (SEC-06):
  1. `invoices-out/detail?filename` if a file name is known;
  2. otherwise `GET /api/v2/invoices-out` with `senderVatcode` and a ≤ 2-day creation window around the submit time, matching (number, date, receiver);
  3. if found, attach the result to the attempt;
  4. **if not found, stop**: `reconciling` plus an operator alarm, and no automatic resubmission (§3.8).
- **Status.** `invoices-out/detail?filename&includeFile=false`. Notifications come inline as base64 and are stored as `sdi_notifications`. At the terminal outcome, one `includeFile=true` fetch downloads the **fiscal original** (counted against the download budget).
- **Inbound.** `invoices-in/detail?idSdi&includeUnsignedFile=true`. We still unwrap locally, in the fatturapa worker, as a cross-check.
- **One invoice per file.** No lotto on outbound; a batch API fans out internally.

#### 4.2.5 Rate budgets, the send queue and the tenant ceiling (decision D-07)

- A central DynamoDB token-bucket scheduler with these buckets:

  | Bucket | Limit |
  | --- | --- |
  | `auth` | 1 per 60 s |
  | `upload` | the tier's hourly limit, or 30/min if untiered |
  | `search-out`, `search-in`, `notif-out`, `notif-in` | 12/min each |
  | `download` | 100 jobs/day and 50 MB/day |
  | `annual` | the tier's annual limit |

- The limits are **applied globally**, although Aruba states them per IP. That is strictly conservative, so we need **no NAT gateway or EIP** (saving about $35–45/month), unless Aruba requires IP allowlisting (Q-7).
- **The send queue** (API-06):
  - `send` always enqueues;
  - the scheduler drains **by legal deadline first** (oldest `Data`, then TD24 due dates), with fair share per company (deficit round-robin; no company gets more than 20% of an hour while others wait);
  - `sdi.scheduled_for` is an estimate from queue depth and budget;
  - `429 sdi_deadline_at_risk` (`retryable: false`) is returned only when the estimate would breach the 12-day term (§2.2).
- Priorities: user sends > callback confirmations > status reconciliation of open documents (oldest and nearest deadline first) > inbound safety sweep > backfill.
- **Tenant ceiling, stated** (ARCH-09). Assuming the operator's Premium is Tier 0 (60/h, 10,000/year) until Aruba answers:
  - the hosted service supports **≤ 50 active Aruba bindings and ≤ 8,000 Aruba-sent invoices per year**;
  - the trigger for a tier upgrade or a second Premium is 70% of either figure;
  - a full 2-day inbound sweep costs one search per binding per family, so 50 bindings take about 4–5 minutes per family at 12/min;
  - **sweep lag** is exported as a metric and alarmed at 30 minutes.

  These figures are recorded in ADR D-07 and published in the hosted-quotas docs page. `manual` sends consume no Aruba budget.

#### 4.2.6 Callbacks (decision D-08)

- Aruba posts up to about 6.7 MB of base64 JSON, over Lambda's 6 MB synchronous payload limit [V: R:aruba-api §10.4].
- **Design:** `hooks.openfatture.com` is an API Gateway **REST** API (10 MB payload) with a direct **S3 PutObject service integration**:
  - the raw body is written durably to `ProviderInbox` (KMS, key `aruba/prod/<method>/<yyyy>/<mm>/<dd>/<requestId>`) **before** the 200 reply;
  - an S3 failure → 500, so Aruba retries.
  - The prod stage exposes **only** `/aruba/prod/*`; a DEMO receiver exists only in the optional dev stage (SEC-07).
- **Authentication:**
  - a resource policy allows only Aruba's 5 source IPs (46.37.19.5/.6, 62.149.180.5/.6, 217.61.9.4);
  - a REQUEST Lambda authorizer compares the `Authorization` header in constant time against a hash held in Secrets Manager (no caching).
- **Processing:** an S3 Object Created event, delivered through EventBridge, triggers the `ingest` Lambda.
  - It reads the object from S3, so there is no payload limit.
  - It parses strictly, in the fatturapa worker.
  - It dedupes: createInvoice on `sdiIdentification + sdiInvoiceFileName`; createNotification on `notifyFileName`; updateInvoiceStatus on `invoiceFileName + status + updateDate`.
  - It **routes by `(countryCode, vatCode)` → binding** using `ROUTE#` pointers, which exist only for verified companies with active bindings. Unknown VATs go to quarantine plus an alarm.
- **Confirmation fetch:** a terminal status or an inbound invoice is confirmed via the API (detail) within the search budget before it changes fiscal state.
- **Polling** stays as reconciliation, because Aruba drops an event after 5 failed retries.
- ProviderInbox objects expire after 90 days; anything fiscal has by then been copied to FiscalArchive.

### 4.3 Received invoices and notification ingestion

All sources (Aruba push, Aruba poll, sandbox, manual import, PEC) produce `ProviderEvent`s, which the ingest pipeline handles:

1. Store the raw payload: in `ProviderInbox`, or under `Workspace/imports/` for manual uploads. Manual uploads use a **presigned POST** with `content-length-range` (≤ 50 MB ZIP, ≤ 5 MB XML) (SEC-11).
2. Dedupe with a conditional put of `PEVT#<provider>#<env>#<dedupeKey>`.
3. Route to a company and mode.
4. Extract in the **fatturapa worker**: unwrap p7m or XAdES, expand ZIPs with entry, ratio and size caps, parse, and sanitise for display.
5. Write, in one transaction: the received invoice, the supplier upsert, the register number, the event and the archive marker. The fiscal original is copied to FiscalArchive under `received/`; received invoices are issued documents, so retention applies immediately.
6. For outbound messages: update the **attempt** and recompute the invoice status by best attempt (§3.8), write `sdi_notifications` and emit an event.

### 4.4 Events, jobs and webhook delivery

- **Transactional outbox.** Any business write that changes observable state writes, **in the same `TransactWriteItems`**:
  - the entity;
  - an `EVT#<ulid>` item (type, snapshot-lite without lines, mode, version);
  - an `AUD#` audit item;
  - the `IDEMP#` record when one applies.

  No message is lost when a Put succeeds and a SendMessage fails [R:aws-live-state R6].
- **Stream router** (ARCH-04):
  - DynamoDB Stream with view type `NEW_IMAGE`; no consumer needs old images;
  - event-source mapping with a filter on `eventName = INSERT` **and** an sk prefix in {`EVT#`, `JOB#`, `DLV#`, `AUD#`}, so TTL `REMOVE` records and customer PII never reach the router;
  - `bisectBatchOnFunctionError: true`, `maximumRetryAttempts: 10`, `maximumRecordAgeInSeconds: 21600`, an **on-failure SQS destination** (`StreamFailures`), and an alarm on `IteratorAge` > 5 minutes;
  - for each `EVT#`: create one `DLV#<we>#<evt>` per subscribed endpoint (state `pending`, `next_attempt_at=now`), then set `dispatched_at` on the event and remove its `UNDISP` GSI2 key;
  - for each `JOB#` or `DLV#` insert: `SendMessage` to the Outbox (jobs) or `WebhookDeliveries` (deliveries) as the fast path;
  - for each `AUD#`: append to the day's audit buffer and, like an event, set `dispatched_at` and remove its `UNDISP` GSI2 key in the same transaction, so an audit record lost by the stream is mirrored by the sweep (amended in PR-21, [ADR-0028](adr/0028-events-outbox-stream-router-and-audit-archive.md)). The scheduler writes daily JSONL to `FiscalArchive/audit/` with an 11-year retention (SEC-10).
- **Reconciliation sweep:** every 5 minutes the scheduler queries GSI2 `UNDISP#*` for events and audit records older than 2 minutes without `dispatched_at` and re-dispatches them (audit records amended in PR-21). Records older than the stream's 24 h window are therefore never lost.
- **Jobs** (ARCH-03):
  - `JOB#<kind>#<id>` items hold `state`, `attempt`, `next_attempt_at`, `reason`, `lease_until` and a `fence`;
  - the provider worker **always deletes the SQS message**, then either completes the job or writes the next `next_attempt_at` (deferrals such as `rate_limited`, `binding_inactive`, `storage_full` and `provider_unavailable` can last hours);
  - the scheduler (every minute) queries GSI2 `DUE#<shard>` for `next_attempt_at ≤ now` and re-enqueues;
  - the Outbox's `maxReceiveCount 5` therefore only catches crashes, and its DLQ alarm means a bug, not a deferral;
  - the **worker timeout is 60 s**, asserted in an infra test; the Outbox visibility timeout is 180 s, so the event-source mapping is valid;
  - a **stuck-transmission sweep** queries GSI2 `OPEN#<shard>` for invoices in `submitting` longer than 30 minutes with no live job, or in `submitted` longer than 5 days without RC/MC/NS, and alarms.
- **Webhook delivery** (ARCH-04):
  - state is kept per (event, endpoint) in `DLV#` items (attempts, `next_attempt_at`, response code, key version and result), with a 30-day TTL capped at event expiry. The worker discards response bodies. A replay has its own delivery ID and retains the event ID. `DREF#<dlv>` indexes delivery history.
  - the first attempt goes via SQS; short retries (5 s, 5 min) use **SQS `DelaySeconds`** (≤ 900 s); longer retries are written as `next_attempt_at` and picked up by the scheduler from GSI2 `DUE#`. A pending delivery is in `DUE#` from creation, so a lost first message is sent again; the deliverer claims each attempt with a lease (amended in PR-21, see PR-41);
  - SQS message bodies are never mutated, and the queue's retention needs to cover only one wait;
  - **a per-endpoint circuit breaker** opens after 5 consecutive failures for an exponential cool-down; deliveries for an open endpoint are rescheduled without being sent;
  - **a per-endpoint concurrency cap** of 2 uses two expiring slots with fenced completion.
  - the deliverer has reserved concurrency 10, a 10 s Lambda timeout and a 6 s HTTP deadline.
  - HTTP 410 or five days of failures disable the endpoint. The developer console shows the reason. Optional email alerts use personal `webhook_notifications` preferences and a separate `WHALERT#` queue. The service defaults off and requires an explicit direct-owner opt-in for each mode, including test.
- **Event types (v1):**
  - `invoice.{created, updated, deleted, finalized, reopened, voided, queued, submitting, submitted, delivered, not_delivered, rejected, transmission_failed, reconciling, payment_recorded, paid, overdue, credit_noted}`;
  - `foreign_purchase.recorded` (internal, reviewed supplier evidence with or without a linked self-invoice draft),
  - `invoice_submission.simulated` (internal exercise using a marked XML file and a dedicated test ERP series),
  - `self_invoice.simulated` (internal sandbox exercise, never a submission or an SdI notification),
  - `self_invoice.{created, finalized, submitted, delivered, rejected}`;
  - `received_invoice.{created, updated}`;
  - `sdi_notification.received`, `transmission_exception.acknowledged`. Taking responsibility for a specific pair of invoice and attempt versions records follow-up without changing transmission evidence, fiscal issuance or an operator alarm.
  - `customer_notice.{recorded, withdrawn}` records a first-party report about informing the buyer after an MC. The immutable journal refers to a specific attempt. It cannot change the SdI result, fiscal issuance or receivable.
  - `customer.{created, updated, deleted}`;
  - `product.{created, updated, deleted}` (amended in PR-28: the catalogue's writes, like every business write, commit with an event);
  - `purchase.{created, classified}` (classification version and body reference for internal cost review),
  - `delivery_note.{created, revised, cancelled, issued, dispatched}` (internal inventory events, no addresses or prices),
  - `recurring_invoice.{created, paused, resumed, skipped, cancelled, automation, held}` (internal, no customer details, each generated draft emits `invoice.created`)
  - `quote.{created, decided}` (internal, no customer details or evidence, conversion emits `invoice.created`),
  - `statement.{imported, adjusted}`, `statement_export.created` (internal, no statement references or balances),
  - `collection.{created, deleted, held, released}`, `payment.{created, deleted, reversed}`,
  - `communication.{prepared, observed}` (internal only, no recipient or message content);
  - `company.{created, updated, readiness_changed, live_activated, vat_verification_changed}`;
  - `forfettario.threshold_{warning, exceeded}`;
  - `stamp_duty.quarter_closed`;
  - `invitation.{created, revoked, declined}`, `member.{joined, updated, removed}`;
  - `api_key.{created, rolled, revoked}`;
  - `historical_credit.reviewed` (internal owner decision), `preservation.{policy, observed}` (internal evidence journal), `receiving_route.observed` (internal, owner portal observation), `numbering_series.created`, `numbering_opening.{proposed, approved}` (internal, owner review), `webhook_endpoint.{created, updated, deleted, disabled, test}`, `webhook_delivery.replayed`, `webhook_notification.updated` (personal preference only). Endpoint management stays in the internal event log. Only the addressed endpoint receives a test ping.
  - `approval.{requested, decided}`.
- Event retention: 30 days via the API (`EVT#` items with TTL). Audit records: **11 years** in FiscalArchive (replacing "permanently").

### 4.5 DynamoDB key design (ARCH-02)

The design is additive only on the retained `Ledger` table: `pk`/`sk` strings are unchanged, **one GSI per deploy**, and each waits for ACTIVE. Keys are derived from the access-pattern table below, which is the first artifact of ADR-0006 (D-06).

**Access patterns**

| # | Pattern | Endpoint | Key or index | Order |
| --- | --- | --- | --- | --- |
| AP1 | Get an entity by ID | `GET /v1/<res>/{id}` | base `pk=CMP#c#m`, `sk=<TYPE>#<ulid>` (strongly consistent) | — |
| AP2 | Invoices by document date; filters status, type, series, payment status, date range | `GET /v1/invoices` | **GSI1** `gsi1pk=CMP#c#m#INV`, `gsi1sk=<date>#<number padded>#<ulid>`; date range via sk conditions; other filters via FilterExpression (pilot scale; a dedicated index is added later if needed) | date desc |
| AP3 | Invoices of one customer | `GET /v1/invoices?customer=` | base, materialised index items `XCI#<cus>#<date>#<inv>` written in the same transaction as the invoice (rewritten when a draft's date or customer changes) | date desc |
| AP4 | Self-invoices by date | `GET /v1/self_invoices` | GSI1 `CMP#c#m#SINV` | date desc |
| AP5 | Received invoices by reception; filter state, supplier | `GET /v1/received_invoices` | GSI1 `CMP#c#m#RIN`, `gsi1sk=<received_at>#<ulid>` | desc |
| AP6 | Collections and payments by date | `GET /v1/collections`, `/payments` | GSI1 `CMP#c#m#COL` / `#PAY` | date desc |
| AP7 | Customers by name, prefix search | `GET /v1/customers?q=` | GSI1 `CMP#c#m#CUS`, `gsi1sk=<normalised name>#<ulid>` | name asc |
| AP8 | Customer or invoice by `client_reference_id` (**unique**) | `GET …?client_reference_id=`; 409 on duplicate create | base **guard item** `UNQ#<type>REF#<sha256(ref)>` → id, written conditionally in the create transaction | — |
| AP9 | Customers by VAT (non-unique) | VIES helper, duplicate warning | base `XCV#<country><vat>#<cus>` | — |
| AP10 | Events | `GET /v1/events` | base `sk=EVT#<ulid>` (time-ordered) | desc |
| AP11 | Transmission attempts of an invoice | `GET /v1/invoices/{id}/transmissions` | base `sk=TX#<inv>#<n>` | asc |
| AP12 | Deliveries of an endpoint | `GET /v1/webhook_endpoints/{id}/deliveries` | base `sk=DLV#<we>#<evt>` | desc |
| AP13 | API keys of a company or account | `GET /v1/api_keys` | base `CMP#c` / `ACC#a`, `sk=KEY#<id>` | created |
| AP14 | Key lookup by secret | every keyed request | `pk=APIKEY#<sha256>`, `sk=KEY` | — |
| AP15 | Companies of an account | `GET /v1/companies` | base `pk=ACC#a`, `sk=CMP#<cmp>` | created |
| AP16 | Memberships of a user | session bootstrap | base `pk=USER#<sub>`, `sk=MEMBERSHIP#<acct\|cmp>` | — |
| AP17 | Due jobs and deliveries (global) | scheduler | **GSI2** `gsi2pk=DUE#<0..3>`, `gsi2sk=<next_attempt_at>#<pk>#<sk>`, KEYS_ONLY | asc |
| AP18 | Open transmissions by age (global) | stuck sweep | GSI2 `OPEN#<0..3>`, `gsi2sk=<state_entered_at>#<pk>#<sk>` | asc |
| AP19 | Undispatched events and audit records (global; audit records amended in PR-21) | reconciliation sweep | GSI2 `UNDISP#<0..3>`, `gsi2sk=<created>#<pk>#<sk>` | asc |
| AP20 | Operator queues (verification, bindings, reconciling) | `/admin` | GSI2 `OPSQ#<kind>`, `gsi2sk=<created>#<pk>#<sk>` | asc |
| AP21 | Inbound routing by VAT | ingest | pointer `ROUTE#<provider>#<env>#<country><vat>` (verified companies only) | — |

Every item carries **at most one** `gsi1pk` and **at most one** `gsi2pk`. GSI1 uses an **`ALL` projection** (Amended in PR-18: projection `ALL` by orchestrator decision, reversible until the Data deploy): a list row is the whole item, so a list shows any attribute and filters on any but the index keys it queries, `tenant` (the owner stamp the repository checks on every item it returns) and `ttl` (the expiry that keeps expired items off lists) included, and never reads its rows back. The `INCLUDE` list it replaces (`object`, `type`, `document_type`, `number`, `date`, `status`, `payment_status`, `series`, `counterparty_name`, `totals_gross`, `revenue_effect`, `livemode`, `inbox_state`, `updated`, `version`, plus `tenant` and `ttl`, amended in PR-14) lacked fields later list views need (AP5's supplier, AP7's customer fields, an invoice's `currency`), and widening a projection after the index exists takes a delete, a recreate and a backfill. The extra cost is the storage and write units of the list items' other attributes, negligible at pilot scale. Every GSI sort key ends with a unique value (GSI1 the object ID, GSI2 the item's `<pk>#<sk>`), because DynamoDB returns equal index sort keys in no particular order (amended in PR-14). GSI2 is `KEYS_ONLY`. Both attribute names are reserved from PR-14 on, even though GSI2 ships later.

**Items**

| Item | pk | sk | Notes |
| --- | --- | --- | --- |
| Account | `ACC#<acct>` | `PROFILE` | name, kind |
| Account member | `ACC#<acct>` | `MEMBER#<sub>` | account role; plus `USER#<sub>` / `MEMBERSHIP#ACC#<acct>` in the same transaction |
| Account → company | `ACC#<acct>` | `CMP#<cmp>` | AP15 |
| Account operator flags (amended in PR-25) | `ACC#<acct>` | `OPERATOR` | `platform_pilot`, activation-link cap (§2.1.1); written only by a system actor (the operator path, PR-50) |
| Account-creation guard (amended in PR-25) | `USER#<sub>` | `OWNED_ACCOUNT` | the account a user's first creation made; put once, TTL 72 h: concurrent first creations make one account |
| Company metadata | `CMP#<cmp>` | `META` | account, display name, `sandbox_only`, `live_status`, `vat_verification`, `live_adapter` |
| Fiscal profiles | `CMP#<cmp>` | `PROFILE#live`, `PROFILE#test` | Live is authoritative; test is a copy (SEC-02) |
| Company members | `CMP#<cmp>` | `MEMBER#<sub>` | plus `USER#<sub>` / `MEMBERSHIP#CMP#<cmp>` |
| Invitations | `CMP#<cmp>` | `INVITE#<sha256>` | Invited address, role and grants. Seven days. |
| Invitation pointers | `CMP#<cmp>` and `INBOX#<sha256>` | `JOIN#<id>` | Company lookup and verified inbox. Both expire with the invitation. |
| Daily limit | `CMP#<cmp>` | `INVITES_DAY#<UTC date>` | Conditional counter, seven days. |
| Verification requests | `CMP#<cmp>` | `VERIF#<ulid>` | method, evidence summary, checklist, decision; GSI2 `OPSQ#verification` while open |
| Provider binding | `CMP#<cmp>` | `BINDING#<provider>#<env>` | state, actions |
| Company / account keys | `CMP#<cmp>` or `ACC#<acct>` | `KEY#<id>` | metadata; the secret's hash lives in the lookup item |
| Mode-partitioned objects | `CMP#<cmp>#<mode>` | `CUS#`, `PRD#`, `SER#`, `INV#`, `SINV#`, `RIN#`, `COL#`, `PAY#`, `NTF#`, `WE#`, `EVT#`, `AUD#`, `JOB#`, `TX#`, `DLV#`, `XCI#`, `XCV#`, `UNQ#`, `MAIL#` (test outbox) + id | |
| Series counter | `CMP#<cmp>#<mode>` | `SERCTR#<ser>#<year>` | `next`, `last_date`; conditional update in the finalize transaction |
| Number guard | `CMP#<cmp>#<mode>` | `NUM#<ser>#<year>#<number>` | Conditional put; uniqueness; deleted by `void` |
| Purchase register counter | `CMP#<cmp>#<mode>` | `RINCTR#<year>` | |
| Sandbox clock | `CMP#<cmp>#test` | `CLOCK` | |
| Key lookup | `APIKEY#<sha256>` | `KEY` | owner (company or account), mode, scopes, agent flag, expiry |
| Idempotency | `IDEMP#<cmp>#<mode>#<sha256(method path key)>` | `IDEMP` | `state`, `lease_until`, `fence`, `status`, `resource_id`, fingerprint; TTL 72 h |
| Creation idempotency (amended in PR-25) | `IDEMP#USER#<sub>#<sha256(method path key)>` or `IDEMP#ACC#<acct>#<mode>#<sha256(…)>` | `IDEMP` | `POST /v1/companies`, which has no company yet: per user, or per account key's account and mode; written only in the unit that creates the company; TTL 72 h |
| VAT claim (verified only) | `VATCLAIM#IT<vat>` | `CLAIM` | One verified company per P.IVA. Unverified companies never claim, so squatting is impossible (SEC-01) |
| Global lookups (pointer items) | `PREF#<provider>#<env>#<fileName>` / `SDIID#<provider>#<env>#<idSdi>` / `ROUTE#<provider>#<env>#<country><vat>` | `PTR` | Workers only |
| Inbound dedupe | `PEVT#<provider>#<env>#<dedupeKey>` | `PEVT` | |
| File-name guard | `FNAME#<prefix>#<5 chars>` | `USED` | Random allocation (FISC-11) |
| Rate buckets | `RATE#<bucket>` | `STATE` | |
| Provider token | `PTOK#<provider>#<env>#<user>` | `TOKEN` | KMS ciphertext + lease |
| Invite codes (sign-up gate) | `INVCODE#<sha256>` | `CODE` | uses left, expiry, `ttl` (expiry + 30 days), label, created/last-used/revoked times, `consumers` (the Cognito user names that took a use: generated IDs, kept until the TTL; PR-15) |
| Legal acceptances | `CONSENT#<sub>` | `<terms\|privacy\|onerous_clauses>#<version>` | `accepted_at`, `source` (`sign_up`, `api`), `ip_hash` (HMAC-SHA256 under `consent-ip-key`; none at sign-up). Written once per version. A partition of its own, so the pre-sign-up role (`LeadingKeys` `CONSENT#*`) can never write `USER#` (PR-24) |
| Audit buffer (amended in PR-21) | `AUDBUF#<UTC day>` | `<at>#<pk>#<sk>` | one line per audit record mirrored that day; TTL 90 days; router and scheduler only |
| Events-core cursors (amended in PR-21) | `AUDARCH` / `SWEEP` | `CURSOR` | last archived audit day / where the scan sweep resumes; scheduler only |
| Negative key cache | (in-memory only) | — | 60 s per container |

- **TTL** attribute `ttl`. **Streams** `NEW_IMAGE` (PR-14).
- Reads by ID are strongly consistent; GSI lists are documented as eventually consistent.
- Large payloads (XML, PDF) live in S3, with pointers in DynamoDB. Item-size guard: 500 lines / 256 KB JSON (§3.3).
- Transactions stay under 100 items. The largest, finalize, touches 6–7 items.
- The legacy `TENANT#…/STATE` items are unused (0 items exist), and the old code path is deleted in PR-57.

### 4.6 Secrets and keys

- **Operator secrets** in Secrets Manager, readable only by the roles that need them:
  - `openfatture/<stage>/aruba/<env>/premium` (prod stage: `aruba/prod/*` only): username and password; provider-worker and scheduler roles only. **No DEMO secret exists in the prod stage** (SEC-07);
  - `openfatture/<stage>/aruba/<env>/callback-key-hash`: authorizer only;
  - `openfatture/<stage>/cursor-hmac`: API only;
  - `openfatture/<stage>/invite-hmac`;
  - `openfatture/<stage>/session-cookie-key`: API only (encrypts the refresh-token cookie);
  - `openfatture/<stage>/consent-ip-key`: API only, generated, retained and protected (the HMAC key of the IP hashes in acceptance records; never rotated; PR-24).
- CDK creates **placeholders** (no values in code; random values generated in-stack where a human never needs them). A human sets the Aruba values. Agents never read secrets.
- **Per-tenant secrets** (webhook signing secrets; later, own-credentials bindings): **KMS envelope encryption** stored in DynamoDB, with encryption context `{tenant, mode, purpose, id}`. The cost is about $0 per tenant, versus $0.40 per secret per month in Secrets Manager. Webhook secrets cannot be hashed, because we must sign with them.
- API keys are stored as **sha256 only**.
- The `DataKey` log-group condition is narrowed by **name pattern** (ARCH-08): `log-group:Openfatture-<stage>-*` and `log-group:/aws/lambda/Openfatture-<stage>-*`.
  - The pattern needs no cross-stack reference and no rename of retained log groups. The CloudFormation-generated names start with the stack name.
  - An infra test asserts that every log group in every stack matches the pattern.

### 4.7 Identity: Cognito v2 and the session token handler (decisions D-04, D-19, D-20)

The live pool is case-sensitive, `email` is not required and deletion protection is off. All three are immutable or must be fixed now, and the pool has **0 users** [V: R:aws-live-state §6].

**The Identity stack** (ARCH-01) owns the new pool and everything the pool references:

1. **PR-07 (first deploy):**
   - SES domain identity `openfatture.com` with Easy DKIM CNAMEs in Route 53;
   - MAIL FROM `mail.openfatture.com` (MX + SPF include amazonses);
   - a **dedicated configuration set** with bounce/complaint SNS and reputation alarms (ROAD-05);
   - apex `v=spf1 -all` and `_dmarc p=reject` (the `rua` address comes from context once a mailbox exists).

   DKIM verification can take hours. **PR-15 is gated on `VerifiedForSendingStatus=true`**, checked by the deploy script.
2. **PR-15:** `UsersV2` with:
   - `signInCaseSensitive: false`, email required, `deletionProtection: true`;
   - self sign-up enabled **behind the invite gate** (the pre-sign-up trigger checks `INVCODE#`, blocks disposable domains and normalises locale);
   - email verification by code; `AttributesRequireVerificationBeforeUpdate=[email]`;
   - password policy: 12+ characters, no composition rules (SEC-08); choice-based sign-in with password or **email OTP**;
   - SES `DEVELOPER` email from `no-reply@openfatture.com` (the eu-south-1 identity Cognito Milan requires);
   - a custom-message trigger (IT/EN by `locale`);
   - Essentials tier, managed login v2 with branding;
   - prefix domain `openfatture` (fallback `openfatture-login`), which removes the account ID from the login URL;
   - group `operators`.

   Threat protection (Plus tier) is **not** assumed. The v1 claim about "advanced settings" is removed (SEC-08). Plus can be bought later at $0.02/MAU [R:aws-live-state R3].
3. **WebClientV2:**
   - PKCE code flow, public client;
   - refresh-token rotation enabled, **without `ALLOW_REFRESH_TOKEN_AUTH`** (the repo already records the conflict in `infra/src/application-stack.ts`: "Explicit flows avoid Cognito's default REFRESH_TOKEN_AUTH, which conflicts with rotation"). Refresh goes through the `/oauth2/token` endpoint;
   - 15-minute access and ID tokens, a 30-day refresh token;
   - `WriteAttributes` restricted to `name`, `locale` and `zoneinfo`.
4. **Legacy pool:** stays in Data, retained, empty and still exported (`this.exportValue(legacyPool.userPoolId)`) until OPS-B. New logical IDs avoid domain-prefix collisions.

Tenancy, segment and roles live in DynamoDB, **never in Cognito custom attributes** [R:aws-live-state R2].

**Session token handler** (UX-07, Option A, ADR D-20):
- The SPA runs PKCE against managed login and posts `{code, code_verifier}` to `POST https://api.openfatture.com/v1/session`.
- The API exchanges the code at `/oauth2/token`, returns the access and ID tokens in the body (kept **in memory**), and sets the refresh token in a cookie:
  - name `__Host-of_rt`: `HttpOnly; Secure; SameSite=Strict; Path=/`, host-only on `api.openfatture.com`;
  - the value is **AES-GCM encrypted** with `session-cookie-key`.
- **Refresh:** `POST /v1/session/refresh` requires the custom header `OpenFatture-CSRF: 1`, an `Origin` equal to `https://openfatture.com`, and CORS with credentials **for the `/v1/session/*` routes only**. A reload or a new tab silently refreshes, so a twice-a-week user stays signed in for 30 days.
- **Logout:** `POST /v1/session/logout` revokes the refresh token at Cognito and clears the cookie.
- **Residual risk:** script running on `openfatture.com` could call the refresh route, as with any token handler. This is mitigated by the strict CSP (`script-src 'self'` for the app; build-time hashes for `/docs`, which contains no user content). A docs subdomain is a v1.1 option once a us-east-1 certificate exists.

A custom `auth.openfatture.com` and passkeys are v1.1: they need a us-east-1 certificate and therefore a us-east-1 bootstrap.

**Account and company creation:** `POST /v1/companies`, with an authenticated, confirmed user or an account key. It creates, in one transaction:
- the account (if the user has none);
- the company `META`;
- both profiles;
- the creator's memberships (both directions);
- the default series;
- the `test` partition seed.

Live starts `inactive`. Amended in PR-25: the transaction is one tenant unit of the new company (`administer: account`), live for a real company, test for a developer sandbox, which gets the test profile and partition only; without `account`, a user creates in the account they own, or in a new one when they own none (also when they only administer someone else's), under a per-user guard so concurrent first creations make one account.

**Migration if D-01 moves prod later:** the pool holds only invited users. The method is a Cognito **user-migration trigger** in the new account that authenticates against the old pool on first sign-in. It is written into ADR D-01 (ROAD-01).

### 4.8 Sandbox vs live, VAT-ownership verification and live activation (decisions D-05, D-18)

Every company has both partitions from day one.

- **`test`** is fully functional with the simulator and free, and it is **sealed from the real world** (SEC-02):
  - no email to non-members;
  - watermarked PDF/XML;
  - its own profile copy;
  - HTTPS-only webhooks with the same SSRF guard.
- **`live`**:
  - `inactive`: drafts allowed; `finalize` and `send` return **`403 live_mode_not_activated`** with the missing readiness items;
  - `pending_provider` → `active`;
  - `suspended`.
- **Developer sandboxes** (`sandbox_only=true`) have no live partition.

**VAT-ownership verification** (SEC-01). A P.IVA is public data, and SdI does not authenticate the cedente; the intermediary is the control. A company's `vat_verification` must be `verified` before:
- any Aruba binding request reaches the operator;
- `live_status=active` with a transmitting adapter (`aruba`);
- automated emails to non-members in live mode;
- a `VATCLAIM#` (uniqueness) and `ROUTE#` (inbound routing) pointer is created.

Accepted methods, in order of preference:

| Method | How | Available to |
| --- | --- | --- |
| `aruba_delegation` | An accepted Route B delega from the company's own Aruba Base account: Aruba validated that account by contract and SMS OTP [R:aruba-api §14.2] | Anyone choosing Route B |
| `pec_challenge` | An OTP sent to a PEC address the operator confirms against the public INI-PEC registry or a visura camerale for that P.IVA. Automated lookup only if a lawful API is identified [U] | Companies and registered sole traders, who have a registered PEC [U: R:ade-setup §4.4]. **Not** Gestione Separata freelancers, who often have no PEC [V/U: R:ade-setup §4.4] |
| `operator_kyc` (pilot) | The owner submits both sides of their ID and a VAT allocation certificate. A typed VAT number replaces the certificate if the operator confirms ownership independently. The [private review process](../infra/SDI-PRODUCTION.md#personal-rf19-verification-before-activation) uses a separate, short-lived inbox. The audit references the decision without retaining document images. Approval reserves ownership and leaves transmission and receipt disabled. | Eligible RF19 owners where private intake is enabled |
| *(v1.1)* SPID/CIE login via an OIDC aggregator | Proves the holder's CF; for a sole trader, the P.IVA holder's CF | Commercial decision (Q-20) |

`manual` live activation needs **no** verification: the user uploads to F&C under their own SPID/CIE, so OpenFatture transmits nothing in their name. OpenFatture still sends no automated email to third parties for an unverified company.

**Live activation** (`POST /v1/live_activation`, by the company's owner, or by the representative through an activation link) requires:
1. a complete invoice-critical live profile that passes validation;
2. a confirmed email; MFA for the owner, **required for SRL** and for any `aruba` route, recommended otherwise;
3. the chosen adapter:
   - `manual`: accepted immediately;
   - `aruba`: `vat_verification=verified` plus an `active` binding;
4. the user typing the company VAT number and accepting the route's mandate summary. For Aruba: "Inviamo le fatture allo SdI a tuo nome tramite Aruba PEC S.p.A. … Puoi revocare quando vuoi". For manual: "Tu carichi i file su Fatture e Corrispettivi; OpenFatture prepara i file e tiene traccia delle ricevute";
5. an email OTP.

Activation emits `company.live_activated` and an audit record. There is **no fiscal transmission by OpenFatture before this point**.

**Platform activation links** (API-01):
- An account admin (session or account key) calls `POST /v1/companies/{id}/activation_links`.
- The link opens a hosted page where the end-company's representative signs in or signs up (an invite code is not required for activation-link sign-ups; the link is the invitation, but while the sign-up gate is closed only accounts flagged `platform_pilot` can issue links, within a per-account cap; §2.1.1), reviews the profile, completes verification and accepts the mandate.
- The representative becomes a company member with the `owner` role. The platform's account admins keep `admin` on the company.
- The link is single-use, valid 7 days and bound to the company; its use is audited.

### 4.9 Rate limiting, audit, storage, backups, observability

- **Edge** (SEC-05):
  - the regional WAF ACL `edge`:
    - an IP-reputation managed rule;
    - a per-IP rate rule (2,000 requests / 5 min) on the API;
    - a tighter rule (100 / 5 min) on `/v1/session*` and on the Cognito pool;
  - the REST stage throttle (100 rps / burst 200);
  - reserved concurrency on every OpenFatture function, with Σ ≤ 150 of the account's 400 [R:aws-live-state §2]: api 60, fatturapa-worker 20, stream-router 5, provider-worker 2, webhook-deliverer 10, ingest 5, scheduler 2, triggers 5, ops 2, with headroom;
  - malformed keys are rejected by checksum before any DynamoDB read, and unknown key hashes go into a 60 s negative cache.

  CloudFront in front of the API is rejected for v1, because it needs a us-east-1 certificate and a CLOUDFRONT-scope ACL in us-east-1 (no us-east-1 bootstrap exists [R:aws-live-state, "Region coverage"]). The regional REST API, by contrast, shares one ACL with the Cognito pool.
- **In-app:** per-key token buckets (§2.2); the in-memory `@fastify/rate-limit` stays only as a per-container safety net.
- **Audit log:** append-only `AUD#` items for every fiscal act (finalize, reopen, void, send, credit note, live activation, verification decisions, key and webhook changes, member changes, binding changes, exports, break-glass). Each records the actor: user sub, or API key ID and agent flag. Mirrored daily to `FiscalArchive/audit/` with **11-year** governance retention.
- **Buckets** (SEC-10, SEC-11):

  | Bucket | Contents | Protection | Lifecycle |
  | --- | --- | --- | --- |
  | `Workspace` (new) | `renders/` (canonical, content-addressed), `prepared/` (per attempt), `test/` (all test-mode artifacts), `imports/`, `downloads/` (exports), `kyc/` (never used for documents; reserved) | KMS, versioning off, presigned POST for uploads | `test/` 90 d; `renders/` and `prepared/` 400 d (beyond the 12-day and NS windows); `imports/` 30 d; `downloads/` 7 d |
  | `FiscalArchive` (new) | **Live fiscal originals and their receipts, copied only at the terminal SdI outcome**; received invoices; `rejected/` (NS receipt plus rejected bytes); `audit/` JSONL | Object Lock enabled at creation, **no default retention**; retention set per object on PUT: originals, receipts and audit 11 years; `rejected/` 2 years. Governance mode, so the controller can erase with a documented break-glass bypass where the law requires it (amended in PR-24: or where the terms or the DPA commit us to it on a written request, §5.6) | none |
  | `Backups` (new) | Weekly DynamoDB exports | KMS; no Object Lock | expire after 90 days |
  | `ProviderInbox` (new, PR-51) | Raw Aruba callbacks | KMS | 90 d |
  | `Artifacts` (existing) | SdI trust-store object | **unchanged**; never used for tenant data | unchanged |

- **Backups:**
  - PITR (35 days) stays on;
  - a weekly on-demand DynamoDB export goes to `Backups`;
  - **one documented restore drill** (PITR to a scratch table plus an export import into a scratch table, then a consistency check) runs before the live pilot (ROAD-05);
  - we state explicitly that **FiscalArchive is not "conservazione a norma"** [V: R:fatturapa-sdi-rules §16]. We point users to the AdE free service, or to Aruba while the contract runs.
- **Observability:**
  - Fastify/pino JSON logs with redaction: `authorization`, cookies, `of_*` keys, `tax_code`, the `vat_number` of individuals, IBAN, email bodies;
  - EMF metrics: sends, outcomes by code, queue depth and `scheduled_for` lag, provider 429s, tier usage, sweep lag, webhook failures and open breakers, inbound quarantine, DLQ and StreamFailures depth, iterator age, oldest Outbox message age, verification and binding turnaround;
  - X-Ray on HTTP and workers;
  - one SNS topic (`openfatture-<stage>-alarms`, a fixed name; email subscription from deploy context, never committed). **Every alarm has an action**;
  - a scheduled pin and certificate expiry check (SdI peer pin, the imported SdI server cert, ACM certs in eu-south-1 and us-east-1) alarms at 30 and 7 days;
  - a **static status page** (`openfatture.com/status`, updated by the operator) and a `security.txt` (ROAD-05).
- **CloudTrail, GuardDuty, Config:** account-level decisions, taken in an org management account shared with the operator's other workloads (§9 D-01). OpenFatture adds a **cost budget** with an alert on the `Application=openfatture` tag. Activating cost-allocation tags is a console action.

### 4.10 Cost envelope (incremental, low volume, USD/month)

| Item | Estimate | Note |
| --- | --- | --- |
| Lambdas (api, worker, router, deliverer, provider worker, ingest, scheduler, triggers, ops), REST APIs, SQS, EventBridge Scheduler | < $4 | Pay per use at pilot volume; REST API at $3.50/M requests |
| DynamoDB on-demand + GSI1 (ALL) + GSI2 (KEYS_ONLY) + Streams + weekly export | < $3 | Export about $0.10/GB |
| Cognito Essentials | $0 | Under 10k MAU |
| WAF regional ACL (1 ACL, 4 rules), shared by the pool and the API | ≈ $9 | Price [U, Nov 2026 not re-verified] |
| SES | < $1 | $0.10 per 1,000 |
| Secrets Manager (≈5 operator secrets) | ≈ $2 | Per-tenant secrets via KMS envelope |
| S3 Workspace / FiscalArchive / Backups / ProviderInbox / docs | < $2 | Grows slowly |
| SNS, CloudWatch alarms (≈25) | ≈ $2.5 | |
| **Total new** | **≈ $20–24/month** | On top of the current ≈ $50 |
| Avoided | NAT gateway + EIP ($35–45), Fargate hooks receiver ($20–30), CloudFront WAF in us-east-1, Secrets Manager per tenant | |

**Recommendation (D-09).** The SdI TEST receiver costs ≈ $47/month idle. PR-06 adds a `sdiReceiverDesiredCount` context. After the pin rotation or its expiry, set it to 0 outside interoperability windows; the ALB alone still costs about $24. A full teardown is an owner decision, because the stack is deliberately protected.

---

## 5. Security and privacy model

### 5.1 Tenant and mode isolation

- Every repository call takes a `TenantScope {accountId, companyId, mode}` built **only** from the authenticated context:
  - an API key record (company key, or account key plus a verified `OpenFatture-Company` belonging to that account);
  - or a membership verified for the Cognito `sub` and the explicit `OpenFatture-Company` header.

  Keys are composed inside the repository; handlers never build `pk` strings.
- An ESLint rule bans `ScanCommand` and raw `pk` literals outside `packages/storage` and `apps/api/src/repo/`. A property test runs random cross-tenant, cross-account and cross-mode ID probes and expects 404, never 403, so object existence does not leak.
- Global pointer items (`PREF#`, `ROUTE#`, `SDIID#`, `VATCLAIM#`) are written and read only by workers. Inbound events never trust tenant identifiers in payloads beyond the VAT routing table, which holds **verified** companies only.
- Test credentials can never read or write live data, **including the live fiscal profile** (SEC-02). Test helpers return 404 in live.
- **The fatturapa worker has no DynamoDB permissions.** Untrusted bytes are parsed there, so a parser bug cannot become a cross-tenant incident (SEC-12).
- **Hardening option, v1.1:** per-request STS session policies with `dynamodb:LeadingKeys` scoped to `CMP#<cmp>*`.

### 5.2 Authorization matrix

**Account roles:** `account_owner` and `account_admin`.
- They create companies and account keys and manage account members.
- They have **admin on every company of the account**, except the actions reserved to the company owner (live activation, provider bindings and company deletion).

**Company roles:** owner, admin, member, approver (company option), accountant, viewer.

The matrix lists the maximum access for each role. New member grants can narrow it to a subset of resources and actions. The default grant allows drafting and reading the profile and catalogues. Only owners grant or change privileged roles. See [ADR-0029](adr/0029-team-access.md).

**Keys:**
- A key **belongs to its company or account**, not to its creator (API-09).
- Scopes are capped by the creator's role **at creation**; the cap is recorded in the audit log.
- Removing a creator leaves their organization credentials active. Review access history and rotate or revoke credentials during offboarding.

| Action | owner | admin | member | approver | accountant | viewer | Key scope |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Read invoices / received / customers / products (products amended in PR-28) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `*:read` |
| Create/edit customers, products, drafts | ✓ | ✓ | ✓ | ✓ | — | — | `customers:write`, `products:write`, `invoices:write` |
| Delete drafts | ✓ | ✓ | ✓ (own) | ✓ | — | — | `invoices:write` |
| Finalize, reopen, void; the first download of a live invoice's XML, which fixes its number as issued (amended in PR-31b) | ✓ | ✓ | ✓ | ✓ | — | — | `invoices:issue` |
| **Send to SdI** (fiscal act) | ✓ | ✓ | ✓ unless approval required | ✓ (never their own invoice when 4-eyes is on) | — | — | **`invoices:send`** (agent keys excluded) |
| Credit/debit notes | ✓ | ✓ | as send | ✓ | — | — | `invoices:send` |
| Record collections / payments | ✓ | ✓ | ✓ | ✓ | — | — | `collections:write` |
| Exports (accountant pack) | ✓ | ✓ | — | — | ✓ | — | `exports:read` |
| Fiscal profile edit (**live**) | ✓ | ✓ | — | — | — | — | `company:write`, **live keys only** |
| Fiscal profile edit (test copy) | ✓ | ✓ | ✓ | — | — | — | `company:write` (test keys) |
| Members and invitations | ✓ | ✓ (non-privileged roles) | — | — | — | — | Management only, bounded by the delegation ceiling. `members:read`, `members:invite`, `members:write` |
| API keys | ✓ | ✓ (operational only) | — | — | — | — | Management only. `keys:read`, `keys:create`, `keys:rotate` (own children), `keys:revoke` (operational) |
| Webhook endpoints | ✓ | ✓ | — | — | — | — | `webhooks:write` (admin-grade) |
| Create companies, activation links | account roles | account roles | — | — | — | — | account keys with `companies:write` |
| VAT verification request | ✓ | — | — | — | — | — | never via key (activation-link flow only) |
| Provider bindings, **live activation** | ✓ | — | — | — | — | — | never via key |
| Offboarding, delete company / close account | ✓ | — | — | — | — | — | never via key |

A key's write scope of customers or products includes reading them, as a Stripe restricted key's Write includes Read: `customers:write` reads customers, `products:write` reads products, so a write answering with the object written and a `duplicate_vat` warning naming other customers reveal nothing the key could not read (amended in PR-28). `invoices:write` reads invoices the same way: a draft write answers with the invoice (amended in PR-31a). `invoices:issue` includes reading. `invoices:send` grants only submission. `company:write` includes reading company details.

**Operator role** (hosted): see §2.3. A Cognito group managed only by an AWS administrator, with mandatory TOTP. `/admin` only; no tenant data access by default; break-glass read access is time-boxed and audited.

### 5.3 API key handling

- **Format and checks:** prefixed and checksummed, so offline typo detection and secret scanners work. A bad checksum is rejected before any database read. Stored as sha256 only and shown once.
- **Rotation:** roll with an overlap window of 0–168 h.
- **Usage tracking:** `last_used_at` is written at most once a minute.
- **Revocation:** new authentication checks read current state, including the parent of a delegated credential. Only misses are cached for 60 s.
- **Transport:** keys in query strings are rejected. `Authorization` is redacted in logs, and the API Gateway access-log format never includes it.
- **Agent keys:** cannot receive issuance, dispatch or company/account write permissions. A separate approval flow is future work.
- **Secret scanning:** register the `of_` prefix with GitHub's secret-scanning partner programme once the repository is public.

### 5.4 Webhook SSRF and delivery safety (SEC-09)

- **URL rules:** HTTPS on port 443 only, **in both modes**. There is no `localhost`; local development uses `ofa listen`.
- **Address checks:** **allow-list, not deny-list.**
  - DNS is resolved at delivery time (and at creation for early feedback), and the connection proceeds only if **every** resolved address is classified as global unicast by a maintained library (`ipaddr.js` `range() === 'unicast'`, with IPv4-mapped IPv6 normalised first).
  - This excludes, among others: loopback (`127/8`, `::1`), `0.0.0.0/8`, private ranges, CGNAT `100.64/10`, link-local `169.254/16` and `fe80::/10`, ULA `fc00::/7`, `192.0.0.0/24`, benchmarking `198.18/15`, documentation ranges, multicast, IPv4-mapped `::ffff:0:0/96` and NAT64 `64:ff9b::/96`.
  - **The resolved IP is pinned** for the connection (custom `lookup` in undici), which defeats DNS rebinding.
- **Redirects** are not followed and count as failures.
- **Response handling:** 10 s timeout; response body capped at 2 KB for the log.
- **Limits:** at most 16 endpoints per company; `enabled_events` must be explicit.
- **Signing:** secrets are KMS-encrypted. Payloads are snapshot-lite, with a thin option for PII minimisation. The deliverer runs outside any VPC, so there is no internal network to reach.

### 5.5 Inbound hardening and safe serving (SEC-04)

- **XML:** no DTD or external entities, depth, tag and size caps, processing instructions ignored (the SdI gateway posture).
- **ZIP:** entry count, ratio and size limits; no paths with `..`.
- **p7m:** an ASN.1 size cap and parsing only; no network fetches for CRL/OCSP in the request path. **XAdES:** structural checks only.
- **All of it runs in the fatturapa worker** (no data permissions).
- **Serving tenant-supplied bytes:**
  - received XML, p7m, attachments, imported ZIP members, and our own XML downloads, are served **only through presigned S3 URLs** (5-minute expiry) on the S3 origin;
  - with `response-content-disposition=attachment` and `nosniff`; attachments use `application/octet-stream`;
  - never inline from `openfatture.com` or `api.openfatture.com`.

  The readable view is rendered from the parsed model by React (escaped text), never from the XML. Allegati are never rendered.
- **Aruba callbacks:** IP allowlist, a constant-time key check, raw-body-first storage, schema validation and a confirmation fetch before any fiscal state change.
- **The SdI gateway** is unchanged and stays TEST-only.
- **Web:**
  - CSP `connect-src` is tightened to `'self' https://api.openfatture.com https://<cognito-domain>` (PR-19; as built, without the Cognito origin, see PR-19's amendments);
  - `Permissions-Policy` and COOP;
  - access tokens in memory; the refresh token in an HttpOnly cookie (§4.7);
  - cached immutable assets;
  - CSV formula-injection escaping is kept;
  - `/docs/*` has its own response-headers policy with build-time script hashes and no `unsafe-inline` for scripts (ARCH-07).

### 5.6 GDPR and fiscal retention

- **Roles:**
  - For its own users' accounts, the hosted operator is the **controller**. The legal entity that runs `openfatture.com` must be named before sign-up opens (§9.3 Q-10, ROAD-01).
  - For invoice content (tenants' customers and suppliers), the operator is a **processor**, with a DPA in the terms.
  - Aruba PEC S.p.A. and AWS are **sub-processors**.
  - Route A, Aruba's "managed sub-account", makes the Premium holder the Aruba-side owner of tenant data, which needs legal review (§9.3 Q-9).
- **Personal data:** the codice fiscale, the P.IVA of natural persons, names and addresses, IBANs and emails. Forfettario P.IVAs are personal data. The verification audit stores no document copies. When enabled, a separate private inbox holds evidence temporarily (§4.8).
- **Minimisation:** analytics carry event metadata only, never fiscal content [R:ux-benchmark §7.15]. Logs redact personal data. Webhooks offer a thin payload option.
- **Residency:** everything stays in eu-south-1 (DynamoDB, S3, SES, Cognito, Lambda). CloudFront is global edge, serving cached assets only.
- **Retention** (SEC-10):
  - **live** fiscal originals, their receipts and received invoices are kept for **10 years** (art. 2220 c.c. / assessment terms, flagged [U] in [R:fatturapa-sdi-rules §16]) on the legal-obligation basis (GDPR art. 6(1)(c)). FiscalArchive retention is 11 years in governance mode. Amended in PR-24: the privacy notice keeps the user's own data in them on art. 6(1)(b), as a commitment of the terms that survives closure, because the obligation to keep them is the user's, not the service's; an open point for the lawyer (legal/README.md);
  - **test artifacts, drafts, pre-send renders, voided documents and unsent finalized documents are never locked**; they live in `Workspace` under lifecycle rules;
  - table exports expire after 90 days, so data deleted at closure disappears from backups in about 90 days, as stated in the privacy notice (an export is removed about 91 days after it is written: S3 lifecycle rules run at midnight UTC and asynchronously; ADR-0021);
  - audit records are kept 11 years.
- **Account closure:**
  - offboarding (§2.1.9), then export everything (XML, PDF, CSV, JSON);
  - lock the company;
  - delete non-fiscal data (sessions, keys, webhooks, drafts, products, test partition) after 30 days;
  - keep fiscal records until the retention end, then purge them with a scheduled job;
  - delete the Cognito user.
- **Data-subject requests:** access via export; rectification of drafts and non-fiscal fields. Finalized fiscal content is corrected via credit notes, not edits. Erasure of locked objects where the law requires it uses the documented governance bypass (break-glass role, audited). Amended in PR-24: the bypass is also used where the terms or the DPA commit us to erasure on a written request: a user's request for the early erasure of their fiscal originals (terms §11.4; art. 17 GDPR where the data is personal) or a customer's instruction for the third-party data they hold (DPA §11, art. 28(3)(g) GDPR). Both are open points for the lawyer (legal/README.md), and the erasure record names the request and its ground.
- **Legal pages** (PR-24): privacy notice, terms of service, DPA, cookie notice (strictly necessary cookies only: the session cookie), in IT and EN, versioned, with acceptance recorded per user.
- **Breach handling and records of processing:** an operator runbook in the docs; `privacy@` and `security@` mailboxes (ROAD-05).
- **Pilot users' own data:** a pilot user's real P.IVA, CF, address and IBAN exist only in the production database they type them into. **Never** in the repo, fixtures, logs, screenshots or plan files. Fixtures use synthetic, checksum-valid identifiers generated by a helper.

### 5.7 Threat model summary (STRIDE-lite)

| Threat | Vector | Mitigation |
| --- | --- | --- |
| **Invoicing in someone else's name** (SEC-01) | Self sign-up with a victim's public P.IVA, then an Aruba binding or courtesy emails | `vat_verification` gate for Aruba, automated third-party email and inbound routing; operator uses only verified contacts; `VATCLAIM#` only for verified companies (no squatting); the last-line invariant on cedente identity; `manual` keeps the transmission under the user's own SPID |
| **Invoice phishing through our mail domain** (SEC-02) | Test or unverified live company emails a realistic PDF to a victim | Test mode: members only, plus the test outbox; live: verified companies only, a fixed subject, per-company rate limits, a dedicated SES configuration set with reputation alarms |
| Cross-tenant read or write (IDOR) | Guessing IDs; a forged `OpenFatture-Company` header; an account key used on a foreign company | `TenantScope` from auth only; membership and account-ownership checks; 404 on foreign IDs; lint and property tests |
| Mode confusion | A test key changing live fiscal settings | Partitioned keys and profiles; prefix-bound mode; live profile writes require live credentials |
| Fiscal-data tampering through overrides (SEC-03) | `fatturapa_overrides` rewriting the cedente, regime or number | Allowlisted paths only; the last-line invariant before `submit()` |
| Duplicate fiscal acts (SEC-06) | Retries, SDK double-POST (FIC's Python SDK bug [R:fattureincloud-api §8]), concurrent sends, reconcile-by-resubmit | Transactional idempotency with a lease; the state machine; the finalize transaction; attempt records; `unknown` → reconcile once, then operator; never an automatic resubmit before Aruba answers Q-4 |
| Number manipulation | Gaps, reuse, back-dating | Gap-free counter in a transaction; `void` only for the highest number; date-order warning; no delete after finalize; audit |
| Forged provider callbacks | An attacker posts to hooks | IP allowlist, constant-time key, confirmation fetch before fiscal transitions, quarantine for unknown VATs |
| Production Aruba misuse from tests (SEC-07) | A DEMO credential in prod; a "dryRun" probe that really sends | No DEMO secret in prod; the (stage, mode, host) assertion; read-only binding checks |
| Stored XSS / malware through received invoices (SEC-04) | Script-in-XML, an SVG or HTML attachment, a stylesheet PI | Presigned attachment-only downloads on the S3 origin; rendering from the parsed model; fixtures |
| Parser compromise (SEC-12) | A bug in libxml2-WASM, pkijs or the ZIP reader | The isolated fatturapa worker with no data permissions; pinned versions; `npm ci --ignore-scripts` |
| Webhook SSRF | A tenant registers an internal URL | §5.4 allow-list and IP pinning |
| XML/ZIP/p7m bombs, XXE | Received files, imports | §5.5 caps; parser posture |
| Account takeover / sign-up abuse | Credential stuffing, disposable sign-ups, email-change takeover, forwarded invitations | Invite gate; WAF on the pool; case-insensitive usernames; verification before email update; invitation bound to the invited email; MFA required for SRL and the Aruba route |
| Token theft via XSS | Injected script | Strict CSP; access tokens in memory; HttpOnly, SameSite=Strict, encrypted refresh cookie with CSRF header and Origin check; docs CSP hashes |
| Prompt injection via invoice text | MCP/agents reading supplier descriptions | Delimited untrusted fields; never in tool descriptions; agent keys need approval for fiscal acts |
| API flooding / noisy neighbour (SEC-05) | Anonymous request floods; a shared 400-concurrency account pool | Regional WAF per-IP rate rules; stage throttle; reserved concurrency (Σ ≤ 150); checksum pre-check; negative cache |
| Provider quota exhaustion (shared tier) | One tenant or a bug floods uploads | The queue with fair share; stop-on-429; annual tier alarms; the stated tenant ceiling |
| Operator or insider access | The org management account is shared [R:aws-live-state §2] | Recommend a dedicated member account (D-01); the operator group with TOTP; least-privilege roles; audit; break-glass procedure |
| Supply chain | npm packages, the container image | Lockfile; `npm ci --ignore-scripts`; pinned WASM/ASN.1 versions; `npm audit` in CI; SHA-pinned actions; npm provenance when publishing; ECR scan on push |
| PII leakage | Logs, analytics, error messages | Redaction; problem details never echo identifiers back except the pointer |

---

## 6. Documentation plan

- **Where and how:**
  - `apps/docs` uses Astro Starlight (built-in i18n), served at **`https://openfatture.com/docs/`** from the existing web bucket and distribution, in **its own CloudFront behaviour with its own response-headers policy** (ARCH-07):
    - a post-build script computes SHA-256 hashes of every inline script Starlight emits (theme selection and others) and writes the CSP into the CDK context file;
    - the CSP stays under CloudFront's header-length limit, which a test asserts;
    - no third-party scripts; Pagefind search is self-hosted;
    - the **Scalar API reference is served with "try it" disabled** in v1, and every operation has copyable code samples instead.
  - An e2e check loads search and the API reference and fails on any CSP violation report.
  - The fallback, if hashing proves impractical, is a `docs.openfatture.com` subdomain (needs a us-east-1 certificate; owner decision).
  - Locales: `/docs/it/` and `/docs/en/`. `/docs/` redirects by `Accept-Language`, defaulting to `it` for end-user guides.
  - Every page is also emitted as `.md`, plus `/docs/llms.txt` and `/docs/llms-full.txt`.
  - The self-host image bundles the same docs.
- **API reference:** generated from the committed `openapi.v1.yaml` (Scalar, static).
  - **Error pages** are generated from the problem catalogue (`/docs/errors/<code>`, the target of problem `type` URLs).
  - **SdI rejection pages** are generated from the L1 rule catalogue: code, plain-language cause, fix, related fields, and the sandbox magic value that reproduces it.
  - The **code-list pages** (TD, Natura, RF, MP, TC) are generated from `packages/domain`.
  - The **hosted quotas page** gives the provider budgets, the tenant ceiling and the queue behaviour.
- **Parity CI:** every page needs a counterpart in the other locale, plus `last_reviewed` and `sources` frontmatter for fiscal pages. Snippets are executed against the sandbox in CI ("docs as tested code"). The hand-maintained HTML copies in `apps/web/public` are removed and redirected [R:repo-map P2.26].
- **Guides, IT and EN:**
  1. **Developer:** quickstart (sandbox key without a fiscal identity, 5 minutes); **platform quickstart** (accounts, companies, account keys, activation links, and the honest statement of the per-company human step for hosted Aruba); receiving invoices; webhooks; sandbox (magic codes, magic identifiers, `test_scenario`, clock); idempotency and retries; errors; offline validation in CI; SDK; CLI (`ofa`); MCP; hosted quotas; migrating from another provider (file-based import, switching the recipient code).
  2. **Forfettario guide:**
     - the two-screen setup, and what the cockpit cards add;
     - what OpenFatture fills in for you (RF19, N2.2, diciture, c.67, bollo, rivalsa) and why;
     - collections vs invoices; the €85k and €100k thresholds (and what happens at €100k: we stop and send you to the commercialista);
     - set-aside and the year-2 shock; the bollo calendar and payment;
     - foreign purchases (the form, TD17, VIES, the €5,000 exemption);
     - selling to EU clients (VIES, Intrastat, the annotations);
     - health professionals; pro-forma; the accountant pack.

     Every number links to the rule pack with its source and confidence.
  3. **Company guide:** VAT, series, credit notes, reopen and void, withholding for professionals' parcels and studi associati, roles and approval, REA, AdE prerequisites (Fisconline, Gestore incaricato).
  4. **Hosted: going live** (persona-split, exact Italian labels, from [R:ade-setup §12.2]):
     - **Manual path (default):**
       - SPID/CIE login and the "Me stesso" / "Incaricato" profile choice;
       - "Trasmissione → Invia il file";
       - "Monitoraggio delle ricevute dei file trasmessi" and how to import the receipt;
       - where received invoices appear and how to import them;
       - free conservation (Accordo di servizio);
       - QR code;
       - bollo payment;
       - Delega Unica (max 2 intermediaries, digital-only, legacy deleghe end 28 Feb 2027).
     - **Aruba path:**
       - verification (what we ask and why; what we never store);
       - Route A vs Route B;
       - registration of `KRRH6B9` **only after the binding is active**;
       - "Censimento dei canali abituali" (value for Aruba [U]);
       - offboarding and restoring the previous address.

     Unverified labels are marked "verifica dopo l'accesso" until screenshotted.
  5. **Self-hosting guide (Docker):** install, OIDC setup (worked examples with two providers), backups and restore, upgrades. Then the routes:
     - **B3, PEC (recommended for forfettari):**
       - get a PEC from an AgID-listed provider;
       - SMTP/IMAP configuration;
       - the first send to `sdi01@pec.fatturapa.it` and storing the address SdI returns;
       - the 30 MB limit;
       - register the PEC as indirizzo telematico in F&C (with the warning that it then receives everything);
       - mailbox hygiene (move files out, monitor the quota) [V: R:ade-setup §8];
     - **B4, manual upload;**
     - **B1 (own Aruba Premium) and B2 (own SdI channel)**, documented as v1.1 previews, with the Sistema di Accreditamento flow (Sezione Anagrafica → Info Linea SDI → CSR CN `SDI-<CF>` → test interoperabilità → presa visione Accordo → passaggio in produzione → codici destinatario; one WS and one SFTP channel per P.IVA) [R:ade-setup §10].

     The **AdE steps common to all routes** have exact labels: opening a P.IVA (AA9/12, quadro B code "2" [U]; the online service per provv. 322727/2026 is not yet active), SPID/CIE, the F&C profile choice, indirizzo telematico, QR code, conservation, Delega Unica, bollo payment and receipt monitoring.
  6. **Operator runbooks:** deploy profile and the deploy boundary, pin rotation, VAT verification checklist, Aruba binding operations, the reconciling queue, DLQ and StreamFailures redrive, the restore drill, GDPR requests and the governance bypass, Premium-expiry procedure, the status page.
  7. **Legal:** privacy notice, terms, DPA, cookie notice (IT/EN, versioned).
- **In-app onboarding tour (optional, dismissible):**
  - the activation checklist plus contextual "Perché?" drawers;
  - a 5-step tour on first login (fork result → first invoice → preview checks → choose how to send → cockpit cards);
  - state stored server-side in user prefs; respects `prefers-reduced-motion`; keyboard accessible;
  - no third-party tour library: a small in-house component on shadcn primitives.

---

## 7. The pilot forfettario test journey

The journey is run by a pilot forfettario. No real personal data goes into the repo, fixtures, logs or artifacts. The pilot user types their real data only into the production UI.

**Phase 0: prerequisites (human).**
- Take D-01 (account placement) before the Identity v2 deploy, or accept the documented migration method.
- Choose the alarm email and the support mailbox provider.
- Ask the reseller manager for Aruba DEMO credentials, the tier, the 0034 semantics, and whether a natural-person forfettario can be a cedente aggiuntivo under the operator's Premium (Q-1, Q-4).
- Have a commercialista look at the U-register defaults (§3.9), especially U-01, U-02, U-05, U-19, U-20, U-23 and U-24.
- Generate the pilot user's invite code.

**Phase 1: sign-up and the skeleton (after milestone M1: PR-30 and PR-40 deployed).**
1. Sign up at `openfatture.com` with the invite code and their own email. Verify the code. Enable TOTP.
2. Fork → "Partita IVA forfettaria". Screen 1: P.IVA, CF, name, address, "professionista". Screen 2: Gestione Separata, rivalsa on or off, bollo policy, next number. Total about 13 inputs.
3. Draft a €1,500 invoice to a synthetic `it_business` with recipient code `RC00000`. Check the preview:
   - RF19, N2.2, the two diciture (forfettario + c.67);
   - the derived bollo recharge line;
   - TC22 4% if enabled; total €1,562.00 (U-19 exclude), or €1,502.00 without rivalsa;
   - the test watermark; XML valid.
4. `send{finalize:true}`. Watch `submitting` → `delivered` within seconds.

**Phase 2: sandbox depth (after PR-38, PR-40, PR-47, PR-54; the developer steps after PR-29 and PR-46).**
5. Create a synthetic `it_individual`. Send; the courtesy copy appears in **"Posta di test"**, not in any real mailbox.
6. Send with `NS00423`, then with `test_scenario {NS, ["00404"]}`. See the plain-language explanations. Fix and resend under the same number; see "Tentativo 2".
7. Use `MC00000` → `not_delivered`, with "la fattura è emessa".
8. Reopen a finalized, unsent invoice, edit it, and finalize again with the same number. Void the highest-numbered one; see the number released.
9. Complete the cockpit cards (ATECO, 5% attestation, GS rate, eligibility). Record collections. Check the threshold meter, set-aside, calendar and bollo quarter card. Advance the sandbox clock to watch the quarter close.
10. **Registra acquisto dall'estero** (a synthetic Irish SaaS invoice): get a TD17 draft with the right `Data` default and "codice tributo da confermare".
11. Developer hat: create an `of_test_` key. Run the TS quickstart and `ofa listen`. Validate an exported XML offline with `ofa validate` and with the repo's Python preflight.

**Phase 3: first live invoices through the manual path (after PR-43, PR-50, PR-55, and legal pages accepted in their pilot version).**
12. Live activation with the `manual` adapter: type the P.IVA, accept the manual mandate, email OTP. No operator involvement.
13. First real invoice to a friendly, **unrelated** customer. Download the prepared XML, upload it in F&C ("Trasmissione → Invia il file") with their own SPID, then import the receipt from "Monitoraggio delle ricevute". See the `Hash` match, `delivered`, and the fiscal original promoted to the archive.
14. Activate AdE free conservation. Record the collection. Check the bollo quarter attribution by RC date.
15. Import a supplier invoice downloaded from F&C ("Fatture ricevute") into the inbox.

**Phase 4: Aruba DEMO (operator, after PR-27 and PR-44; DEMO credentials loaded by a human into the CI secret or the optional dev stage).**
16. The scheduled CI DEMO contract suite runs: upload with dryRun **in DEMO only**, real DEMO upload, the simulator `notificationOut` for NS/MC/RC, `invoiceIn`. With a dev stage, callbacks land in the dev `ProviderInbox`.
17. A pilot binding in Aruba **DEMO** for a synthetic test cedente; never the pilot user's real P.IVA in DEMO unless Aruba requires it.

**Phase 5: Aruba live (after the legal and commercial answers, and PR-51 and PR-58).**
18. The pilot user requests ownership verification. The operator checks the submitted evidence and records a decision. Route B uses the accepted delegation as evidence.
19. The operator adds the pilot user as a cedente using the **verified** contact (Route A), or the delega is accepted (Route B). The binding becomes `active` (multicedenti ACTIVE, or a successful read).
20. **Then** the pilot user registers `KRRH6B9` in F&C, noting their previous setting. Switch the live adapter to `aruba`.
21. Send a live invoice: `submitting` (queued, then in flight) → `submitted` → `delivered` (minutes to 48 h; Aruba's SLA is up to 24 h per stage). The fiscal original is the Aruba-signed `.xml.p7m`.
22. Wait for the first supplier invoice. It arrives through the callback, and the checklist item moves from "confermato da te" to "verificato".
23. In January 2027: apply the commercialista's U-01 choice and the rule-pack update after the Bilancio 2027 GU, and export the accountant pack.

**Exit criteria for "pilot done":**
- 3 real invoices `delivered`, at least one by the manual path and, if Aruba is available, one by Aruba;
- 1 received invoice ingested;
- 0 NS caused by the regime;
- dashboard numbers match the commercialista's figures within €1;
- no fiscal state changed without an audit record;
- the restore drill completed once;
- no email reached a non-member from test mode, checked in the SES logs.

---

## 8. Incremental PR roadmap

### 8.0 Process rules (apply to every PR)

- **Baseline** (ROAD-04): every PR starts with `git fetch origin` and a branch from `origin/main`. `npm run baseline` (PR-02) fails if `HEAD` does not descend from `origin/main` or if the working tree carries unrelated changes. The local checkout was found one commit behind (`bedb826` vs `39c5ae6`).
- **Branches and PRs:** branch `feat/pr-NN-<slug>`, one worktree per PR. The PR description uses a template with these sections:
  - Goal, Scope, Out of scope;
  - Findings addressed (review IDs);
  - Fiscal sources;
  - Test evidence;
  - **Deploy impact** (CloudFormation diff summary, stateful-resource checklist, owner approval yes/no);
  - Docs EN/IT.
- **Size:** a PR should be reviewable in one sitting, as a target ≤ 800 changed lines excluding generated files, fixtures and lockfiles. A PR that grows past that is split before review.
- **Before merge:**
  - CI green: `npm run check`, docker build, `sdi:check`, `test:integration`, `infra:synth` (including the cross-stack cycle test), e2e, plus the gates as they arrive (OpenAPI diff, Spectral, oasdiff, docs parity, XSD golden fixtures, CSP check).
  - An adversarial review (usability, API design, security) is completed and addressed.
  - While the repo is private on the current GitHub plan, **these gates are procedural and mandatory** (D-11). Branch protection is enabled the day the repo goes public.
- **Lockfile conflicts** are resolved by rebasing and rerunning `npm install`, never by hand-merging `package-lock.json`. CI uses `npm ci --ignore-scripts` (SEC-12).
- **Deploys and the deploy boundary** (ROAD-04):
  - Only via `npm run deploy:prod`, from a frozen `cdk synth`, after a saved `cdk diff` attached to the PR. No `--hotswap` or `--express`. Use the [reviewed production release steps](deployment.md#production-release-steps). Never run `cdk deploy '*'` against production.
  - The preflight (PR-02) classifies the diff and fails on any of these:
    - replacement or deletion of a protected logical ID: `Ledger`, `DataKey`, `Artifacts`, `Outbox`, `OutboxDeadLetters`, `Users`, `UsersV2`, `Workspace`, `FiscalArchive`, `Backups`, `ProviderInbox`, the SES identity, and in the SdiTest stack the retained `InboxKey`, `Inbox` and `IngressLogs` (added in the PR-01 review);
    - removal of an export in use;
    - a domain-context change;
    - a cross-stack cycle.
  - **Agents may deploy** a diff that touches only the App stack and web assets, after the preflight passes and the reviewer approves the saved diff. The script then answers CloudFormation's broadening prompt itself, and only for those App-only diffs, never for one in the fiscal-credential set below; for every other diff a human answers it after owner approval.
  - **Owner approval of the saved diff is required** for any change to the Data, Identity or SdiTest stacks, any Route 53 record, any Cognito setting, the sign-up gate, and any first enablement of a live transport (`arubaEnabled`).
  - **Also owner-approved** (PR-01 review, tightening the rule above):
    - any App diff that CDK flags as security-broadening and that touches a fiscal-credential resource: the `openfatture/<stage>/aruba/<env>/*` secrets, `openfatture/<stage>/session-cookie-key`, their resource policies, and grants on `DataKey` or `FiscalArchive` (the preflight enforces the grants from PR-11 on, so the first App writer of `FiscalArchive` needs the owner);
    - every change to `arubaEnabled` or to a live-transport endpoint or configuration, including re-enabling after a disable, not only the first enablement.
  - **Never changed:** construct IDs of stateful resources, DynamoDB key schemas and immutable Cognito attributes of an existing pool. A different design means a new resource (as with `UsersV2`), and the preflight refuses any replacement. The SdI TEST trust pins change only through the reviewed, owner-approved rotation deploy (OPS-C, PR-06).
  - **A GSI PR deploys alone.** The Data stack is planned and deployed alone (`--stacks Data`, nothing else of the table or its stack: `gsi-alone`), and the PR merges only when the owner can deploy it at once. `AWS_PROFILE=dlt npx tsx scripts/wait-gsi-active.ts <index>` waits for `ACTIVE` and runs a smoke query. The next Data-stack deploy, and any deploy that grants a role an index, waits until every index is `ACTIVE` (`indexes-active`); the PR's App part (its index grants) deploys after it (amended in PR-18).
  - **A TTL change deploys alone** (preflight `ttl-alone`; amended in PR-14): no other resource change of its stack (outputs and a new stream with only its view type on the same table aside), nor a change to the template's Conditions, Mappings, Parameters or Transform, nor any Transform or `Fn::Transform` in it (a macro reruns on every update), and TTL and stream view settings must be literal values, because DynamoDB takes one TTL change per table per hour and a rollback could not undo it. Deploys run only from `origin/main`, so every pending Data change (today PR-11's buckets) is deployed before a PR that changes a TTL merges, and no other Data change (a dependency bump that changes the Data synth included) merges until that TTL change is deployed.
  - Data-stack deploys are serial in this order: PR-05 → PR-11 → PR-14 → PR-18 → PR-26 → PR-51.
- **Feature flags:** any user-facing flow that spans several PRs ships behind a flag in `config.json` (for example `onboarding.pathS`, `liveAdapters.aruba`), so `main` is always deployable and never shows a half-built path.
- **Milestone order:** M1 PRs have merge and deploy priority. A non-M1 PR in an early wave is a library or an independent surface, and it never blocks an M1 deploy.
- **Fiscal content:** every fiscal rule has a citation in code (`source_url`) and a test. [U] items must appear in §3.9 and in the UI.
- **Accessibility** (UX-11): web PRs run axe in both locales. PR-30, PR-32, PR-40 and PR-55 also require a recorded **manual screen-reader pass** (VoiceOver and NVDA) on the flows they touch.
- **Docs:** user-facing changes ship IT and EN docs in the same PR once the docs site exists (PR-12); otherwise a tracked issue is opened.

### 8.1 Milestones and waves

| Milestone | PRs | Exit criterion |
| --- | --- | --- |
| **M0 Safety** | PR-01, 02, 04, 05, 06, 07 | Deploy tooling in use; alarms reach a human; SES identity verified; pin overlap ready |
| **M1 Walking skeleton** | PR-03, 08, 09, 10, 11, 13, 14, 15, 16, 18, 19, 20, 21, 22, 25, 26, 28, 30, 31, 35, 40 | In production, an invited forfettario signs up, completes Path F, creates a draft, previews it, finalizes it, sends it in sandbox and sees `delivered`, through both the API (session) and the web app |
| **M2 Developer surface** | PR-12, 29, 36, 41, 46, 53 | Developer quickstart green in CI; keys, idempotency, webhooks, SDK, CLI, MCP |
| **M3 Complete issuing** | PR-17, 32, 33, 37, 38, 39, 47, 48 | O/S paths, series and notes, team and approvals, PDF and email policy, cockpit |
| **M4 Receiving** | PR-23, 42, 49, 54 | Import, inbox, foreign purchases, self-invoices |
| **M5 Live** | PR-24, 27, 34, 43, 44, 45, 50, 51, 55, 58 | Legal pages; verification; manual live path; activation; Aruba DEMO-to-prod path; ops basics |
| **M6 Docs, self-host, cleanup** | PR-52, 56, 57, 59, 60, 61 | EN/IT docs complete; Docker self-host with PEC; legacy removed |

M1 has 21 PRs, not the "about ten" the review suggested (ROAD-02). The difference is deliberate: every stateful change deploys alone (Data key policy, buckets, TTL and stream, GSI1, GSI2), the Identity stack deploys in two steps for SES (ARCH-01), and the libraries are split for review. Five of the 21 are libraries with no deploy, and six are single stateful or identity deploys that the owner approves.

| Wave | PRs (parallel within a wave) |
| --- | --- |
| W1 | PR-01 plan/ADRs · PR-02 deploy tooling · PR-03 domain core |
| W2 | PR-04 App hardening · PR-05 DataKey pattern · PR-06 SdI pins · PR-07 Identity stack: mail · PR-08 parties and profiles |
| W3 | PR-09 derivation · PR-10 `/v1` REST API + WAF · PR-11 buckets · PR-12 docs site |
| W4 | PR-13 FatturaPA render/validate · PR-14 KV storage + Streams · PR-15 Identity v2 pool · PR-16 web foundation · PR-17 RF01 professionals derivation |
| W5 | PR-18 GSI1 · PR-19 session token handler · PR-20 fatturapa worker · PR-21 events core · PR-22 provider SPI + sandbox · PR-23 parser · PR-24 legal pages + consent |
| W6 | PR-25 accounts and companies · PR-26 GSI2 · PR-27 Aruba adapter library |
| W7 | PR-28 customers · PR-29 API keys + roles · PR-30 web onboarding F + D |
| W8 | PR-31 invoices core · PR-32 web onboarding O + S · PR-33 members, invitations, approvals · PR-34 VAT verification + operator |
| W9 | PR-35 jobs, worker, send · PR-36 idempotency + rate limits · PR-37 series and notes · PR-38 PDF + email policy + pro-forma · PR-39 collections + forfettario engine |
| W10 | PR-40 web editor, send, status · PR-41 webhooks · PR-42 received invoices · PR-43 manual adapter · PR-44 Aruba wiring · PR-45 ops basics |
| W11 | PR-46 SDK + CLI · PR-47 web cockpit · PR-48 web editor v2 · PR-49 self-invoices · PR-50 live activation API · PR-51 Aruba callbacks · PR-52 self-host Docker |
| W12 | PR-53 MCP · PR-54 web inbox · PR-55 web activation and AdE · PR-56 PEC adapter · PR-57 legacy removal + demo |
| W13 | PR-58 Aruba bindings workflow · PR-59 user docs · PR-60 developer docs · PR-61 self-host docs |

**Critical paths:**
- **Sandbox pilot (M1):** PR-03 → 08 → 09 → 13 → 20 → 31 → 35 → 40, plus PR-02 → 04 → 10 → 14 → 18 → 26 → 35, and PR-07 → 15 → 19 → 25 → 28 → 31.
- **Manual live pilot:** adds PR-23 → 43 → 50 → 55 and PR-24.
- **Aruba live:** adds PR-27 → 44 → 51 → 58, PR-34, and the human answers.

**Mapping from v1:**

| v1 PR | v2 PR(s) |
| --- | --- |
| v1 PR-02 | PR-02 + PR-04 + PR-05 |
| v1 PR-04 | PR-03 + PR-08 |
| v1 PR-05 | PR-10 |
| v1 PR-06 | PR-09 + PR-17 |
| v1 PR-07 | PR-11 + PR-14 |
| v1 PR-08 | PR-07 + PR-15 + PR-19 |
| v1 PR-11 | PR-18 + PR-26 |
| v1 PR-12 | PR-29 + PR-36 |
| v1 PR-15 | PR-25 + PR-28 + PR-33 + PR-37 |
| v1 PR-16 | PR-21 + PR-41 |
| v1 PR-17 | PR-20 + PR-31 + PR-37 |
| v1 PR-18 | PR-30 + PR-32 |
| v1 PR-19 | PR-22 + PR-35 + PR-43 + PR-50 |
| v1 PR-22 | PR-42 + PR-49 |
| v1 PR-26 | PR-47 + PR-54 + PR-57 |
| v1 PR-29 | PR-59 + PR-60 + PR-61 |
| v1 PR-30 | PR-52 + PR-56 |

### 8.2 PR specifications

---

#### PR-01: Plan v2, ADRs, decision proposals and deployment-record fixes

- **M0** · **Wave** 1 · **Depends on** none · **Deploys** no
- **Goal:** put this plan in the repo (sanitised), record every decision, and fix stale facts.
- **Scope:**
  - `docs/roadmap.md`: this plan without sensitive data. No account IDs, no owner personal situation, no Aruba commercial terms beyond public list prices, no secret names beyond generic patterns. `docs/roadmap.it.md` carries an IT summary.
  - `docs/adr/0001…0026-*.md`: decisions D-01…D-26 (§9.1). The **proposals** for licence, publication, npm scope, CLI name and pricing are marked "proposed: owner decision".
  - `docs/deployment.md`:
    - registrant email verification is **done**; the domain is `ACTIVE`;
    - the test counts are updated; CI was restored by PR #1;
    - the SdI TEST pin expiry warning;
    - the deploy boundary (§8.0).
  - `docs/references/fatturapa/README.md`: flag the pending 1.2.4 switch (the full vendoring happens in PR-13).
- **Acceptance:** documents render on GitHub; a grep shows no 12-digit account IDs or ARNs in `docs/roadmap*.md`; ADR index links resolve; every review finding ID appears in the ADRs or the roadmap.
- **Tests:** a markdown-link check script (non-blocking CI job).
- **Docs:** this is documentation.
- **Deploy impact:** none.
- **Addresses:** ROAD-03 (decisions recorded), ROAD-04 (rule written down).

---

#### PR-02: Deploy tooling, preflight guard, baseline check, cycle test and CI supply-chain hardening

- **M0** · **Wave** 1 · **Depends on** none · **Deploys** no (tooling only)
- **Goal:** make every later deploy safe and reviewable before any infrastructure change lands.
- **Scope:**
  - `infra/deploy/prod.context.json`: non-secret context (stage, publicDemo, multiTenant, the domain trio, sdi* keys, alarmEmail placeholder name, feature flags).
  - `scripts/deploy-prod.ts` (`npm run deploy:prod`):
    - synth to `cdk.out.prod`, then `cdk diff` saved to `cdk.out.prod/diff.txt`;
    - the **preflight guard**: parse the templates and diff; fail on replacement or deletion of protected logical IDs, on export removals, on Cognito immutable changes, on domain-context changes and on Data or Identity or DNS changes **without `--owner-approved <diff-sha>`**; the same approval covers the other owner-gated items of §8.0 (SdiTest changes, security-broadening App changes on fiscal-credential resources, and any `arubaEnabled` or live-transport configuration change);
    - gates: `VerifiedForSendingStatus=true` on SES for Identity-pool deploys, and `IndexStatus=ACTIVE` before the next Data deploy;
    - deploy with the approval behaviour of §8.0.
  - `scripts/baseline.ts` (`npm run baseline`): fetch, compare with `origin/main`, and check the working tree.
  - `infra/test/cycles.test.ts`: synthesizes all stacks and fails on any cross-stack dependency cycle (ARCH-01).
  - `infra/test/protected.test.ts`: the protected-ID list of §8.0 in one place, including the SdiTest `InboxKey`, `Inbox` and `IngressLogs`.
  - CI:
    - SHA-pin the actions;
    - `npm ci --ignore-scripts`, with an allowlist for the packages that need build scripts (none expected; WASM ships prebuilt);
    - `npm audit --omit=dev` as a non-blocking report.
- **Acceptance:**
  - the guard unit test fails on synthetic templates that replace `Ledger`, remove an export in use, change a pool immutable, or add a Route 53 record without approval;
  - the cycle test fails on a synthetic Data→App reference;
  - `npm run baseline` fails on a branch behind `origin/main`.
- **Tests:** node:test for the guard (fixtures), the cycle test, the context loader.
- **Docs:** `infra/README.md` deploy-profile section (EN; IT in PR-59).
- **Deploy impact:** none.
- **Addresses:** ROAD-04, ARCH-01 (cycle test), SEC-12 (CI part).

---

#### PR-03: Domain core: code lists, decimal-string money, identifiers, Europe/Rome dates

- **M1** · **Wave** 1 · **Depends on** none · **Deploys** no (library; keeps the existing exports for the current API)
- **Goal:** a correct, typed fiscal vocabulary for everything that follows.
- **Scope:** `packages/domain/src/`
  - `codes/*.ts`: TD, Natura (no generic N2/N3/N6), RF (RF21 date-gated), TC, RT, CausalePagamento, MP, TP, Esigibilità, SocioUnico, StatoLiquidazione, AltriDatiGestionali, with bilingual labels. Generated by `scripts/gen-codes.ts` from the XSD, with a check test.
  - `money.ts`: **strings only**, with the four regexes of §2.2; canonicalisation; BigInt (1e8 / 1e2); half-up for positive values and half away from zero for negative values; formatting (`1.500,00` ↔ `1500.00` for the UI parser).
  - `identifiers.ts`: P.IVA checksum, CF checksum and omocodia (16-character and 11-digit entity CF), IBAN mod-97, CAP and province; a **synthetic-identifier generator** for fixtures and developer sandboxes.
  - `civil-date.ts`: Europe/Rome "today" (fixes the UTC bug [R:repo-map P1.15]).
- **Acceptance:**
  - 100% of XSD enumeration values are present, with no extras;
  - JSON numbers are rejected by the money parser;
  - `"1500"`, `"1500.0"` and `"1500.00"` canonicalise identically for unit prices;
  - a negative `-0.005` rounds to `-0.01`;
  - known-valid synthetic P.IVA and CF pass, and single-digit mutations fail;
  - Europe/Rome "today" is correct at 23:30 UTC across DST boundaries.
- **Tests:** vitest unit tests plus fast-check (money round-trip, canonicalisation idempotence).
- **Docs:** none user-facing.
- **Deploy impact:** none.
- **Addresses:** API-05.

---

#### PR-04: App stack hardening: alarms topic, actions, termination protection, cached assets, headers, budget, reserved concurrency, expiry monitor

- **M0** · **Wave** 2 · **Depends on** PR-02 · **Deploys** yes (App, in place; agent-deployable)
- **Goal:** observable, protected production before any feature lands.
- **Scope:** `infra/src/application-stack.ts`
  - `terminationProtection: true` for prod App;
  - SNS topic with the **fixed name** `openfatture-<stage>-alarms` and an email subscription from the context `alarmEmail` (never committed); actions wired to the three existing alarms;
  - a cached `/assets/*` and `/fonts/*` behaviour (CachingOptimized; immutable `cache-control` on hashed assets);
  - `Permissions-Policy` and COOP headers;
  - log retention for custom-resource log groups;
  - an AWS Budget (monthly, tag-filtered) with an SNS alert;
  - **reserved concurrency** on the API function (60), plus an infra test asserting Σ reserved ≤ 150 across all OpenFatture functions (SEC-05);
  - `ops-expiry` Lambda (EventBridge daily): ACM `DescribeCertificate` in eu-south-1 and us-east-1, plus the SdI pin `notAfter` metadata from context; publishes at 30 and 7 days.
- **Acceptance:**
  - `cdk diff` shows only additive changes plus in-place header and function changes;
  - the SNS email is confirmed by a human;
  - `curl -I` on `/assets/*.js` shows a cache hit on the second request;
  - the expiry Lambda reports the pin's 2026-12-05 expiry in a dry run.
- **Tests:** infra node:test for termination protection, alarm actions, the cache behaviour, reserved concurrency and the expiry Lambda schedule.
- **Docs:** `infra/README.md` alarms section.
- **Deploy impact:** App stack in place. Data untouched. **Risk:** low.
- **Addresses:** SEC-05 (concurrency part), ROAD-05 (alarms part).

---

#### PR-05: DataKey log-group condition narrowed by name pattern

- **M0** · **Wave** 2 · **Depends on** PR-02 · **Deploys** yes (**Data in place: key policy; owner approval**)
- **Goal:** limit CloudWatch Logs use of the DataKey to OpenFatture log groups without a cross-stack reference or a log-group rename.
- **Scope:**
  - Replace the `log-group:*` condition with `ArnLike` on `log-group:Openfatture-<stage>-*` and `log-group:/aws/lambda/Openfatture-<stage>-*` (ARCH-08).
  - An infra test enumerates every `AWS::Logs::LogGroup` and every Lambda's implicit group in every stack and asserts that they match.
- **Acceptance:**
  - the diff shows only the key-policy statement change;
  - after the deploy, `ApiLogs` and `AccessLogs` still receive events (checked by a test invocation and `FilterLogEvents`).
- **Tests:** infra test for the pattern and for all log groups.
- **Docs:** ADR note.
- **Deploy impact:** Data stack, key policy only. Owner approves the saved diff. Rollback is the previous policy.
- **Addresses:** ARCH-08.

---

#### PR-06: SdI TEST overlapping peer pins and desired-count control

- **M0** · **Wave** 2 · **Depends on** PR-02 · **Deploys** yes (SdiTest; **owner approval**; only when the replacement fingerprint is available, or to keep the current pin with the new parser)
- **Goal:** make the 2026-12-05 rotation a configuration change.
- **Scope:**
  - `apps/sdi-gateway/src/gateway.ts`/`http.ts`: `SDI_TEST_PEER_SHA256` accepts a comma-separated list of ≤ 4 fingerprints, each with an optional `@notAfter`. Each is checked exactly; unknown fingerprints are rejected.
  - `infra/src/sdi-gateway-config.ts`: `sdiTestPeerSha256` accepts a list. `sdiReceiverDesiredCount` context, default 1.
  - The runbook names the official source of the replacement certificate: the Sistema di Accreditamento kit, **never** the expired fatturapa.gov.it `.cer_` files [V: R:ade-setup §10.6.1].
- **Acceptance:**
  - existing gateway tests pass;
  - two pins are both accepted; an expired entry is rejected after its `notAfter`; a malformed list fails at boot;
  - a synth with the same single pin creates no new task-definition revision.
- **Tests:** gateway unit tests; infra test for the context parsing and desired count.
- **Docs:** `infra/SDI-TEST-GATEWAY.md` rotation runbook (EN), plus an IT summary.
- **Deploy impact:** SdiTest. A new task-definition revision only when the pin list changes; it rolls under the circuit breaker. The ALB and trust store are unchanged unless the new leaf chains to a different CA; then upload a new CA object version and **never delete** the pinned version. **Human input:** the new fingerprint, verified offline with `npm run sdi:certificates`.
- **Addresses:** time-critical item R-01.

---

#### PR-07: Identity stack v0: SES domain identity, DKIM, MAIL FROM, dedicated configuration set, SPF and DMARC

- **M0** · **Wave** 2 · **Depends on** PR-02 · **Deploys** yes (**new Identity stack + Route 53 records; owner approval**)
- **Goal:** a verified sending identity at least one deploy before the user pool needs it (ARCH-01).
- **Scope:** `infra/src/identity-stack.ts` (new `Openfatture-<stage>-Identity`, depends on Data only)
  - SES email identity `openfatture.com` with Easy DKIM (3 CNAMEs), MAIL FROM `mail.openfatture.com` (MX + SPF include amazonses);
  - configuration set `openfatture-<stage>`: bounce and complaint SNS, reputation metrics, alarms at bounce > 2% and complaint > 0.05%;
  - apex TXT `v=spf1 -all` and `_dmarc` `v=DMARC1; p=reject` (`rua` from context, omitted until a mailbox exists);
  - CAA behind a flag that defaults off [U: R:aws-live-state R13].
- **Acceptance:**
  - the stack deploys;
  - within the deploy script's wait, or on a later check, `VerifiedForSendingStatus=true` and DKIM `SUCCESS`;
  - a test email from the identity to the owner's address passes SPF, DKIM and DMARC alignment (header inspection);
  - no Data or App change.
- **Tests:** infra tests (identity, DKIM records, config set, no reference into App).
- **Docs:** `infra/README.md` mail section.
- **Deploy impact:** a new stack and DNS records. Owner approval. No effect on existing resources.
- **Addresses:** ARCH-01 (SES ordering), ROAD-05 (dedicated config set).

---

#### PR-08: Domain parties and two-tier fiscal profiles, legal forms, sanitiser

- **M1** · **Wave** 2 · **Depends on** PR-03 · **Deploys** no
- **Goal:** model every issuer and counterparty the product accepts.
- **Scope:** `packages/domain/src/`
  - `parties.ts`: the union of §3.3, including **`it_entity`**, `is_withholding_agent` defaults by type, and the optional `tax_id` for `foreign_individual`.
  - `profile.ts`: `CompanyFiscalProfile` with **invoice-critical vs cockpit-critical** groups, `activity_kind`, `social_security.scheme`, U-19/U-20/U-22/U-23 settings, and **segment invariants**:
    - F ⇒ RF19 and an individual;
    - O ⇒ an individual;
    - S ⇒ legal form ≠ individual; REA and PEC required **only** for Registro Imprese forms; studio associato ⇒ withholding and cassa allowed, no REA; association/ente ⇒ no REA;
    - RF02 is recognised and rejected with `regime.rf02.not_supported` (UX-03).
  - `presets.ts`: developer-sandbox presets (forfettario professional, forfettario trader, SRL, RF01 professional with RT01) with synthetic identities.
  - `sanitize.ts`: the BasicLatin/Latin-1 projection with a change report.
  - The old `index.ts` exports stay as deprecated re-exports.
- **Acceptance:**
  - a studio associato without REA is valid; an SRL without REA is not;
  - presets validate;
  - the typographic apostrophe, `€`, en dash, NBSP and emoji are sanitised, each with a report entry;
  - identifiers are never truncated.
- **Tests:** vitest table tests; fast-check (sanitiser idempotence).
- **Docs:** none user-facing.
- **Deploy impact:** none.
- **Addresses:** UX-01 (model), UX-02 (presets), UX-03, FISC-03 (types), FISC-08 (type).

---

#### PR-09: Invoice model, totals, forfettario and RF01-VAT derivation, rule packs 2026/2027, uncertainty register

- **M1** · **Wave** 3 · **Depends on** PR-08 · **Deploys** no
- **Goal:** the regime-aware brain for the skeleton: pure, idempotent and exhaustively tested.
- **Scope:** `packages/domain/src/invoice/`
  - `model.ts` (input and derived types, `type`, `revenue_effect`, `derived` lines, limits);
  - `totals.ts` (§3.6, including negative lines);
  - `derive.ts` (§3.4): **the fixed evaluation order**, RF19 in full (diciture by date with the U-01 option, c.67 per U-23, rivalsa with U-19, bollo with U-02/U-03/U-04, reimbursements, foreign consumer U-22, health block, delivery codes), RF01 VAT basics (rates, Natura, esigibilità), per-invoice overrides, `expected_total` and `target_total` solving;
  - stripping of derived lines from input; `derivation_stale` computation;
  - `validate-l3.ts` (advisories, including `numbering.date_order` as a warning);
  - `explain.ts` (`defaults_applied`);
  - `packages/domain/rules/IT/2026.ts` and `2027.ts` (§3.10), with every parameter carrying `source_url` and `confidence`, plus the per-adapter latency allowances; DDL 2027 values **absent**;
  - `uncertainty.ts`: the §3.9 register (U-01…U-25) as data.
- **Acceptance (golden cases):**
  - forfettario €1,500 with TC22 4%, U-19 = exclude → derived recharge line €2; cassa 60.00; riepilogo N2.2 imponibile €1,562.00; bollo trigger base €1,560.00; total **€1,562.00**;
  - the same with U-19 = include → cassa 60.08; total **€1,562.08**;
  - the same with `absorb` → total €1,560.00 plus a U-03 warning;
  - a €70 invoice → no bollo; €76 + 4% (= €79.04) with U-04 → bollo;
  - an advance-deduction line −€500 on €2,000 → the derived totals are correct and positive;
  - a 2027-01-02 invoice → the 2026 wording (U-01 default) plus the banner flag;
  - SRL €1,200 + 4 × €85 at 22% → total €1,878.80;
  - a forfettario with VAT 22% → `regime.rf19.vat_forbidden`;
  - health profile + individual → `sdi_blocked`;
  - `expected_total: "1500.00"` on the first case → `total_mismatch` with the breakdown;
  - `target_total: "1562.00"` → unit price `1500.00`.
  - Every [U] default emits its register ID.
  - **Property:** `derive(derive(x)) = derive(x)`; a round-trip with derived lines in the input is idempotent.
- **Tests:** vitest golden tables; fast-check for totals invariants and idempotence; a snapshot of `defaults_applied`.
- **Docs:** code comments cite sources.
- **Deploy impact:** none.
- **Addresses:** API-02, API-05 (negatives), FISC-01 (warning), FISC-02, FISC-03 (c.67), FISC-06, FISC-08, FISC-10 (allowances), API-10a.

---

#### PR-10: `/v1` on a REST API at api.openfatture.com, regional WAF, OpenAPI pipeline, FIC proxy removal

- **M1** · **Wave** 3 · **Depends on** PR-04 · **Deploys** yes (App: new REST API, regional certificate, custom domain, WAF ACL; Route 53 alias → **owner approval** for the DNS record)
- **Goal:** the public contract skeleton, protected at the edge.
- **Scope:**
  - `apps/api/src/v1/`:
    - plugin structure, `fastify-type-provider-zod`, `@fastify/swagger`;
    - RFC 9457 error handler with a bilingual problem catalogue (`errors/catalog.ts`);
    - `req_` request IDs, `Accept-Language`, the `OpenFatture-Version` echo;
    - `GET /v1/meta/rules` (stub), `GET /v1/meta/codes/{list}`, `GET /v1/me`;
    - the auth plugin verifies the **current** pool's JWT; API keys come in PR-29, the new pool in PR-15;
    - a **key-shape pre-check hook**: any `of_` credential with a bad checksum → 401 with no database read.
  - `openapi/openapi.v1.yaml` committed; `npm run openapi:gen`; CI: diff check, Spectral house ruleset, `oasdiff breaking` against `origin/main` (bootstrap mode on the first run).
  - Infra:
    - `ApiV1` **REST API** (regional): `ANY /v1/{proxy+}` and `/health` with Lambda proxy integration and no API Gateway authorizer; stage throttle 100/200; access logs without `Authorization`;
    - regional ACM certificate `api.openfatture.com` (DNS-validated), a custom domain, a base-path mapping, and a Route 53 alias;
    - **WAF regional ACL `edge`** (App stack): AWS IP-reputation list, a per-IP rate rule of 2,000/5 min, and a stricter scope-down rule for `/v1/session*` (100/5 min); associated with the REST stage. The Cognito association comes in PR-15;
    - CORS handled in Fastify (exact origins, PATCH/DELETE, the `OpenFatture-*` and `Idempotency-Key` headers, exposed `Idempotent-Replayed` and `RateLimit*`);
    - `config.json` gains `apiV1BaseUrl`.
  - **Remove** `/api/integrations/fatture-in-cloud/companies` and the `FIC_*` env handling (legal, plus the token leak).
- **Acceptance:**
  - `GET https://api.openfatture.com/v1/me` returns 401 problem+json without a token, and 200 with a current-pool session;
  - unknown routes return problem+json 404;
  - a burst of 2,500 requests from one IP in a test window gets WAF 403s (manual check, documented);
  - a malformed `of_live_` key returns 401 with zero DynamoDB calls (unit test with a spy);
  - the OpenAPI validates and Spectral passes;
  - the legacy `/api/*` routes are unchanged except the FIC route returns 404.
- **Tests:** API tests for problem shapes in IT/EN, request IDs, CORS preflight for PATCH, the FIC route; infra tests for the REST API, domain, WAF rules and association.
- **Docs:** `apps/api/README.md` (EN).
- **Deploy impact:** App additive (REST API, certificate, domain, mapping, ACL, record). Watch the certificate DNS validation (minutes). The DNS record needs owner approval per §8.0.
- **Addresses:** SEC-05, API-08 (status codes in the catalogue), D-12.

---

#### PR-11: Storage buckets: Workspace, FiscalArchive (Object Lock), Backups

- **M1** · **Wave** 3 · **Depends on** PR-05 · **Deploys** yes (**Data additive; owner approval**)
- **Goal:** the right bucket for each retention class before any document is written (SEC-10, SEC-11).
- **Scope:** `infra/src/data-stack.ts`
  - `Workspace`: KMS (DataKey), versioning off, block public access, SSL only; lifecycle per prefix (`test/` 90 d, `renders/` and `prepared/` 400 d, `imports/` 30 d, `downloads/` 7 d, abort incomplete multipart uploads after 1 d); CORS for presigned POST from `https://openfatture.com` only.
  - `FiscalArchive`: **Object Lock enabled at creation, no default retention**, versioned (required by Object Lock), KMS, retained. A bucket policy denies `s3:BypassGovernanceRetention` to everyone except a named break-glass role, which is created with no principals attached.
  - `Backups`: KMS, versioned, expiry 90 d (current and non-current versions).
  - Exports for the three bucket names and ARNs.
  - The `Artifacts` bucket is untouched, and the preflight asserts it.
- **Acceptance:**
  - `cdk diff` shows three bucket additions and their policies, nothing else;
  - `GetObjectLockConfiguration` on FiscalArchive reports enabled with no default rule;
  - the lifecycle rules match the table in §4.9.
- **Tests:** infra tests (Object Lock, no default retention, lifecycles, the bypass deny, Artifacts unchanged).
- **Docs:** ADR on the storage classes.
- **Deploy impact:** Data additive. Owner approval.
- **Addresses:** SEC-10, SEC-11.

---

#### PR-12: Docs site scaffold at /docs with its own CloudFront behaviour and CSP hashes, parity CI

- **M2** · **Wave** 3 · **Depends on** PR-04 · **Deploys** yes (App: CloudFront behaviour, response-headers policy, function code, web bucket prefix; agent-deployable)
- **Goal:** a bilingual docs home that every later PR writes into, which renders under a strict CSP (ARCH-07).
- **Scope:**
  - `apps/docs` (Astro Starlight, `base: '/docs'`, locales `it` and `en`, Pagefind search).
  - `scripts/docs-csp.ts`: after the build, hash every inline `<script>`, write `docs-csp.json` (`script-src 'self' 'sha256-…'`), and fail if the header would exceed the CloudFront limit.
  - Infra:
    - a `/docs/*` behaviour on the existing distribution with its **own** `DocsHeaders` response-headers policy built from `docs-csp.json` (style `'unsafe-inline'` allowed for docs, scripts only by hash);
    - `SpaRouter` leaves `/docs/*` untouched (directory `index.html` rewrite);
    - a separate `BucketDeployment` with destination prefix `docs/` and its own prune scope.
  - Migrate `docs/self-hosting-and-sdi.md`, `guida-rapida-aziende.md` and `sdi-integration-testing.md` as-is, with "da aggiornare" banners; `apps/web/public/*.html` guides become redirects.
  - Generate code-list pages from PR-03 data; `llms.txt`.
  - CI: build, the parity check (each page has a translation or `translation_pending: true` with an issue link), link check, and a **Playwright CSP check** that loads search and a sample page with `securitypolicyviolation` listeners and fails on any violation.
- **Acceptance:**
  - `https://openfatture.com/docs/it/` and `/docs/en/` return 200; search works; the theme toggle works; zero CSP violations;
  - the old `guida.html` redirects (301);
  - SPA deep links still work;
  - the SPA deployment does not prune `docs/`;
  - Lighthouse accessibility ≥ 95.
- **Tests:** SpaRouter unit test for `/docs` paths; the CSP e2e; the prune test.
- **Docs:** this is documentation.
- **Deploy impact:** App (distribution behaviour, policy, function, deployments). **Risk:** the SPA prune deleting docs, covered by distinct prefixes and a test.
- **Addresses:** ARCH-07.

---

#### PR-13: `packages/fatturapa`: renderer, XSD 1.2.3/1.2.4 vendoring, WASM XSD validation, L1 validator, schema selection, test markers

- **M1** · **Wave** 4 · **Depends on** PR-09 · **Deploys** no
- **Goal:** correct XML out, and SdI-equivalent validation in Node and the browser.
- **Scope:**
  - `render.ts` (§3.7): the safe writer; the **test-mode Causale marker** option (SEC-02).
  - `validate-xsd.ts` (libxml2 WASM, **pinned version**, lazy-loaded; size target < 2 MB).
  - `validate-l1.ts`: rule IDs equal SdI codes, error pointers, bilingual messages, mirrored tolerances.
  - `schema-select.ts`: XSD and rule set by **expected reception date** (ARCH-10).
  - `transmission-profile.ts`: the `DatiTrasmissione` rewrite API used by adapters.
  - the XSD-typed Zod schemas of the allowlisted `fatturapa_overrides` blocks (SEC-03); until they exist, PR-09's `derive()` refuses any block with `derivation.feature_pending`.
  - `filename.ts`: the random 5-character allocator interface and the prefix-character option (FISC-11).
  - `references/`: XSD 1.2.3 and 1.2.4, VFSM10 1.0.3, MessaggiTypes v1.1, MessaggiFatturaTypes v1.0, `sources.json` (URLs, dates, sha256). The repo's `docs/references/fatturapa` README is updated.
  - The CI oracle: export the golden fixtures and run `scripts/sdi-preflight.py` against both XSDs.
- **Acceptance:**
  - all PR-09 golden cases render XSD-valid under **both** 1.2.3 and 1.2.4;
  - a document finalized on 2027-01-09 with a 2-day allowance selects 1.2.4;
  - the repo-map probe cases (`L’Officina`, `€`, en dash, a 64-character street, an 81-character name) are sanitised or rejected with a pointer, never emitted invalid;
  - the L1 validator flags hand-crafted bad files for each covered code (one fixture per code);
  - the WASM validator and Python lxml agree on every fixture.
- **Tests:** a per-code fixture matrix (≈ 45 codes); property test render → XSD-valid for random valid models (including negative lines); the oracle cross-check.
- **Docs:** the generated rule catalogue JSON (consumed by PR-12 and PR-60).
- **Deploy impact:** none.
- **Addresses:** ARCH-10, FISC-11, SEC-02 (marker).

---

#### PR-14: Key-value storage port, repositories, tenant scope, signed cursors; Ledger TTL and Stream (NEW_IMAGE)

- **M1** · **Wave** 4 · **Depends on** PR-10, PR-11 · **Deploys** yes (**Data in place: TTL and Stream, alone; owner approval**; App: code, IAM, the `cursor-hmac` secret and its resource policy; owner approval, preflight `fiscal-credential` (PR-19); amended in PR-14)
- **Goal:** the storage foundation, defined once at the key-value level so DynamoDB, memory and SQLite cannot drift (ARCH-06).
- **Scope:**
  - `packages/storage`: the `KeyValueStore` port (`get`, `put/update/delete` with conditions, `query(pk, skPrefix|range, index?)`, `transact(≤100)`, TTL); `DynamoKV` and `MemoryKV`; **one contract suite** (SQLite joins it in PR-52).
  - `apps/api/src/repo/`:
    - `TenantScope {account, company, mode}`;
    - key builders for §4.5 (including the reserved `gsi1*`/`gsi2*` attributes);
    - a **unit of work** that always appends `EVT#`, `AUD#` and the optional `IDEMP#` to the transaction;
    - guard-item helpers (`UNQ#`, `NUM#`, `FNAME#`, `VATCLAIM#`);
    - materialised index helpers (`XCI#`, `XCV#`);
    - the HMAC cursor (the `cursor-hmac` secret generated in-stack and never read manually);
    - TTL helpers;
    - entity schemas for account, company and profiles.
  - An ESLint rule bans `ScanCommand` and `pk` literals outside these folders.
  - Infra (Data): `timeToLiveAttribute: 'ttl'`, `stream: NEW_IMAGE`, **no index changes**, the new export of the stream ARN, `Openfatture-<stage>-Data:ExportsOutputFnGetAttLedgerB7379752StreamArn0BDFE758` (the name CDK's automatic cross-stack reference gives it, so PR-21's reference reuses it; amended in PR-14).
  - The legacy `/api` keeps the old store (different key prefixes, except the shared `USER#<sub>` membership partition, whose `/v1` items the legacy query skips; the table is empty; amended in PR-14).
- **Acceptance:**
  - the contract suite passes on Memory and on DynamoDB Local (CI service container);
  - a cross-tenant, cross-account and cross-mode probe property test returns not-found;
  - a cursor with a tampered filter → `invalid_cursor`;
  - a simulated condition failure rolls back all items of a unit of work;
  - the Data `cdk diff` shows only the TTL and Stream specification changes and the new export;
  - Afterwards `DescribeTimeToLive` shows TTL ENABLED, `DescribeTable` the Stream with `NEW_IMAGE`, and `DescribeContinuousBackups` PITR still enabled (amended in PR-14).
- **Tests:** contract tests; atomicity; the lint rule test.
- **Docs:** [ADR-0006](adr/0006-single-table-key-design.md) (access patterns and keys, §4.5).
- **Deploy impact:** **Data stack, in-place update of the retained table, deployed alone** (preflight `ttl-alone`): PR-11's Data diff is deployed from `main` before PR-14 merges (amended in PR-14). Owner approval. No other Data resource changes. App: the cursor secret and its resource policy (owner approval, `fiscal-credential`, PR-19's rule for any Secrets Manager resource; amended in PR-14). Identity: the pre-sign-up trigger builds the invite-code key with `keys.inviteCode` and PR-24's consent key with `keys.consent`, through `dynamoTriggerConsents` in `repo/consents.ts` (same keys, so its code asset changes; owner approval, like any Identity change; amended in PR-14). SdiTest: the image asset hash changes with the lockfile (content unchanged), as it already does on `main` (amended in PR-14).
- **Addresses:** ARCH-02 (design), ARCH-06, ARCH-04 (NEW_IMAGE).

---

#### PR-15: Identity v2: new pool, invite-only sign-up, managed login v2, triggers, WAF association

- **M1** · **Wave** 4 · **Depends on** PR-07, PR-10 · **Deploys** yes (**Identity + App; owner approval**; gated on SES `VerifiedForSendingStatus=true`)
- **Goal:** correct immutable settings, a closed gate, and no cross-stack cycle (ARCH-01, ROAD-01).
- **Scope:**
  - `infra/src/identity-stack.ts`:
    - `UsersV2` (§4.7) with password policy 12+ and no composition rules;
    - choice-based sign-in (password and email OTP);
    - SES `DEVELOPER` from the PR-07 identity;
    - triggers `pre-sign-up` (an **invite code** checked against `INVCODE#` in the Ledger with a conditional decrement; disposable-domain list; locale normalisation; a bypass only for activation-link sign-ups, which carry a signed link token and, while `signupGate=invite`, must come from an account flagged `platform_pilot`) and `custom-message` (IT/EN);
    - managed login v2 with branding; prefix domain `openfatture`;
    - `WebClientV2`: PKCE, rotation, **no `ALLOW_REFRESH_TOKEN_AUTH`**, 15-minute access, 30-day refresh, restricted write attributes;
    - the `operators` group;
    - the triggers' reserved concurrency (5 total).
  - `infra/src/application-stack.ts`:
    - the `edge` ACL **association with UsersV2** (the association resource lives in App, referencing Identity: no cycle);
    - the API Lambda env gets the new pool and client;
    - the legacy HTTP API JWT authorizer keeps the legacy pool until PR-57 (amended in PR-19: it moves to UsersV2 with the SPA).
  - `infra/src/data-stack.ts`: `this.exportValue(legacyUserPool.userPoolId)` keeps the old export.
  - `scripts/invite-codes.ts`: an operator tool that creates hashed codes (prints a code once).
  - `apps/api/src/v1/auth`: verify v2-pool JWTs.
- **Acceptance:**
  - the synth shows the new pool in Identity, the legacy pool retained and still exported, and the cycle test green;
  - signing up without a code fails with a localised message; with a code it works; the code's uses decrement;
  - signing up as `Test.User@…`, then signing in as `test.user@…`, works;
  - the verification email is in IT when `locale=it` and is sent from `no-reply@openfatture.com` with DKIM pass;
  - a disposable domain is rejected;
  - `cdk diff`: no change to `Ledger`, `DataKey` or `Artifacts`; the legacy pool unchanged.
- **Tests:** infra tests (pool props, client flags without `ALLOW_REFRESH_TOKEN_AUTH`, export kept, WAF association, triggers); trigger unit tests.
- **Docs:** `infra/README.md` identity section; the operator runbook for invite codes.
- **Deploy impact:** Identity (additive pool), then App (association, env). **`config.json`'s client ID changes** when PR-19 switches the SPA. Owner approval. 0 users, so rollback is trivial.
- **Addresses:** ARCH-01, ROAD-01, SEC-08 (password policy, operator group), SEC-05 (pool association).
- **Amended in PR-15:**
  - managed login cannot carry an invite code, so the code travels in the `ClientMetadata` (or `ValidationData`) of Cognito `SignUp`, under `invite_code`, and a managed-login sign-up is refused while the gate is closed (PR-30's `/signup` calls `SignUp`);
  - a pre-sign-up trigger cannot rewrite attributes: both triggers normalise the `locale` they read to `it` or `en`, and the stored attribute stays as the client sent it (PR-19 and the SPA normalise it the same way);
  - an invite code is consumed once per sign-up: the item records the Cognito user names that took a use, so a retried trigger call does not take a second one;
  - the activation-link rule is enforced in the trigger through a link resolver that PR-50 supplies; until then every link token is refused;
  - `signupGate` is parsed and recorded now (`invite`; `open` is refused until PR-24), and `identityPool=false` lets a fresh environment deploy Identity once without the pool while SES verifies;
  - §4.9's 100/5 min pool limit is its own ACL rule, `cognito-per-ip`, matched by Cognito's `x-amzn-cognito-client-id` header, a `*.amazoncognito.com` host or `X-Amz-Target`;
  - `WebClientV2` can also write `email`: Cognito requires every required attribute to be writable, and a new address takes effect only once verified;
  - the preflight treats the pool's WAF association, the ACL protecting it and a function's `COGNITO_*` environment as Cognito settings (owner only).

---

#### PR-16: Web foundation: i18n IT/EN, feature-folder split, a11y baseline, typed /v1 client

- **M1** · **Wave** 4 · **Depends on** PR-10 · **Deploys** yes (web assets only; agent-deployable)
- **Goal:** a maintainable, bilingual SPA ready for the new flows, with no behaviour change.
- **Scope:**
  - `apps/web/src/i18n/` (catalogues `it.json` and `en.json`; glossary from [R:ux-benchmark §7.12]); a locale switch; `Intl` money and date formatting (Europe/Rome).
  - Split `pages.tsx` into `features/{overview,documents,clients,payments,connections}`. De-duplicate the sidebar.
  - `api/v1-client.ts` generated with `openapi-typescript` + `openapi-fetch`.
  - A feature-flag reader for `config.json` flags.
  - Fix the CSV `revokeObjectURL` timing.
  - An axe-core Playwright pass for both locales.
- **Acceptance:** every existing screen renders in IT and EN with no hard-coded strings (an ESLint rule for JSX literals); e2e and axe are clean in both locales; bundle-size budget ≤ +15 KB gzip.
- **Tests:** web unit tests for i18n and formatting; Playwright locale-switch spec.
- **Docs:** none.
- **Deploy impact:** `WebDeployment` assets only.

---

#### PR-17: RF01 professionals and companies derivation: withholding, cassa, REA, EU B2B advisories

- **M3** · **Wave** 4 · **Depends on** PR-09 · **Deploys** no
- **Goal:** correct defaults for every non-forfettario issuer, and the EU advisories for forfettari.
- **Scope:** `packages/domain/src/invoice/derive-rf01.ts` and `advisories-eu.ts`
  - **withholding** only when `activity_kind=professional` and `customer.is_withholding_agent` (FISC-03); RT01/RT02; CausalePagamento U-13;
  - cassa for professionals (rate, VAT, `Ritenuta` on the cassa block when configured);
  - REA for Registro Imprese forms;
  - a studio associato behaves as a professional;
  - EU B2B services by a forfettario: VIES and Intrastat L3 advisories; the U-20 annotation (FISC-04). Derived for a professional (lavoro autonomo is services); a business-activity forfettario's invoice to an EU business stays `derivation.feature_pending` (`rf19_eu_b2b_business`), because goods carry another annotation (art. 41 c. 2-bis DL 331/1993) and no VIES or Intrastat (amended in PR-17);
  - N6.x outbound with a note; 00420 guard. The norm in the line's `legal_reference` is required, and the note is the "Inversione contabile" Causale (amended in PR-17);
  - the withholding base is the fees (revenue lines without N1 and the stamp-duty recharge) plus a cassa block with Ritenuta = SI (always the TC22 4% INPS recharge, which is part of the fee); with no fee there is no DatiRitenuta; an RF01 cassa has one block per VAT rate and Natura of the fees, and a forfettario's recharge one block per Natura of its services; `overrides.withholding` replaces the default per invoice (agents' commissions, or `[]`), checked against the issuer's legal form (RT01/RT02), the customer and the document total (amended in PR-17);
  - N6.x only toward an Italian business; an RF01 line with no VAT toward a business abroad is `derivation.feature_pending` (§8.3 BL-02); a studio associato never carries a REA (amended in PR-17).
- **Acceptance:**
  - golden cases: a professional RF01 €1,000 + 4% cassa + 22% VAT + RT01 20% to an `it_business` → the expected totals and `ImportoPagamento` = total − ritenuta;
  - the same to an `it_individual` → no ritenuta;
  - the same to an `it_entity` (condominium) → ritenuta;
  - a sole trader (business) to an `it_business` → no ritenuta;
  - a forfettario to an EU business → N2.2 (U-05), forfettario + c.67 + U-20 Causali, and two advisories.
- **Tests:** vitest golden tables; XSD validity through PR-13 fixtures (added when PR-13 lands, as a follow-up test in PR-31).
- **Docs:** code comments with sources.
- **Deploy impact:** none.
- **Addresses:** FISC-03, FISC-04, UX-03 (studio associato).

---

#### PR-18: GSI1 listings index

- **M1** · **Wave** 5 · **Depends on** PR-14 (deployed) · **Deploys** yes (**Data only, single index addition; owner approval**)
- **Goal:** date- and name-ordered listings without scans.
- **Scope:**
  - `infra/src/data-stack.ts`: `addGlobalSecondaryIndex({ indexName: 'gsi1', partitionKey: gsi1pk S, sortKey: gsi1sk S, projection: ALL })` (Amended in PR-18: projection `ALL` by orchestrator decision, reversible until the Data deploy; it was `INCLUDE` of the §4.5 list);
  - the API role's grant on index ARNs: `dynamodb:Query` on the `gsi1` ARN by name, never `index/*`, which would also grant GSI2's cross-tenant work queues (amended in PR-18);
  - `scripts/wait-gsi-active.ts`.
- **Acceptance:** the `cdk diff` shows exactly one index addition and nothing else in Data; after the deploy, `IndexStatus=ACTIVE`; a smoke query returns empty.
- **Tests:** infra test asserting exactly one new GSI with the expected key schema and projection, compared with `LEDGER_INDEXES` in `packages/storage` (amended in PR-14).
- **Docs:** [ADR-0006](adr/0006-single-table-key-design.md) note.
- **Deploy impact:** **Data stack, index creation only. No other resource may change in this deploy** [V: R:aws-live-state §9]. If a rollback occurs, delete the half-created index manually per the AWS guidance.
- **Addresses:** ARCH-02.

---

#### PR-19: Session token handler and SPA auth rewrite; CSP connect-src

- **M1** · **Wave** 5 · **Depends on** PR-15 · **Deploys** yes (App: routes, secret; web; agent-deployable after review, since the Cognito change happened in PR-15)
- **Goal:** sign in once and stay signed in for 30 days across reloads and tabs, without exposing the refresh token to script (UX-07).
- **Scope:**
  - `apps/api/src/v1/session.ts`:
    - `POST /v1/session` (code + verifier → `/oauth2/token` → access/ID tokens in the body; `__Host-of_rt` cookie, AES-GCM with `session-cookie-key`, generated in-stack);
    - `POST /v1/session/refresh` (CSRF header + Origin check; rotation handled; reuse of a rotated token → revoke and 401);
    - `POST /v1/session/logout` (revoke + clear);
    - CORS with credentials on `/v1/session/*` only.
  - `apps/web/src/auth.ts`: PKCE against managed login v2 with `lang`; tokens in memory; silent refresh on load and before expiry; a reactive `authenticated()` (fixes `pages.tsx:72`); the new client ID in `config.json`.
  - CSP `connect-src 'self' https://api.openfatture.com https://<v2 cognito domain>` plus the `execute-api` origin until PR-57.
  - ADR D-20 (token handler).
- **Acceptance:**
  - a reload, a new tab and a 2-hour idle all keep the session (e2e with a mocked clock and a real cookie jar);
  - a refresh without the CSRF header or from another Origin → 403;
  - logout revokes the token (a subsequent refresh → 401);
  - the cookie is HttpOnly, Secure, SameSite=Strict and `__Host-` (asserted from response headers).
- **Tests:** API tests for the three routes; web auth tests; the Playwright PKCE mock updated.
- **Docs:** a short IT/EN note on the login page.
- **Deploy impact:** App code, a new secret, web assets.
- **Addresses:** UX-07, ARCH-01 (refresh via `/oauth2/token`).
- **Amended in PR-19:**
  - CSP `connect-src` is `'self' https://api.<domain>` and the legacy HTTP API's endpoint until PR-57, without a Cognito origin: sign-in and sign-out are page navigations and the token handler, not the browser, calls `/oauth2/token`. To name the HTTP API without a dependency cycle, its CORS allows the canonical origin only (the SPA router already redirects the CloudFront host there); the preflight reads that as domain context;
  - `/api` and the legacy HTTP API's JWT authorizer verify the stage's sign-in pool (`UsersV2`/`WebClientV2`), like `/v1`: the SPA signs in once and still calls `/api` until PR-57;
  - the deploy is owner-approved, not agent-deployable: the new secret is a fiscal-credential resource (§8.0), and the same App diff changes a function's `COGNITO_*` environment, the authorizer and the ACL that protects the pool. The preflight now enforces deploy rule 4's secret items itself;
  - "reuse of a rotated token → revoke and 401" holds after WebClientV2's 10-second grace period. The revocation reaches the replayed token only; ending the whole session on a replay needs a server-side session record [U];
  - the edge ACL exempts the token handler's own calls to the pool (exactly `/oauth2/token` and `/oauth2/revoke` on the managed-login host, without `X-Amz-Target`) from the 100-request pool rule, and caps sign-ins (`POST /v1/session`) at 20 per IP per 5 minutes, since each one costs a pool call from the API's shared addresses. Residual risk: a few dozen attacking addresses could still get those shared addresses blocked at the pool for minutes (sign-in and refresh then answer `503`); see infra/README.md "Session token handler";
  - sign-out answers `204` and deletes the cookie even when the revocation fails (logged as an error), so the web app always signs out.

---

#### PR-20: fatturapa worker function (no data access) and stateless `/v1/fatturapa/validate|render`

- **M1** · **Wave** 5 · **Depends on** PR-13, PR-10 · **Deploys** yes (App: a new Lambda and an invoke grant; agent-deployable)
- **Goal:** isolate heavy and untrusted processing, and give developers the offline-equivalent tools online (SEC-12, UX-02).
- **Scope:**
  - `apps/fatturapa-worker`: a handler with operations `validate`, `render_check`, and the placeholders `parse`/`unwrap`/`pdf` (filled by PR-23, PR-38 and PR-42);
  - an IAM role with **no DynamoDB, no Secrets Manager**, and only `s3:GetObject`/`PutObject` on `Workspace/*` prefixes; reserved concurrency 20; memory 1024 MB; timeout 30 s.
  - The API invokes it synchronously (`lambda:InvokeFunction` on that ARN only).
  - `POST /v1/fatturapa/validate` and `/render`: size-limited (5 MB), any test key or session, no company needed. Rate-limited per key or IP.
- **Acceptance:**
  - the role has no DynamoDB actions (infra test);
  - the repo-map probe XMLs report 00200 with an explanation through the API;
  - a 6 MB body → 413 problem.
- **Tests:** worker unit tests; API tests; infra tests.
- **Docs:** reference only.
- **Deploy impact:** App additive.
- **Addresses:** SEC-12, UX-02 (no company needed).

---

#### PR-21: Events core: stream router, dispatch markers, reconciliation sweep, audit mirroring

- **M1** · **Wave** 5 · **Depends on** PR-14 (deployed), PR-11 · **Deploys** yes (App: a Lambda, an event-source mapping, SQS queues, alarms; owner-approved for its `FiscalArchive` and `DataKey` grants, amended in PR-21)
- **Goal:** a transactional outbox that cannot silently lose events (ARCH-04).
- **Scope:**
  - `apps/api/src/handlers/stream-router.ts`:
    - an ESM filter `eventName=INSERT`, an sk prefix in {`EVT#`,`JOB#`,`DLV#`,`AUD#`} and a mode-partition `pk` (amended in PR-14, [ADR-0006](adr/0006-single-table-key-design.md));
    - `bisectBatchOnFunctionError`, `maximumRetryAttempts 10`, `maximumRecordAgeInSeconds 21600`;
    - an on-failure SQS `StreamFailures`;
    - `EVT#` → `DLV#` fan-out (no endpoints exist yet, so a no-op) plus `dispatched_at`;
    - `JOB#` → Outbox (used from PR-35);
    - `AUD#` → the daily buffer.
  - The `WebhookDeliveries` queue + DLQ (App).
  - A `scheduler` Lambda skeleton with EventBridge Scheduler `rate(1 minute)`. In this PR it runs only the UNDISP sweep, using a base-table fallback until PR-35 switches it to GSI2 (PR-26 adds the index; amended in PR-26; the port, the lint rule and the API's grant have no scan, so see [ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs", which also gives the router its own method to mark events dispatched; amended in PR-14), and writes the daily audit JSONL to `FiscalArchive/audit/` with 11-year retention. The router and scheduler roles take their item actions on the table ARN by name, never CDK's table grants, which add `<table>/index/*` once the table has an index; the router takes no index grant, and the scheduler's GSI2 grant comes with PR-35 (amended in PR-26).
  - As built (amended in PR-21, [ADR-0028](adr/0028-events-outbox-stream-router-and-audit-archive.md)): the fallback is a filtered, paginated `scan` in the storage port with a contract test, granted to the scheduler's role only; audit records join events in `UNDISP#`, so both are dispatched once and swept; the audit buffer is per UTC day of mirroring (`AUDBUF#<day>`), archived 10 minutes after the day ends to `audit/<yyyy>/<mm>/<yyyy-mm-dd>.jsonl`; event types are a closed catalogue (`apps/api/src/events/types.ts`); a delivery the fan-out creates is also due in AP17 (`DUE#`), so PR-35's due sweep recovers a lost fast-path message; the scan resumes from a cursor when it stops before the timeout; the alarms also cover scheduler errors, missed runs and anything the sweep had to dispatch (`SweepDispatched`).
  - Alarms: `IteratorAge` > 5 min, StreamFailures depth > 0, DLQ depth > 0.
- **Acceptance:**
  - a unit of work produces exactly one router invocation per `EVT#`;
  - a TTL `REMOVE` record does not invoke the router (integration test with DynamoDB Local streams or a filter-evaluation test);
  - a poison record is bisected and lands in StreamFailures without blocking the shard;
  - an audit JSONL object exists with retention set (S3 `GetObjectRetention`).
- **Tests:** router unit tests; filter tests; infra tests (filter, bisect, destination, alarms).
- **Docs:** ADR on events and jobs ([ADR-0028](adr/0028-events-outbox-stream-router-and-audit-archive.md)).
- **Deploy impact:** App additive. Its grants on `FiscalArchive` and the `DataKey` need the owner (deploy rule 4, preflight `protected-data-grant`); its new API dependencies change the root lockfile, which is in the SdI gateway's image context, so the SdiTest image is rebuilt too (owner); and the UsersV2 pre-sign-up trigger bundles `apps/api/src/repo/keys.ts`, which PR-21 extends, so its code asset changes and the Identity stack needs the owner as well (amended in PR-21).
- **Addresses:** ARCH-04 (d, e, f, g), SEC-10 (audit retention).

---

#### PR-22: Provider SPI, transmission-attempt model and the sandbox adapter (library)

- **M1** · **Wave** 5 · **Depends on** PR-13 · **Deploys** no
- **Goal:** a provider contract and a simulator that reproduce real SdI behaviour (API-07, SEC-06).
- **Scope:** `packages/providers/src/`
  - `contract.ts` (§4.2.1), including the latency allowance;
  - `attempts.ts`: the attempt record, best-attempt derivation, the NS 00404 duplicate classification, and the `reconciling` rule;
  - `budget.ts`: token buckets, priorities by legal deadline, fair-share draining, and the `scheduled_for` estimate (API-06);
  - `sandbox/`:
    - magic recipient codes; **magic identifiers** (reserved P.IVA → 00305, reserved CF → 00306, magic code → 00311);
    - **`test_scenario`** (outcome, errors, delay);
    - deterministic IdSdI and file names; receipts XML via `MessaggiFatturaTypes` with a correct `Hash`;
    - the sandbox clock;
    - look-alike codes carry no meaning in live (a pure function `sandboxMeaning(mode, value)`);
  - `env-matrix.ts`: the (stage, mode, host) assertion (SEC-07).
- **Acceptance:**
  - RC00000 → RC; NS00423 → NS with the official description;
  - `test_scenario {NS, [00404]}` on attempt 2 after an RC on attempt 1 → status stays `delivered`, and attempt 2 is classified as a duplicate;
  - MC00000 → MC, with `fiscal_issuance=issued`;
  - the reserved P.IVA → NS 00305;
  - in live, `NS00423` is a plain recipient code;
  - the env matrix rejects (prod, live, demo-host) and (dev, live, prod-host).
- **Tests:** a scenario matrix; property tests on best-attempt monotonicity.
- **Docs:** the sandbox reference data (consumed by PR-60).
- **Deploy impact:** none.
- **Addresses:** API-06, API-07, SEC-06, SEC-07.

---

#### PR-23: FatturaPA parser, CAdES (DER/base64/PEM), XAdES, receipts, MT, ZIP

- **M4** · **Wave** 5 · **Depends on** PR-13 · **Deploys** no
- **Goal:** read anything SdI or a supplier can send, safely (SEC-04).
- **Scope:** `packages/fatturapa/src/parse.ts`, `p7m.ts`, `xades.ts`, `receipts.ts`, `zip.ts`, `encoding.ts` (§3.7, §5.5)
  - lotto → N bodies;
  - a `ReceivedInvoice` model;
  - receipts under both namespaces with `Hash`;
  - `IdentificativoSdI` as a string;
  - processing instructions ignored;
  - attachments returned as opaque bytes with a declared name and MIME, never trusted;
  - advisory receipt-signature metadata.
  - **Pinned versions** of `pkijs`/`asn1js`/the ZIP reader.
- **Acceptance:**
  - fixtures parse: synthetic FPR12 B2B 22%, reverse charge N6.x, a foreign supplier, lotto ×2, Windows-1252, a p7m in DER, base64 and PEM signed with a synthetic test CA, a **XAdES-enveloped** XML, the Aruba documented example shapes, every receipt type;
  - hostile fixtures are rejected within limits: billion laughs, external DTD, deep nesting, a zip bomb, a truncated p7m, **script-in-XML (XHTML namespace), an SVG attachment, a stylesheet PI** (parsed; the PI is ignored; the attachment is flagged as opaque);
  - render → parse → render is idempotent for our own output.
- **Tests:** fixture matrix; fuzz (fast-check XML mutations must never crash, only reject).
- **Docs:** none.
- **Deploy impact:** none.
- **Addresses:** SEC-04.

---

#### PR-24: Legal pages and consent records; the sign-up gate switch

- **M5** · **Wave** 5 · **Depends on** PR-15, PR-16 · **Deploys** yes (web; App, owner-gated: consent endpoint and the API's grant on the protected `ConsentIpKey` (amended in PR-24); Identity, owner-gated: the pre-sign-up check and its `CONSENT#` grant (amended in PR-24); the gate flag itself is an Identity context value that stays **closed**)
- **Goal:** no public collection of personal data without the notices, a named controller and recorded consent (ROAD-01).
- **Scope:**
  - `apps/web` routes `/privacy`, `/termini`, `/dpa`, `/cookie` (IT and EN), rendered from versioned Markdown in `legal/` with **placeholders for the controller's identity** (name, address, VAT, contact). The build **fails** if placeholders remain while `signupGate=open`.
  - `POST /v1/me/consents` and a pre-sign-up check: the terms and privacy versions are recorded per user (user, version, timestamp, IP hash). Amended in PR-24: also the specific approval of the terms' onerous clauses (arts. 1341–1342 c.c.), per terms version; sign-up records carry no IP hash, because Cognito gives the trigger no client address.
  - `signupGate: invite|open` context in the Identity stack (the pre-sign-up trigger reads it), default `invite`.
  - `security.txt` (contact `security@openfatture.com` once the mailbox exists, otherwise a GitHub security-advisory URL) and `/status` (static). Amended in PR-24: the repository is private, so the GitHub fallback reaches no one; the contact is the `security@` mailbox. Before the first App deploy that publishes it, the owner either makes the mailbox receive mail (PR-45, or an interim forwarding) or accepts in writing a contact that does not work yet.
- **Acceptance:**
  - the pages render in both locales;
  - consent is recorded at sign-up and on version change (the web steps that ask for it are PR-30's; amended in PR-24);
  - the gate cannot be set to `open` by an agent deploy (the preflight requires owner approval for that context key).
- **Tests:** web tests; API tests; a preflight test for the gate key.
- **Docs:** this provides the legal docs; the text is reviewed by a human (checkbox).
- **Deploy impact:** web and App code, with the App owner-gated by the API's grant on `ConsentIpKey`; Identity (the pre-sign-up trigger and its grant, owner-gated). Both amended in PR-24. The gate stays closed.
- **Addresses:** ROAD-01, ROAD-05 (security.txt, status).

---

#### PR-25: Accounts, companies, memberships, modes, per-mode fiscal profiles and developer sandboxes

- **M1** · **Wave** 6 · **Depends on** PR-08, PR-14, PR-19, PR-21 · **Deploys** yes (App code; agent-deployable)
- **Goal:** the platform model from day one (API-01, UX-02, SEC-02).
- **Scope:**
  - Seams PR-14 leaves here ([ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs"; amended in PR-14): the credential-to-capability mapping (`administer`) and the owner-only checks of §5.2; scopes take the account from `META`; reads of `APIKEY#` and `META` before a scope exists; an account-scoped unit of work, a membership reader and an account-level idempotency key for `POST /v1/companies`; `reset_from_live` and `PATCH /v1/companies/{id}` run in a live scope, since a test-mode unit neither reads the live profile nor changes company items; the company's live-field guard refuses API keys only and the account item has none, so `platform_pilot` (§2.1.1) lives outside the `ACC#` `PROFILE`, in an item only the operator path writes, or this PR adds a guard only an operator capability or a system actor passes, tested against an account owner's session. Amended in PR-25: company creation took a tenant unit of the new company (not an account-scoped one), the idempotency record is per user or per account key's account and mode, and `platform_pilot` lives in the account's own `OPERATOR` item (§4.5).
  - `POST /v1/companies` (segment F/O/S or `sandbox_only` + `preset`; idempotent; the §4.7 transaction; attestations stored), `GET /v1/companies`, `GET/PATCH /v1/companies/{id}`, the `/v1/company` alias.
  - `GET/PATCH /v1/company/profile?mode=` with **live writes only from live credentials**; `POST /v1/company/profile/test/reset_from_live`.
  - `GET /v1/me` (memberships across accounts and companies).
  - **`OpenFatture-Company` required on every company-scoped session call** (`400 company_required`; a company key naming another company → `403 company_mismatch`). The account-scoped routes of §2.2 (`/v1/session/*`, `/v1/me`, `/v1/companies…`, `/v1/fatturapa/*`) take no company header. `OpenFatture-Mode` is required for sessions on company-scoped calls, with no default (`400 mode_required`).
  - Account and company roles (§5.2) in the authz module, plus a table-driven matrix test harness (extended by later PRs).
  - The live gate: `finalize`/`send` in live return `403 live_mode_not_activated` (they arrive in PR-31/35).
  - `company.created/updated` events. Only mode partitions (`CMP#<cmp>#test|live`) are routed and swept, so a unit of work scoped to an account writes its event and audit record in a company's mode partition, or this PR extends the router's filter and `outboxItem` to the account partition with an account stamp check ([ADR-0028](adr/0028-events-outbox-stream-router-and-audit-archive.md); amended in PR-21).
- **Acceptance:**
  - a forfettario company has an RF19 live profile and a test copy; RF01 or VAT defaults are rejected for segment F;
  - a test credential PATCHing the live profile → 403;
  - a developer preset company is created with a synthetic identity and `sandbox_only=true`, and has no live partition;
  - a session with a membership but no header → 400 on a company-scoped route, while `GET /v1/me` and `POST /v1/companies` succeed without it;
  - a company key with another company's header → `403 company_mismatch`; a session without `OpenFatture-Mode` → `400 mode_required`;
  - the cross-account probe → 404.
- **Tests:** API table tests; the authz matrix harness.
- **Docs:** OpenAPI descriptions with EN text and `x-i18n` IT summaries.
- **Deploy impact:** App code.
- **Addresses:** API-01 (1, 2, 3), API-08 (header, `POST /v1/companies`), SEC-02, UX-02.

---

#### PR-26: GSI2 sparse work index

- **M1** · **Wave** 6 · **Depends on** PR-18 (deployed, ACTIVE) · **Deploys** yes (**Data only, single index addition; owner approval**)
- **Goal:** global due-work, stuck-work and undispatched-event queries without scans (ARCH-02, ARCH-03, ARCH-04).
- **Scope:** `gsi2` (`gsi2pk` S, `gsi2sk` S, `KEYS_ONLY`); the wait script. No reader role exists yet, so the spec's grants for the scheduler and router roles and the UNDISP sweep's flag moved to PR-35 (the router needs no index): PR-26 ships the index and `DataStack.grantWorkQueueRead` (Query on `gsi2`, GetItem on the table, Decrypt on the DataKey through DynamoDB only), and the wait script already serves every index from PR-18 (amended in PR-26).
- **Acceptance:** exactly one index addition; `ACTIVE`; a smoke query.
- **Tests:** infra test comparing the index with `LEDGER_INDEXES` in `packages/storage` (amended in PR-14).
- **Docs:** [ADR-0006](adr/0006-single-table-key-design.md) note.
- **Deploy impact:** Data stack, index creation only.
- **Addresses:** ARCH-02, ARCH-03.

---

#### PR-27: Aruba adapter library (DEMO-first): hosts, auth broker, client, mapping, prepare, mock server, gated contract tests

- **M5** · **Wave** 6 · **Depends on** PR-22 · **Deploys** no
- **Goal:** the Aruba transport, complete and tested against documented behaviour, with no production wiring.
- **Scope:** `packages/providers/src/aruba/`
  - `hosts.ts` (typed, guarded, used by the env matrix);
  - `auth-broker.ts` (§4.2.4);
  - `client.ts`: upload, uploadSigned, v2 search, detail (with `includeFile`), notifications, zip, pdd, userInfo, multicedenti. Quirk handling: mixed timestamp formats, numeric money as strings, `idSdi` as a string, `"true"` strings, `totalElements: null`;
  - `map.ts` (codes → outcomes; statuses → §3.8);
  - `prepare.ts` (transmission profile `IT01879020517`, contacts omitted, ProgressivoInvio, TZ refused, size ≤ 5 MB);
  - `reconcile.ts` (one attempt, then `reconciling`; never resubmits) (SEC-06);
  - `bindings.ts` (`planBinding` for Routes A and B, using the verified contact only; `checkBinding` with **read calls only**) (SEC-07);
  - `mock-server/` from the documented examples.
  - `contract.test.ts` against DEMO, skipped unless `ARUBA_DEMO_*` env is present; run by a **scheduled CI workflow** (1 auth/min budget). dryRun uploads are used **in DEMO only**.
- **Acceptance:**
  - against the mock: every documented sync code maps correctly;
  - a 429 stops the bucket, and nothing is sent until the drain time;
  - `unknown` → reconcile finds the invoice → attached; `unknown` → not found → `reconciling`, with no second upload;
  - 0034 → duplicate → reconciled;
  - the token broker performs ≤ 1 sign-in per 60 s under 20 parallel workers;
  - `checkBinding` in production mode never calls an upload endpoint (spy).
- **Tests:** mock-server suite; property test on the status mapping; contract tests (gated).
- **Docs:** operator runbook draft "Aruba bindings" (EN/IT).
- **Deploy impact:** none (the CI workflow uses repository secrets set by a human).
- **Addresses:** SEC-06, SEC-07.

---

#### PR-28: Customers API

- **M1** · **Wave** 7 · **Depends on** PR-25, PR-18 · **Deploys** yes (App code; agent-deployable)
- **Goal:** counterparties with the right types, flags and uniqueness rules.
- **Scope:**
  - Seam from PR-14 ([ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs"; amended in PR-14): the first GSI1 list items, so the unit of work gains the check that `gsi1sk` ends with the object ID.
  - `customers` CRUD with the §2.1.4 types including `it_entity`, `is_withholding_agent` (defaults by type, editable), the optional foreign consumer `tax_id`;
  - `client_reference_id` **unique** via `UNQ#CUSREF#` guard items (`409 duplicate_client_reference`);
  - VAT lookup items `XCV#` (**non-unique**; a `duplicate_vat` warning);
  - name-ordered lists via GSI1 (`?q=` prefix search);
  - `POST /v1/lookups/vat` (EU VIES REST, cached 24 h, rate-limited, advisory, with the copy "se l'hai aperta da pochi giorni è normale");
  - `products` CRUD (small, same patterns);
  - `customer.*` events.
- **Acceptance:**
  - two concurrent creates with the same `client_reference_id` → exactly one succeeds (a race test on DynamoDB Local);
  - two customers with the same VAT are both created, the second with a warning;
  - an `it_entity` with an 11-digit CF validates;
  - lists are name-ordered with correct cursors.
- **Tests:** API table tests; the race test; VIES client with a recorded fixture.
- **Docs:** OpenAPI.
- **Deploy impact:** App code.
- **Addresses:** ARCH-02 (guard items), FISC-03, FISC-08.

---

#### PR-29: API keys (company and account), scopes, agent keys, negative cache

- **M2** · **Wave** 7 · **Depends on** PR-25 · **Deploys** yes (App code; agent-deployable)
- **Goal:** machine credentials for integrators and platforms (API-01, API-09, SEC-05).
- **Scope:**
  - [ADR-0030](adr/0030-delegated-api-keys.md) records the implementation. A single transaction commits the key and its lookups, including rotation with an optional overlap.
  - Company and account operational keys, bounded management delegation, agent restrictions, last-use tracking, explicit expiration or no expiry, and one-time secrets.
  - API endpoints for issuance, metadata, rotation, revocation and access history. See the [key guide](../apps/docs/src/content/docs/en/api/keys.md).
  - IP allowlists, fiscal approvals and owner notifications on creator departure remain future work.
- **Acceptance:**
  - a test key cannot see live data;
  - an account key without the header → 400; with a company of another account → 404;
  - a revoked key fails within ≤ 60 s;
  - a roll overlap works;
  - removing the creating admin does not break the key and emits a notification event.
- **Tests:** the authz matrix extended for keys; key checksum tests.
- **Docs:** OpenAPI security schemes in-spec.
- **Deploy impact:** App code.
- **Addresses:** API-01, API-09, SEC-05.

---

#### PR-30: Web: sign-up entry and onboarding for Path F and Path D (developer)

- **M1** · **Wave** 7 · **Depends on** PR-25, PR-16, PR-19 · **Deploys** yes (web; agent-deployable)
- **Goal:** a forfettario gets a correct profile in two screens; a developer gets a test key in under 2 minutes (UX-01, UX-02).
- **Scope:**
  - Routes `/signup` (an invite-code field explained; the page calls Cognito `SignUp` with `ClientMetadata.invite_code`, because managed login cannot carry the code, then signs in through managed login with `lang`; amended in PR-15), `/onboarding/:step`.
  - The fork screen with the four cards and the side doors. **O and S cards show "in arrivo"** behind `onboarding.pathO/S` until PR-32.
  - **Path F:** the two screens (§2.1.2) with CF/P.IVA live validation, the VIES pre-fill and "professionista o impresa?"; the summary → [Crea la prima fattura].
  - **Path D:** presets → test key reveal with copy and `curl`.
  - The account/company switcher.
  - The draft is saved server-side per step; the access-pending screen is replaced.
  - The legal acceptance (amended in PR-24): the sign-up page links the privacy notice and the terms, asks for the specific approval of the terms' onerous clauses (arts. 1341–1342 c.c.) with a separate action (at sign-up and with every new terms version), and sends the three versions in `ClientMetadata` (`terms_version`, `privacy_version`, `onerous_clauses_version`; the pre-sign-up trigger refuses a sign-up without them). After sign-in, when `GET /v1/me/consents` reports `action_required`, the changed texts are shown and accepted (`POST /v1/me/consents`) before the workspace. PR-24 ships the records, the endpoint and the trigger check; the web steps need the `/v1` session (PR-19), and the web budget pays for the `/v1` client here.
  - A funnel event `onboarding.first_preview` (metadata only) for the UX-01 metric.
- **Acceptance:**
  - Path F completes with about 13 inputs, keyboard-only, axe clean in IT and EN, with **a manual screen-reader pass recorded**;
  - no answer is lost on reload;
  - Path D shows a working test key (verified by calling `/v1/me`);
  - "Altro regime (RF02)" shows the explanation and the waitlist.
- **Tests:** Playwright specs per branch; form schemas reused from `@openfatture/domain`.
- **Docs:** in-app "Perché?" texts from the uncertainty register.
- **Deploy impact:** web assets.
- **Addresses:** UX-01, UX-02, UX-03 (RF02), UX-11.

---

#### PR-31: Invoices API core: drafts, validate, preview, finalize, reopen, void, XML artifacts

- **M1** · **Wave** 8 · **Depends on** PR-28, PR-20, PR-09, PR-11 · **Deploys** yes (App code; S3 grants; agent-deployable)
- **Goal:** the issuing core, end to end except transmission.
- **Scope:**
  - `invoices` CRUD on drafts:
    - JSON Merge Patch with `If-Match` on the version;
    - **derived lines stripped** on write (with a warning);
    - the request body is the canonical input (`invoiceInputSchema`, which the OpenAPI and SDK request types follow) or an `Invoice` sent back. The handler passes the raw body to PR-09's `derive()`, which strips the output-only fields before it applies the schema, and does not validate the body with `invoiceInputSchema` itself (amended in PR-09);
    - `derivation_stale` on read;
    - the `type`/`document_type` fields and the line and size limits;
    - `XCI#` index items;
    - `client_reference_id` guard.
  - `POST /v1/invoices/validate` and `/preview` (with `target_total`; **free and unlimited**; `validate`: 30 requests a minute per credential and container, amended in PR-31a).
  - `POST /v1/invoices/{id}/finalize`, using **the ARCH-05 algorithm**:
    1. a consistent read of `SERCTR#`;
    2. render with the tentative number, then validate in the fatturapa worker;
    3. PUT the canonical render to `Workspace/renders/` (content-addressed);
    4. one `TransactWriteItems` conditional on the counter (SERCTR, NUM#, INV, EVT, AUD, IDEMP);
    5. on conflict, substitute the number and re-run the numbering rules only (XSD validity is invariant under a Numero of the same pattern); up to 5 retries, then `503` retryable.
  - `numbering.date_order` warning; hard errors for another year or a future date (FISC-01).
  - `POST …/reopen` (finalized-unsent → draft, number kept, `revision+1`) and `POST …/void` (only when `NUM#` is the series' highest for the year; deletes `NUM#`, decrements `SERCTR#`, in one transaction) (FISC-09).
  - `GET …/xml`: a presigned redirect with `OpenFatture-Artifact` (FISC-05). Test-mode renders carry the Causale marker.
  - The default series per segment (`FV` for companies; one series for individuals).
  - `GET /v1/invoices/summary?year=` with `revenue_effect`.
- **Acceptance:**
  - the golden cases through the API produce byte-identical XML to the library;
  - 50 parallel finalizes in one series → consecutive numbers, no gaps, no duplicates (DynamoDB Local), with bounded XSD runs (counted);
  - back-dating → 200 with the `numbering.date_order` warning; a future date → 422;
  - void on the highest number → the number is reused by the next finalize; void on a lower number → `409 void_not_highest`;
  - a round-trip PATCH of the full object with its derived line → no duplicated bollo line;
  - a 501-line draft → 422.
- **Tests:** API tests; the concurrency test; OpenAPI examples validated against live responses in CI.
- **Docs:** API reference (auto); an invoice-lifecycle page skeleton.
- **Deploy impact:** App code; S3 grants on `Workspace/renders/*`.
- **Addresses:** ARCH-05, FISC-01, FISC-05, FISC-09, API-02, API-03, API-10a.
- **Split (amended in PR-31a):** shipped as two PRs along the scope's seam. **PR-31a**: drafts, `validate`, `preview` (App code only, no grant). **PR-31b**: finalize (ARCH-05), reopen, void, `GET …/xml`, the summary and the `Workspace/renders/*` grant. `validate` renders in the fatturapa worker, so it keeps the stateless tools' safety net of 30 requests a minute per credential and container; `preview` only derives and has no limit. Neither is billed.
- **Finalize as built (amended in PR-31b):**
  - on a number conflict (step 5), the attempt starts again from the read and renders again with the new number in the fatturapa worker. The API's CJS bundle cannot load the renderer's libxml2 WebAssembly, so it cannot render the new number itself. A request makes at most 5 attempts, so at most 5 XSD runs; the 50-finalize test counts them (about 290 for 76 requests on DynamoDB Local);
  - the transaction holds SERCTR, NUM#, INV, EVT and AUD. `IDEMP` joins it with PR-36's idempotency records;
  - `void` is also allowed on a reopened draft that still holds the highest number; `409 invoice_not_finalized` answers reopen, void and `GET …/xml` on anything else;
  - the API role's grant is `s3:PutObject` and `s3:GetObject` on `Workspace` `renders/*` and `test/renders/*`. It uses the bucket name and ARN the Data stack has exported since PR-11, so the diff is App-only;
  - the summary reads at most 100 GSI1 pages of up to 100 invoices for at most 10 seconds (`complete: false` when it stops early), and totals the `finalized` invoices only: PR-35 adds its sent statuses to that list. A yearly aggregate kept in the finalize and void transactions replaces the read if a year outgrows it;
  - the counter condition covers `next` and `last_date`, so a reopened invoice finalized again with a later date never has that date overwritten by a concurrent finalize; `void` reads the counter, refuses unless `next` is its sequence + 1, and never sets `last_date` below a date a reopened invoice was finalized again with (`held_last_date`, the latest such date) or below a `last_date` such an invoice moved past the voided invoice's own date;
  - finalize fixes the date (`date_source: input`), so reopening an invoice keeps its date; a year without a counter before the company's creation year is `422 numbering.year_not_open` (its numbers were given elsewhere; PR-37's series resource may let a company open such a year with its next number). A later year that began in other software before the company went live is not caught yet: live activation (PR-34, PR-50) should ask for the next number of the year it happens in;
  - **a live file handed out counts as issued**: the first live `GET …/xml` records `exported_at` (`artifacts.canonical.downloaded_at`, audit `invoice.export` with the SHA-256), and needs the finalize permission (§5.2, amended above; readers download it afterwards). The holder may have uploaded the file to SdI by hand, so voiding it and reusing its number would issue the number twice: void is `409 invoice_exported` for good. Reopen is too, unless the request says `reason: sdi_rejected`: SdI's rejection means the file was never issued, and it is sent again corrected, preferably under the same number and date within five days of the rejection notice ([Circ. AdE 13/E/2018 §1.6](https://www.agenziaentrate.gov.it/portale/documents/20143/297470/Circolare+n+13+del+02+luglio+2018_Circolare_13_02072018.pdf/da0b0db7-64eb-ac7b-c925-4fdbc776279d); SdI's uniqueness check refuses a number it already accepted). Such an invoice keeps its date (`422 numbering.date_held`), and each new file's first download is gated and audited again (`downloaded_at` per file, `exported_at` for the invoice); until it is, the invoice reopens without a reason. The route has no `HEAD`. Seams: PR-35 keeps the rule for its `prepared` file, refuses reopen and void of any sent status, and gives a rejected invoice the Circular's other ways out (a new number linked to the rejected one, or a withdrawal that keeps the number out of the totals); PR-33 decides whether agent keys need approval for the first live hand-out and the `sdi_rejected` reopen, as they do for send;
  - `GET …/xml?redirect=false` answers the presigned link as JSON (`ArtifactLink`). A browser `fetch` cannot follow the `302`: `Workspace`'s CORS allows `POST` only and the storage host is not in the app's `connect-src`. The web app (PR-40) reads the link and navigates to it; the Data stack's CORS rule stays as it is. A file past the bucket's lifecycle (test 90 days, live working copy 400; `RENDER_RETENTION_DAYS`, asserted equal to the Data stack's rules) is `410 artifact_unavailable`, checked with a HEAD; one missing within it is a 500, which alarms, and an S3 5xx a `503`;
  - review seams for PR-37 (series resource): a series `format` must hold exactly one `{seq}`, Basic Latin only, at least one digit and at most 20 characters at the largest sequence, and two series must not print the same Numero in a year (`formatNumber` trusts the format today); a reopened invoice whose date moves past its neighbours' numbers gets no date-order warning yet.

---

#### PR-32: Web: onboarding Paths O and S, company settings

- **M3** · **Wave** 8 · **Depends on** PR-30, PR-17 · **Deploys** yes (web; agent-deployable)
- **Goal:** complete the fork for professionals, sole traders, companies, studi associati and entities (UX-03).
- **Scope:**
  - Path O with "professionista o impresa?".
  - Path S with the legal-form list (REA only where required; withholding and cassa for a studio associato), team step, series, payment step, the AdE lead-time warning.
  - `/impostazioni/{profilo-fiscale,fatturazione,invio,team}`, including the U-register toggles with explanations and the file-name prefix character.
  - The flags `onboarding.pathO/S` flip on.
- **Acceptance:**
  - an SRL requires REA and PEC; a studio associato requires neither and gets the withholding questions;
  - keyboard-only and axe clean, **with a manual screen-reader pass**.
- **Tests:** Playwright per branch.
- **Docs:** in-app copy.
- **Deploy impact:** web.
- **Addresses:** UX-03, FISC-03, UX-11.

---

#### PR-33: Members, invitations bound to email, approvals (4-eyes and agent keys)

- **M3** · **Wave** 8 · **Depends on** PR-29, PR-07 · **Deploys** yes (App code; SES send grant; agent-deployable)
- **Goal:** safe teams (SEC-08).
- **Scope:**
  - Seam from PR-14 ([ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs"; amended in PR-14): members and invitations are company items both modes see, and a test-mode unit only creates there, and only in the unit that creates the company (§4.7), so every member and invitation write runs in a live scope.
  - `members` (list, update role, remove; emits the creator-removed notification for keys).
  - `invitations`:
    - a signed one-time token with a 7-day TTL and a fixed IT/EN template; only the sanitised inviter and company names vary;
    - 20 per company per day;
    - **acceptance requires the accepting account's verified email to equal the invited email**.
  - `approvals`: objects for agent-key fiscal actions and 4-eyes sends; **creator ≠ approver**; owner and admin do not bypass; `approval.*` events.
  - The SES `ses:SendEmail` grant, conditioned on `ses:FromAddress` and the configuration set.
- **Acceptance:**
  - a forwarded invitation opened by another account → refused with a clear message;
  - a 4-eyes invoice created by admin A cannot be approved by A;
  - an agent-key send → `403 approval_required` with `approval_url`; approval by a human → the send proceeds (once PR-35 exists; until then the approval is recorded and the send stays blocked).
- **Tests:** API table tests; the SES client mocked.
- **Docs:** OpenAPI; a team-guide stub.
- **Deploy impact:** App code; SES grant.
- **Addresses:** SEC-08 (a, c), API-09.

---

#### PR-34: VAT-ownership verification, operator role and minimal operator console

- **M5** · **Wave** 8 · **Depends on** PR-25, PR-29, PR-26 (deployed, ACTIVE; amended in PR-26) · **Deploys** yes (App code; web `/admin`; agent-deployable)
- **Goal:** prove control of the P.IVA before anything is transmitted in a company's name (SEC-01).
- **Scope:**
  - Seam from PR-14 ([ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs"; amended in PR-14): `ROUTE#` commits with `VATCLAIM#`, so this PR gives it a unit-of-work zone (system actor, §5.1) with its tests.
  - Seam from PR-14 ([ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs"; amended in PR-14): a live unit can queue a test-stamped `VERIF#` or `BINDING#` on `OPSQ#`, so the operator console and the verification worker skips or flags items stamped `test`, with a test.
  - `POST /v1/companies/{id}/vat_verification` (methods `operator_kyc`, `pec_challenge`; `aruba_delegation` set by the binding flow in PR-58);
  - `VERIF#` records; GSI2 `OPSQ#verification`, read by the console through a dedicated role with `DataStack.grantWorkQueueRead`, never the tenant-facing API role: GSI2's partitions span every tenant, and the grant's `kms:Decrypt` on the DataKey makes that App deploy the owner's (`protected-data-grant`; amended in PR-26);
  - the PEC challenge: an OTP to the given PEC, plus an operator confirmation against INI-PEC or a visura (manual, recorded);
  - the private operator review described in the [RF19 runbook](../infra/SDI-PRODUCTION.md#processing-a-request), with selected evidence, operator and decision digests, short-lived copies and a separate mandate step
  - the decision → `vat_verification` state, `VATCLAIM#IT<vat>` creation (conditional: one verified company per P.IVA), `company.vat_verification_changed`, audit.
  - **The operator role:** membership of the Cognito group `operators` plus a verified TOTP (checked with `AdminGetUser` at console sign-in, cached 15 minutes). No API grants the group. The console is `/admin` (queue, decision form).
  - The threat model and the runbook are updated.
- **Acceptance:**
  - a non-operator gets 404 on `/admin` APIs;
  - an operator without TOTP is refused;
  - two companies claiming the same P.IVA can both exist unverified; only the first verified gets the claim; the second verification fails with `vat_already_verified_elsewhere` (and an alarm);
  - no document bytes are accepted by the API.
- **Tests:** API tests; the authz matrix; a conditional-claim race test.
- **Docs:** the operator runbook "Verifica P.IVA" (EN/IT).
- **Deploy impact:** App code and web.
- **Addresses:** SEC-01, SEC-08 (b).

---

#### PR-35: Jobs, provider worker, scheduler, send and the queue, status derivation, test helpers, sweeps

- **M1** · **Wave** 9 · **Depends on** PR-31, PR-21, PR-26 (deployed, ACTIVE; amended in PR-26), PR-22 · **Deploys** yes (App: provider-worker on the existing Outbox, scheduler jobs, IAM; agent-deployable)
- **Goal:** invoices move through an honest lifecycle in sandbox, with job state that survives deferrals (ARCH-03, API-06, SEC-06).
- **Scope:**
  - Seam from PR-14 ([ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs"; amended in PR-14): `PREF#`/`SDIID#` pointers and AP20's `OPSQ#reconciling` on live transmissions get a unit-of-work zone and queue rule, with tests; `FNAME#` is live-only, so the sandbox needs its own file-name guard.
  - `POST /v1/invoices/{id}/send` (with `finalize: true`, `test_scenario` in test, `expected_total`). In one transaction: the attempt `TX#`, `JOB#send` (GSI2 `DUE#`), the invoice `submitting`/`queued` (GSI2 `OPEN#`), and the events `invoice.queued` and `invoice.submitting`.
  - `apps/api/src/handlers/provider-worker.ts`:
    - an Outbox consumer that **always deletes the message**;
    - it claims the job with a lease and fence, runs prepare → store `prepared` → **last-line invariant** (SEC-03) → submit, and handles the outcome;
    - `deferred` writes `next_attempt_at`; `unknown` → reconcile → `reconciling`;
    - **timeout 60 s** (an infra-test assertion), reserved concurrency 2, partial-batch responses.
  - `scheduler`: the `DUE#` re-enqueue (`DLV#` keys go to `WebhookDeliveries`; amended in PR-21), the `OPEN#` stuck sweep with alarms, budget draining with fair share, the sandbox clock jobs, the UNDISP sweep on GSI2. The scheduler role takes `DataStack.grantWorkQueueRead` (GSI2 by name, never CDK's table grants); the UNDISP sweep moves from PR-21's base-table fallback to GSI2 behind a deploy-profile flag (the scheduler's `UNDISPATCHED_SOURCE=gsi2`), off by default and turned on only after `npx tsx scripts/wait-gsi-active.ts gsi2` exits 0 in production; then the fallback and its grant are removed: PR-21's `scan` in the port, the scheduler's `dynamodb:Scan` grant, its `SWEEP` write partition and the `SWEEP`/`CURSOR` item (amended in PR-21). The grant's `kms:Decrypt` on the DataKey makes that App deploy the owner's (`protected-data-grant`; amended in PR-26).
  - API:
    - `GET /v1/invoices/{id}/transmissions`, `sdi_events`, `sdi_notifications`;
    - `test_helpers/*` (fire a notification, advance the clock, reset; 404 in live);
    - `GET /v1/company/readiness` with the budget and queue estimate.
  - Status derived by best attempt; `invoice.*` events per transition.
- **Acceptance:**
  - sandbox: RC00000 → `delivered` with **p95 ≤ 5 s** over 50 runs after warm-up (a CI measurement; API-10c); NS00423 → `rejected` with the official description; MC00000 → `not_delivered` with `fiscal_issuance=issued`; TF00000 → `transmission_failed`, then a resend creates attempt 2;
  - a `deferred(rate_limited)` from a fake adapter for 2 hours (simulated clock) → the job stays alive, the message count in the DLQ is 0, and the job completes after the deferral;
  - an invoice stuck in `submitting` with no job → alarm;
  - out-of-order notifications cannot regress state (property test);
  - a live send without activation → 403.
- **Tests:** a worker idempotency test (a duplicate SQS message causes no double submit); the reconcile path with a fake `unknown`; the infra timeout assertion.
- **Docs:** sandbox and magic-codes page (EN/IT) in `apps/docs`.
- **Deploy impact:** App: new Lambdas and grants, an event-source mapping on the **existing Outbox** (consumer added; the queue is unchanged).
- **Addresses:** ARCH-03, API-06, API-07, SEC-03, SEC-06, API-10b/c.

---

#### PR-36: Idempotency (transactional, leased) and per-key rate limits

- **M2** · **Wave** 9 · **Depends on** PR-29, PR-31 · **Deploys** yes (App code; agent-deployable)
- **Goal:** retries are safe, including commit-then-timeout (API-04).
- **Scope:**
  - `idempotency.ts`:
    - an in-progress marker with a 60 s lease and a fence (conditional put), written by its own repository method: a lease is no business operation ([ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs"; amended in PR-14);
    - the handler receives an `idem` context, and the unit of work commits `IDEMP#` (status, resource ID, fingerprint) **in the business transaction**, conditional on the fence;
    - a replay returns the stored status with the resource's current representation and `Idempotent-Replayed: true`;
    - the scope is the concrete path;
    - required on live `POST` creates and fiscal actions (`400 idempotency_key_required`).
  - `ratelimit.ts`: a DynamoDB token bucket per key and route class, with `RateLimit`/`RateLimit-Policy`/`Retry-After`; the `RATE#` buckets get their own repository method, like the idempotency lease ([ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs"; amended in PR-14).
  - No S3 storage of responses; nothing is written to `Artifacts` (SEC-11).
- **Acceptance:**
  - a simulated Lambda timeout **after** the commit, followed by a retry → the same resource, no second draft;
  - a crash while in progress → the key is usable again after 60 s, and the stale holder's commit fails on the fence;
  - a reused key with a different body → 422; concurrent duplicates → one 409;
  - a live `POST /v1/invoices` without the key → 400;
  - a 429 carries `RateLimit` and `Retry-After`.
- **Tests:** race tests on DynamoDB Local; fault injection between commit and response.
- **Docs:** idempotency page skeleton.
- **Deploy impact:** App code.
- **Addresses:** API-04, SEC-11.

---

#### PR-37: Numbering series CRUD, credit and debit notes, TD24, duplicate

- **M3** · **Wave** 9 · **Depends on** PR-31 · **Deploys** yes (App code; agent-deployable)
- **Goal:** the rest of the sales-side document set.
- **Scope:**
  - `numbering_series` CRUD (format templates, yearly reset, start number; defaults per segment including `NC` and `AF`).
  - `credit_note` and `debit_note` actions: prefilled from the original; `DatiFattureCollegate`; allowed only if the original `fiscal_issuance=issued`; never after NS; `revenue_effect` signed.
  - TD24 with the 15th-of-next-month advisory.
  - `duplicate`.
- **Acceptance:**
  - a credit note on a draft → 409; on an NS invoice → 409;
  - a TD04 `Data` before the original → 00418 at validation;
  - the summary nets credit notes;
  - TD24 dated in October, finalized on 16 November → a warning.
- **Tests:** API tests; golden XML.
- **Docs:** company guide stub.
- **Deploy impact:** App code.
- **Addresses:** API-03.

---

#### PR-38: PDF rendering (courtesy copy, test watermark, pro-forma) and the outbound email policy

- **M3** · **Wave** 9 · **Depends on** PR-31, PR-07 · **Deploys** yes (App: fatturapa-worker `pdf` operation, SES grant, test outbox; agent-deployable)
- **Goal:** readable PDFs, and email that cannot be abused (SEC-02, UX-09).
- **Scope:**
  - `packages/fatturapa/src/pdf.ts` (pdfmake, embedded fonts, IT/EN/bilingual, the mandatory B2C note, "copia di cortesia", the bollo virtuale mention, payment details), run in the fatturapa worker:
    - the **test watermark**;
    - the **pro-forma** variant (no number, "Pro forma – documento non valido ai fini fiscali");
    - the documented untagged-PDF limitation.
  - `GET /v1/invoices/{id}/pdf` and `GET /v1/invoices/{id}/proforma.pdf` (presigned).
  - The **email policy** module:
    - test mode → only verified members; others → `MAIL#` items, shown in "Posta di test" (`GET /v1/test_mail`);
    - live → only if `vat_verification=verified` and within the per-company limit;
    - fixed subject; Reply-To = the company's verified contact;
    - idempotent on event ID;
    - bounces and complaints from the configuration set update a suppression list and lower the company's limit.
  - The courtesy-copy trigger on `delivered`/`not_delivered`/B2C; a per-customer `courtesy_copy` toggle and the recorded renunciation.
- **Acceptance:**
  - PDF text extraction asserts the mandatory phrases and, in test, the watermark;
  - in test, sending to a customer email outside the member list produces **zero** SES calls and one `MAIL#` item;
  - in live with an unverified company → zero SES calls, and the UI offers download or `mailto`;
  - one email per invoice per event;
  - a bounce lowers the limit.
- **Tests:** unit and snapshot tests; the SES client mocked; the policy table test.
- **Docs:** courtesy-copy section in the forfettario guide.
- **Deploy impact:** App code; SES grant conditioned on the configuration set.
- **Addresses:** SEC-02, UX-09, UX-11 (PDF limitation).

---

#### PR-39: Collections, payments and the forfettario engine: thresholds, set-aside, estimates, deadlines (ICS), bollo quarters, accountant export

- **M3** · **Wave** 9 · **Depends on** PR-31 · **Deploys** yes (App code; agent-deployable)
- **Goal:** the cash-basis cockpit numbers, correct and sourced.
- **Scope:**
  - `collections` CRUD (allocation to invoices, derived payment status, `invoice.paid`/`overdue` events) and `payments` for received invoices (API-08).
  - `packages/domain/src/forfettario/engine.ts`: the §2.1.7 formulas, dual-threshold-ready, first-year rules, the year-2 projection, artigiani/commercianti fixed contributions, the 5% window, client concentration with linked parties. Widgets that need cockpit-critical data report `incomplete_profile` with the missing card.
  - `GET /v1/forfettario/{year}/summary`, `GET /v1/deadlines?from&to` (+ `.ics`, with U-08/U-21 labels), `GET /v1/stamp_duty/{year}/{quarter}`.
  - `POST /v1/exports` (an async job: collections CSV, issued fiscal originals and received XML ZIP, the LM/RR/RS draft JSON) to `Workspace/downloads/` with presigned URLs.
  - The threshold events. **At €100k: a flag and an event only; no document** (FISC-12).
- **Acceptance:**
  - [R:forfettario §11] worked example: €40k collected, coefficient 67%, GS 26.07%, 5% → INPS €6,986.76, tax €1,340.00, June 2027 €11,791.46, November €3,464.70, all exact to the cent;
  - the bollo quarter uses the RC date (an invoice sent 30 Mar and delivered 1 Apr → Q2);
  - the €5k deferral logic is correct;
  - the calendar rolls forward from weekends and holidays and applies the August 1–20 shift;
  - the €100k crossing raises `forfettario.threshold_exceeded` and creates nothing else.
- **Tests:** golden tables signed off against the research numbers; a holiday calendar for 2026–2028.
- **Docs:** "Come lo calcoliamo" content generated from the rule-pack metadata.
- **Deploy impact:** App code.
- **Addresses:** FISC-12, API-08 (payments), FISC-07 (U-21 label).

---

#### PR-40: Web: invoice editor (mobile-first), customers, preview, finalize and send, status timeline

- **M1** · **Wave** 10 · **Depends on** PR-35, PR-30 · **Deploys** yes (web; agent-deployable)
- **Goal:** close the walking skeleton: the first validated invoice and a sandbox `delivered` from the browser.
- **Scope:**
  - `/fatture/nuova` and `/fatture/:id`: **a single column on mobile with a preview step**, two panes on desktop; the smart customer field (inline create, VIES); regime chips; derived lines shown greyed; the live preview (XML now; PDF once PR-38 lands, behind a flag).
  - Finalize with the "va inviata" explanation; `send{finalize:true}`; the status timeline with phases (in coda, in invio) and attempts; "Correggi e reinvia".
  - **The test-mode banner and badge everywhere**; "Posta di test" link.
  - `/clienti`.
  - "Vedi come API" (a curl snippet with a redacted key).
  - Uses the `/v1` client exclusively.
- **Acceptance:**
  - **the M1 walk-through passes in production with a pilot invite:** sign-up → Path F → draft → preview → finalize → send → `delivered`;
  - each status renders the correct IT/EN copy;
  - NS → fix → resend keeps the number and shows attempt 2;
  - mobile and desktop share validation;
  - axe clean, **with a manual screen-reader pass**.
- **Tests:** Playwright (desktop and mobile viewports); component tests for money input (`1.500,00` and `1500.00`).
- **Docs:** in-app copy IT/EN.
- **Deploy impact:** web.
- **Seam from PR-31b (amended in PR-31b):** the XML download calls `GET /v1/invoices/{id}/xml?redirect=false` with the session token and then navigates to the returned `url` (`window.location.assign`). A `fetch` of the `302` cannot follow it to the storage host (the `Workspace` CORS rule allows `POST` only, and the host is not in `connect-src`), and a plain link to the API carries no `Authorization` header. In live mode the first download makes the invoice impossible to reopen or void (`artifacts.canonical.downloaded_at`): say so before the download.
- **Amended in PR-40:** the workspace ships on by default (`invoices.editor` defaults to `true`, since it completes M1; the App stack writes `config.json`'s `features` itself, so switching it off is a code change and an App deploy). The "Posta di test" link waits for PR-38's in-app viewer: the app sends no invoice email before PR-38, so there is nothing to show yet. In test mode the send offers the outcome the sandbox simulates (`test_scenario`: as SdI would, RC, MC, NS 00305 or TF). After a send the page reads the invoice again, because the send answers the status and the attempt only (PR-35). Finalize and `send{finalize:true}` carry the previewed total as `expected_total` (#41). Deferred to PR-48 (editor v2), with the API already in place: voiding an invoice from the web, the sanitiser preview, "Calcola dal totale" (`target_total`), a back-dated invoice's numbering warning before finalize (`numbering.date_order`), and the warnings' pointer, source and uncertainty; also the VAT nature for an RF01 business abroad (N2.1, N3.2), which the web editor leaves to the API for now, and the list's label for an invoice SdI accepted for a customer abroad (the list item carries no customer type). PR-48 should land before PR-55 switches a company to live mode, since the web is test-only until then. The manual screen-reader pass (VoiceOver and NVDA) is recorded by a person on the deployed build, before the M1 walk-through.
- **Addresses:** UX-11, ROAD-02 (closes M1).

---

#### PR-41: Webhooks: endpoints API, per-delivery state, deliverer with SSRF allow-list, circuit breaker, events API

- **M2** · **Wave** 10 · **Depends on** PR-35, PR-29 · **Deploys** yes (App: deliverer Lambda on `WebhookDeliveries`; agent-deployable)
- **Goal:** reliable, signed, observable events for developers (ARCH-04, SEC-09).
- **Scope:**
  - `webhook_endpoints` (CRUD, `roll_secret`, `test`; HTTPS only in both modes; ≤ 16 per company; explicit `enabled_events`); KMS-envelope secrets.
  - The router fan-out to `DLV#` becomes active. Every pending `DLV#` is in GSI2 `DUE#` from creation (amended in PR-21, [ADR-0028](adr/0028-events-outbox-stream-router-and-audit-archive.md)), like `JOB#send`: the deliverer claims a delivery with a lease and fence, as the provider worker claims a job, moves `next_attempt_at` and `gsi2sk` together on every attempt (SQS-delayed retries and breaker reschedules included) and removes the GSI2 keys in a final state; PR-35's `DUE#` re-enqueue sends `DLV#` keys to `WebhookDeliveries`, so a lost fast-path message is sent again and a duplicate one finds the lease taken.
  - `webhook-deliverer.ts`:
    - Standard Webhooks v1 signing (`standardwebhooks` lib);
    - the §5.4 allow-list with IP pinning (`ipaddr.js`);
    - retries: SQS `DelaySeconds` for 5 s and 5 min, then `next_attempt_at` via the scheduler;
    - **a circuit breaker** and a per-endpoint concurrency cap of 2;
    - 410 or 5 days of failures → disabled. Optional alerts also cover revoked integrations and group active incidents for each opted-in owner.
    - reserved concurrency 10, timeout 10 s.
  - `events` (list with filters, get, `redeliver`) and the delivery log.
- **Acceptance:**
  - an e2e with a local HTTPS receiver: delivery with a valid signature, verified by the official verifier;
  - a 500 receiver → retried on schedule (compressed time);
  - 410 → disabled plus `webhook_endpoint.disabled`;
  - `http://` → refused;
  - endpoints resolving to `127.0.0.1`, `::1`, `::ffff:10.0.0.1`, `64:ff9b::a00:1`, `169.254.169.254`, `fd00::1` or `198.18.0.1` → refused at creation and at delivery;
  - DNS rebinding (first public, then private) → refused;
  - one endpoint timing out does not delay deliveries to another (a concurrency test).
- **Tests:** deliverer unit tests (Standard Webhooks signature vectors); the SSRF table; breaker tests; infra tests.
- **Docs:** webhook guide skeleton (EN/IT).
- **Deploy impact:** App additive.
- **Addresses:** ARCH-04, SEC-09.

---

#### PR-42: Received invoices: ingest pipeline, manual import, API, purchase register, safe file serving

- **M4** · **Wave** 10 · **Depends on** PR-23, PR-35, PR-20 · **Deploys** yes (App: ingest Lambda, fatturapa-worker `parse/unwrap`, presigned POST grants; agent-deployable)
- **Goal:** the passive cycle, provider-agnostic, with no XSS or malware path (SEC-04, SEC-11).
- **Scope:**
  - `apps/api/src/ingest/` (§4.3): `ProviderEvent` processing, dedupe, routing (verified pointer items), the transaction, the fiscal-original copy to `FiscalArchive/received/` with retention.
  - `POST /v1/received_invoices/imports`: returns a **presigned POST** (`content-length-range`) to `Workspace/imports/<cmp>/…`; `POST …/imports/{id}/complete` enqueues the ingest job. No S3 notification on any retained bucket.
  - The `received_invoices` API (list, filter, get, annotate, `integrate`, `payments`); `xml`, `original` and `attachments/{n}` as **302 redirects to presigned S3 URLs** with attachment disposition, `application/octet-stream` for attachments and `nosniff`.
  - The purchase register numbering; the withholding-on-parcel flag for forfettari.
  - Sandbox fixtures via test helpers; `received_invoice.*` events.
- **Acceptance:**
  - a ZIP of 50 synthetic invoices → 50 received invoices; re-import → 0 (dedupe);
  - a p7m (PEM) and a XAdES file are stored with the original bytes and hash;
  - the script-in-XML fixture renders as text in the readable view; its download has `Content-Disposition: attachment` from the S3 host;
  - an SVG attachment downloads as `application/octet-stream`;
  - a 60 MB upload is refused by S3 (the policy condition);
  - an unknown-VAT event → quarantine plus an alarm.
- **Tests:** ingest integration tests with fixtures; header assertions; the quarantine test.
- **Docs:** "Ricevere fatture" guide skeleton.
- **Deploy impact:** App code and grants. `Artifacts` is untouched. The grants on `FiscalArchive` and the `DataKey` need the owner's approval (deploy rule 4, enforced by the preflight since PR-11).
- **Precondition (PR-11 review):** `Workspace` accepts browser uploads only from `https://<domainName>` (ADR-0021). Before the upload UI ships, redirect the App's `cloudfront.net` host to the domain, or show a clear error there; without a custom domain there is no upload origin at all.
- **Addresses:** SEC-04, SEC-11, API-08.

---

#### PR-43: Manual adapter (the hosted live default): prepared download, mark_sent, receipt import, fiscal original

- **M5** · **Wave** 10 · **Depends on** PR-35, PR-23 · **Deploys** yes (App code; agent-deployable)
- **Goal:** real invoices with no human at the operator (UX-05).
- **Scope:** `packages/providers/src/manual/` and API wiring
  - Seam from PR-14 ([ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs"; amended in PR-14): `FNAME#` is live-only, so sandbox sends use their own file-name guard.
  - `prepare`: the transmitter = the user's CF; a random 5-character file name with the optional prefix character (FISC-11); the prepared artifact; `GET …/transmissions/{n}/file` (presigned) and a ZIP for several invoices;
  - `mark_sent{identificativo_sdi?}` → `submitted` (user-asserted);
  - `POST …/transmissions/{n}/receipts`: import the RC/NS/MC XML (or the F&C download); verify the **`Hash`** against the prepared bytes; on a match, promote the fiscal original to `FiscalArchive` and update status. On a mismatch, ask the user to upload the file they actually sent, then hash it and promote that file instead;
  - the latency allowance is 0;
  - the guided copy with exact F&C labels.
- **Acceptance:**
  - a prepared file validates with the user's CF in `IdTrasmittente`;
  - importing an RC whose `Hash` matches → `delivered`, a fiscal original with retention, `OpenFatture-Artifact: fiscal_original`;
  - a mismatched hash → a clear prompt, and no promotion until resolved;
  - an NS import → `rejected`, with the NS receipt and bytes under `rejected/` (2-year retention);
  - two prepares never produce the same file name (property test over the guard).
- **Tests:** adapter unit tests; API tests with sandbox-generated receipts.
- **Docs:** "Invio guidato da Fatture e Corrispettivi" page (EN/IT).
- **Deploy impact:** App code.
- **Addresses:** UX-05, FISC-05, FISC-11, SEC-10.

---

#### PR-44: Aruba wiring in prod (off by default): secrets, worker integration, env matrix, queue, alarms, read-only binding checks

- **M5** · **Wave** 10 · **Depends on** PR-27, PR-35, PR-34 · **Deploys** yes (App: secrets placeholders, config; **first enablement of `arubaEnabled` needs owner approval**)
- **Goal:** real Aruba capability, safely off until a human loads credentials and approves.
- **Scope:**
  - Seam from PR-14 ([ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs"; amended in PR-14): `PREF#`/`SDIID#` pointers of Aruba transmissions use PR-35's unit-of-work zone; checking an active binding in the send transaction needs mode-specific binding keys or a `mode` attribute first.
  - Secrets: the Premium credentials secret (`openfatture/<stage>/aruba/<env>/premium`) and the callback hash placeholder. Resource policies deny everything except the worker, scheduler and authorizer roles. **No DEMO secret in prod.**
  - Worker:
    - adapter selection by `live_adapter`;
    - the **env-matrix assertion at client construction**;
    - `aruba` usable only if `vat_verification=verified` and the binding is `active`;
    - budget draining with fair share;
    - `scheduled_for` estimates;
    - `includeFile` fiscal-original download at terminal outcomes.
  - Scheduler: outbound reconciliation of open documents; the inbound 2-day rolling sweep per binding; **sweep-lag metric**.
  - Alarms: 429s; tier usage at 70/90%; `accepted` > 24 h; `submitted` > 5 days without RC/MC/NS; account expiry < 90/60/30 days (UX-08); space > 80%; `reconciling` > 0.
  - The tenant ceiling (§4.2.5) is enforced as a soft limit on new Aruba bindings, with an operator override.
  - Optional: `dev` stage context for DEMO (`arubaDemo=true`), documented, not deployed by default.
- **Acceptance:**
  - with `arubaEnabled=false`, nothing contacts Aruba (network spy);
  - constructing a DEMO client in the prod stage throws;
  - a `send` with 500 queued invoices returns `submitting/queued` with increasing `scheduled_for` and no 429 until the 12-day bound, where `429 sdi_deadline_at_risk` carries `retryable: false`;
  - binding verification never uploads (spy).
- **Tests:** worker tests with the mock server; infra tests (no DEMO secret in prod; secret policies).
- **Docs:** operator runbook "Aruba" (EN/IT); hosted-quotas page data.
- **Deploy impact:** App: secrets (empty placeholders), config. **No live traffic** until a human sets the secret and the owner approves the flag.
- **Addresses:** SEC-07, API-06, ARCH-09, UX-08 (Premium-expiry alarm).

---

#### PR-45: Operating basics: weekly exports, restore drill, mailboxes, status page

- **M5** · **Wave** 10 · **Depends on** PR-11, PR-35 · **Deploys** yes (App: scheduler job, IAM; DNS for MX via context → **owner approval**)
- **Goal:** backups we have restored at least once, and addresses people can write to (ROAD-05).
- **Scope:**
  - A weekly `ExportTableToPointInTime` to `Backups` (scheduler job; an alarm on failure).
  - `scripts/restore-drill.ts`: PITR restore to a scratch table, then a consistency check (counts per prefix, a sample of hashes against FiscalArchive), then deletion of the scratch table. A runbook with the evidence template.
  - MX and forwarding for `support@`, `abuse@`, `privacy@` and `security@` via a provider chosen by the owner (context values; SES inbound is not assumed to be available in eu-south-1 [U]); DMARC `rua` set once a mailbox exists.
  - `/status` content workflow (static, operator-updated).
- **Acceptance:** an export object appears weekly; one restore drill is executed and its evidence attached to the PR (or to the first ops issue, if credentials are not available to agents); mail to `security@` reaches the owner, which ends PR-24's open item on the `security.txt` contact.
- **Tests:** infra tests for the schedule and IAM.
- **Docs:** operator runbooks.
- **Deploy impact:** App plus DNS (owner).
- **Addresses:** ROAD-05.

---

#### PR-46: TypeScript SDK and CLI (`ofa`)

- **M2** · **Wave** 11 · **Depends on** PR-36, PR-41 · **Deploys** no (packages built in CI; publishing per D-23)
- **Goal:** first-class developer tooling.
- **Scope:**
  - `packages/sdk` (§2.2): generated types, a hand-written client, `waitFor`, webhooks verify, pagination, retries, the testHelpers guard, decimal helpers, the `companies.activationLink()` helper.
  - `packages/cli`, binary **`ofa`** (D-24): offline `validate`/`parse`/`render`; `login` (file + chmod 600, or an env var); `invoices`, `receive`, `listen`, `trigger`, `clock`, `api`.
  - `examples/node-webhook-receiver`.
- **Acceptance:**
  - the quickstart runs end to end in CI against a local API with the sandbox adapter (create → `send{finalize:true}` → `listen` receives `invoice.delivered`);
  - `ofa validate` on the repo-map probe XMLs exits non-zero with SdI codes;
  - SDK bundle < 30 KB gzip, no runtime dependencies;
  - retries reuse the same idempotency key (test).
- **Tests:** SDK unit tests (retry/idempotency reuse, signature vectors); CLI snapshot tests.
- **Docs:** READMEs (EN); guides in PR-60.
- **Deploy impact:** none.
- **Addresses:** API-10c (`waitFor`), ROAD-03 (CLI name).

---

#### PR-47: Web: cockpit cards and the forfettario dashboard, deadlines, collections

- **M3** · **Wave** 11 · **Depends on** PR-39, PR-40 · **Deploys** yes (web; agent-deployable)
- **Goal:** the forfettario home, asking cockpit questions only when they pay off (UX-01).
- **Scope:**
  - The cockpit cards (§2.1.2) with "Perché?" drawers.
  - The widgets (§2.1.7), each with "Come lo calcoliamo" and the disclaimer; incomplete widgets show their card.
  - The **one-per-company 2027 banner**.
  - `/scadenze` with ICS subscribe.
  - The collections UI and set-aside toasts.
  - The ordinario/società dashboards (VAT summary, ageing).
- **Acceptance:** the dashboard numbers equal the PR-39 golden outputs; no per-invoice 2027 badge exists; axe clean in both locales.
- **Tests:** Playwright for the cards and widgets.
- **Docs:** screenshots for the docs (synthetic data only).
- **Deploy impact:** web.
- **Addresses:** UX-01, FISC-06.

---

#### PR-48: Web: editor v2: products, series, notes, guardrails, reverse calculator, sanitiser preview, pro-forma

- **M3** · **Wave** 11 · **Depends on** PR-37, PR-40, PR-38 · **Deploys** yes (web; agent-deployable)
- **Goal:** the complete editor.
- **Scope:**
  - `/prodotti`; series pickers; credit and debit note flows.
  - The guardrails of §2.1.4, with the adapter latency reason (FISC-10).
  - "Calcola dal totale" (`target_total`); the sanitiser preview.
  - Pro-forma download and email (per the policy).
  - The reopen and void UI with the explanation.
  - PDF preview.
- **Acceptance:** every guardrail is covered by e2e; void is offered only on the highest number; a pro-forma has no number and the heading.
- **Tests:** Playwright.
- **Docs:** in-app copy.
- **Deploy impact:** web.
- **Addresses:** FISC-09 (UI), FISC-10, UX-09.

---

#### PR-49: Self-invoices and the foreign-purchase form (TD17/18/19, beta)

- **M4** · **Wave** 11 · **Depends on** PR-42, PR-37 · **Deploys** yes (App code; agent-deployable)
- **Goal:** the reverse-charge assistant with an input that matches reality (UX-04, API-03).
- **Scope:**
  - `/v1/foreign_purchases` (supplier, country, VAT ID, document number and date, amount, goods or services, optional PDF via presigned POST) → a `/v1/self_invoices` draft, with the `Data` default per case (U-25) and the explanation.
  - `self_invoices` (same lifecycle and actions as invoices; series `AF`; `supplier_details`; `revenue_effect` 0).
  - Advisories: the €5,000 not-relevant exemption; U-08 and U-21 calendar items.
  - "Prepara integrazione" from a received foreign SdI invoice. The N6.x trigger is **not** implemented (TD16 is v1.1).
- **Acceptance:**
  - an Irish SaaS €49 service form → a TD17 draft passing L0/L1 with cessionario = the company, P.IVA present, supplier IdPaese ≠ IT, Data = receipt date, VAT 22%;
  - a non-relevant €300 purchase → "non serve inviare" with the source;
  - self-invoices are excluded from invoice lists and revenue summaries.
- **Tests:** golden TD17/18/19; API tests.
- **Docs:** "Acquisti dall'estero" guide skeleton.
- **Deploy impact:** App code.
- **Addresses:** UX-04, API-03, FISC-07.

---

#### PR-50: Live activation, readiness, platform activation links, offboarding API

- **M5** · **Wave** 11 · **Depends on** PR-34, PR-43 · **Deploys** yes (App code; agent-deployable; live flows behind `live.enabled` until the owner flips it, which is an **owner-approved** config change)
- **Goal:** the gate between test and real, for direct users and platforms (API-01, SEC-01, UX-08).
- **Scope:**
  - Seam from PR-14 ([ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs"; amended in PR-14): checking an active binding in the activation transaction needs mode-specific binding keys or a `mode` attribute first; the activation-link gate reads `platform_pilot`, which an operator sets: keep it outside the `ACC#` `PROFILE` (the account item has no field guard, and the company's refuses API keys only), or PR-25 or this PR adds a guard only an operator capability or a system actor passes.
  - `POST /v1/live_activation` (§4.8): adapter choice, mandate texts per route (IT/EN, versioned), the typed VAT, an email OTP; `manual` without verification; `aruba` requires `verified` plus an active binding.
  - `GET /v1/company/readiness`: checklist items with state and detector, including "confermato da te" vs "verificato" (UX-10).
  - `POST /v1/companies/{id}/activation_links` and the hosted activation page API: single-use, 7 days, bound; it allows sign-up without an invite code through a signed token checked by the pre-sign-up trigger; the representative becomes owner; audited. While the sign-up gate is closed, only accounts flagged `platform_pilot` by an operator can create links, each within the cap on outstanding links (§2.1.1).
  - `POST /v1/offboarding` (export job, AdE attestation, unbind; the Route A removal guard with 30 days and two reminders).
- **Acceptance:**
  - activation with `manual` succeeds for an unverified company;
  - activation with `aruba` for an unverified company → 403 with the missing items;
  - an activation link used twice → 410;
  - an activation-link sign-up bypasses the invite gate, but a plain sign-up does not;
  - with the gate closed, an unflagged account cannot create a link (403), a flagged account cannot exceed its cap of outstanding links, and the trigger rejects a link token from an unflagged account;
  - the offboarding unbind is refused before the attestation.
- **Tests:** API tests; trigger tests for the link token.
- **Docs:** platform quickstart skeleton.
- **Deploy impact:** App code.
- **Addresses:** API-01 (4, 5), SEC-01, UX-08, UX-10.

---

#### PR-51: Aruba push callbacks (REST API → S3), ingest wiring, hooks.openfatture.com

- **M5** · **Wave** 11 · **Depends on** PR-44, PR-42 · **Deploys** yes (**Data additive: `ProviderInbox`; owner approval**; App: REST API, authorizer, S3 integration role, certificate, domain, DNS → owner approval)
- **Goal:** near-real-time outcomes and received invoices from Aruba.
- **Scope:** infra `hooks.ts` and `apps/api/src/handlers/aruba-authorizer.ts` per §4.2.6
  - the resource-policy IP allowlist;
  - methods `createInvoice`, `createNotification`, `updateInvoiceStatus` and `updateUsage` under **`/aruba/prod/` only** in prod;
  - an S3 integration with an exact key template and SSE-KMS;
  - ProviderInbox in Data with `eventBridgeEnabled: true` and a 90-day expiry; **an EventBridge rule in the App stack** targets ingest (no Data→App cycle);
  - `packages/providers/src/aruba/webhook.ts` (`parseWebhook` → `ProviderEvent`s; confirmation fetch);
  - `updateUsage` → usage metrics;
  - the operator runbook to configure the Aruba panel (OTP; endpoint base URL; "Test callback" button).
- **Acceptance:**
  - a replay of the documented callback payloads, including a synthetic 6.5 MB body, lands in S3 and produces events;
  - a non-allowlisted IP → 403; a wrong key → 401; a simulated S3 failure → 500;
  - a duplicate callback → a single event;
  - an unknown VAT → quarantine plus an alarm;
  - no `/aruba/demo/` route exists in the prod synth.
- **Tests:** integration test with a local harness; authorizer unit tests; infra tests (resource policy, payload limit, mapping, no demo route).
- **Docs:** operator runbook (EN/IT).
- **Deploy impact:** Data additive bucket plus export; App new resources; DNS. Owner approval.
- **Addresses:** SEC-07.

---

#### PR-52: Self-host distribution: Docker, SQLite KV, OIDC auth with a bootstrap token, first-run wizard

- **M6** · **Wave** 11 · **Depends on** PR-14, PR-35, PR-42 · **Deploys** no (a Docker image built in CI; the hosted stack is untouched)
- **Goal:** one supported self-host flavour for a forfettario or integrator on a small VPS (ARCH-06).
- **Scope:**
  - `apps/api/src/server.ts` production mode (static web + docs + `/v1`), single company, single account.
  - `SqliteKV` in `packages/storage` (one table shaped like the Ledger, with GSI emulation by two extra indexed columns), passing **the same contract suite**.
  - A file artifact store with the same prefixes and lifecycle sweeps; an in-process stream emulation (an outbox table polled by the router loop); the scheduler loop.
  - **Auth:** OIDC only (any compliant provider; the docs give two worked examples), plus a **bootstrap token** printed once at first start that unlocks `/setup` to bind the first OIDC subject as owner. API keys as in hosted. **No home-made password system.**
  - `Dockerfile` (distroless, non-root, read-only root fs) and `docker-compose.yml` (volume, healthcheck, backup hint).
  - The first-run wizard: health, OIDC test, company (Path F/O/S), adapter (`sandbox`, `manual`; `pec` in PR-56), AdE checklist.
  - The CDK `multiTenant=false` path is **marked unsupported** in the docs (code kept, not re-verified).
- **Acceptance:**
  - `docker compose up` → bootstrap token → OIDC → wizard → forfettario profile → sandbox invoice delivered → a manual export that validates → import of a received p7m works;
  - the SQLite contract suite passes;
  - the container runs as non-root with a read-only root fs;
  - backup and restore (copy the DB plus the artifacts dir) are documented and tested.
- **Tests:** contract suite on SQLite; a compose smoke test in CI.
- **Docs:** cross-link to PR-61.
- **Deploy impact:** none on AWS.
- **Addresses:** ARCH-06, UX-06 (base).

---

#### PR-53: Local MCP server

- **M2** · **Wave** 12 · **Depends on** PR-46 · **Deploys** no
- **Goal:** safe agent access to OpenFatture.
- **Scope:** `packages/mcp`
  - a stdio server on `@modelcontextprotocol/sdk` (pinned 1.32.x);
  - the tools listed in §2.2;
  - test keys by default;
  - fiscal tools annotated `destructiveHint`;
  - untrusted-text wrapping;
  - `explain_sdi_rejection` from the rule catalogue.
- **Acceptance:** `send_invoice` with an agent key returns `approval_required`; the tool schemas are stable (snapshot); supplier text never appears in tool descriptions.
- **Tests:** an MCP tool-schema test; an injection fixture.
- **Docs:** README; guide in PR-60.
- **Deploy impact:** none.

---

#### PR-54: Web: received inbox, readable view, foreign-purchase form

- **M4** · **Wave** 12 · **Depends on** PR-42, PR-49, PR-40 · **Deploys** yes (web; agent-deployable)
- **Goal:** the passive cycle in the UI.
- **Scope:**
  - `/ricevute` (triage tabs, the readable view rendered from the parsed model, downloads via presigned links, payments, category, note, forward to the accountant).
  - "Registra acquisto dall'estero" as the primary entry for foreign suppliers.
  - "Importa da F&C" (ZIP/XML upload with progress).
  - The withholding-on-parcel note.
- **Acceptance:**
  - the script-in-XML fixture shows as text, with no script execution (a CSP report listener sees nothing);
  - the foreign-purchase flow produces the TD17 draft;
  - axe clean.
- **Tests:** Playwright for the inbox and the form.
- **Docs:** screenshots (synthetic).
- **Deploy impact:** web.
- **Addresses:** SEC-04, UX-04.

---

#### PR-55: Web: activation checklist, live activation, AdE guided steps, offboarding checklist, rejection catalogue, onboarding tour

- **M5** · **Wave** 12 · **Depends on** PR-50, PR-40 · **Deploys** yes (web; agent-deployable)
- **Goal:** the honest end of onboarding, and a clean way out.
- **Scope:**
  - The persistent **activation checklist** (§2.1.3): manual as the default route; Aruba "su richiesta" with the tracker (requested → verification → operator → consent → active); the KRRH6B9 step with copy button, QR, exact labels, the **order guard** and "confermato da te / verificato"; the AdE conservation step; the Delega Unica warning; the SRL prerequisites.
  - The live activation UI with the route's mandate.
  - The global test/live switch with an unmistakable visual mode.
  - The rejection catalogue UI.
  - The **offboarding checklist** (§2.1.9).
  - The optional 5-step tour.
  - The hosted activation-link page for platform end-companies.
- **Acceptance:**
  - each status renders the correct IT/EN copy;
  - the KRRH6B9 step is hidden until the binding is active;
  - "Fatto" shows "confermato da te" with no timer nag;
  - live activation requires the typed P.IVA and the OTP;
  - axe clean, **with a manual screen-reader pass**.
- **Tests:** Playwright end to end in sandbox: sign-up (mocked) → onboarding → invoice → send → delivered → checklist; the activation-link flow.
- **Docs:** checklist deep links point to `/docs/it/agenzia-entrate/...`.
- **Deploy impact:** web.
- **Addresses:** UX-05, UX-08, UX-10, UX-11, API-01.

---

#### PR-56: PEC adapter (self-host)

- **M6** · **Wave** 12 · **Depends on** PR-52, PR-23, PR-43 · **Deploys** no (self-host image)
- **Goal:** zero-cost automatic transmission for self-hosters (UX-06).
- **Scope:** `packages/providers/src/pec/`
  - SMTP send (TLS) of the prepared file as an attachment: the first message to `sdi01@pec.fatturapa.it`; SdI's first reply sets the address for later sends, which is stored [V: R:ade-setup §8];
  - ≤ 30 MB per message;
  - IMAP polling (IDLE where supported) for SdI receipts (MessaggiTypes) and inbound invoices with MT metadata; `TentativiInvio` handling (a copy when > 1; an anomaly when it repeats);
  - processed messages are moved to an archive folder (optionally deleted after an archive confirmation), per AdE advice;
  - mailbox-quota monitoring;
  - credentials in the self-host secret store (env or file; never logged);
  - the latency allowance is 1 day.
  - A local PEC simulator (SMTP/IMAP test containers) for CI.
- **Acceptance:**
  - against the simulator: the first send goes to `sdi01`, and the second goes to the address returned by the simulated first reply;
  - an RC with a matching `Hash` → `delivered` and the fiscal original promoted;
  - an inbound invoice with MT arrives in the inbox; a redelivery with `TentativiInvio=2` dedupes;
  - a full-mailbox simulation raises a warning.
- **Tests:** adapter tests with test containers.
- **Docs:** self-host PEC section (PR-61).
- **Deploy impact:** none on AWS.
- **Addresses:** UX-06.

---

#### PR-57: Legacy `/api` retirement and the public demo on the shared core

- **M6** · **Wave** 12 · **Depends on** PR-40, PR-48 · **Deploys** yes (web + App: removes the legacy HTTP API routes and authorizer; agent-deployable, since this is route deletion in App only)
- **Goal:** one implementation.
- **Scope:**
  - Removal: `apps/api` legacy `/api/*` routes, `TenantState`, `LocalStore` auto-seed, `xml.ts`, `apps/web/src/demo.ts` and `demo-xml.ts`; the legacy HTTP API and its JWT authorizer.
  - The public demo runs `@openfatture/domain` + `@openfatture/fatturapa` + `MemoryKV` + the sandbox adapter in the browser (zero network calls preserved).
  - CSP drops the `execute-api` origin; OPS-D cleanup of legacy `cloudfront.net` origins in callbacks and CORS.
- **Acceptance:** the demo makes zero API calls (the existing test is kept); no code path references `TENANT#`; the `cdk diff` shows only route, API and authorizer removals and the web deployment; no export is affected.
- **Tests:** Playwright for the demo; the zero-network test; a dead-code check.
- **Docs:** none.
- **Deploy impact:** App (deletions, in place) and web.

---

#### PR-58: Aruba bindings workflow: Route A and B, operator actions, customer tracker, cedente-removal guard

- **M5** · **Wave** 13 · **Depends on** PR-51, PR-55 · **Deploys** yes (App + web; agent-deployable; using it in prod depends on the human answers)
- **Goal:** turn a verified company into an active Aruba binding with a visible, timed process (UX-05, SEC-01).
- **Scope:**
  - Seam from PR-14 ([ADR-0006](adr/0006-single-table-key-design.md) "Seams left to later PRs"; amended in PR-14): a live unit can queue a test-stamped `VERIF#` or `BINDING#` on `OPSQ#`, so the operator task queue skips or flags items stamped `test`, with a test.
  - `provider_bindings` (request, status, actions).
  - Route A: the operator task with the **verified contact** prefilled and read-only; the customer consent step; multicedenti polling.
  - Route B: guided steps with deep links for the customer; detection by a read call; on success, `vat_verification` = `verified` (`aruba_delegation`).
  - Turnaround metrics and the 3-business-day alarm.
  - The cedente-removal guard (offboarding attestation or 30 days plus two reminders).
  - The tenant-ceiling soft limit surfaced to the operator.
- **Acceptance:**
  - a Route A request for an unverified company never reaches the operator queue;
  - a Route B success verifies the company;
  - removal before the attestation is blocked;
  - all of it is exercised end to end against the mock server, and against DEMO in the dev stage when available.
- **Tests:** API and web tests with the mock server.
- **Docs:** operator runbook complete; user guide "Invio automatico tramite Aruba".
- **Deploy impact:** App and web.
- **Addresses:** SEC-01, UX-05, UX-08.

---

#### PR-59: Documentation content EN/IT: user guides, hosted go-live walkthrough, legal and in-app copy

- **M6** · **Wave** 13 · **Depends on** PR-12, PR-55, PR-47 · **Deploys** yes (docs assets; agent-deployable)
- **Goal:** the end-user docs the mission requires, in both languages.
- **Scope:** §6 items 2, 3, 4 and 7:
  - the forfettario guide (including EU clients, foreign purchases, pro-forma, the €100k stop);
  - the company guide (reopen and void, studi associati, withholding);
  - the **hosted go-live walkthrough** (the manual path first, then Aruba; persona-split; exact labels);
  - the legal pages' companion explanations;
  - the full Italian `roadmap.it.md`.

  Every fiscal statement carries `sources` and `last_reviewed` frontmatter and a confidence badge. Labels marked "verifica dopo l'accesso" are tracked.
- **Acceptance:** parity CI shows no `translation_pending` in these sections; the link check is clean; a native-speaker read of the IT copy is recorded (human checkbox); Lighthouse accessibility ≥ 95.
- **Tests:** parity and link checks.
- **Docs:** this is documentation.
- **Deploy impact:** web bucket `docs/` prefix.

---

#### PR-60: Documentation content EN/IT: developer docs, API reference, quickstarts and agent prompts

- **M6** · **Wave** 13 · **Depends on** PR-12, PR-46, PR-53 · **Deploys** yes (docs assets; agent-deployable)
- **Goal:** a developer finishes the quickstart using only `/docs/en`.
- **Scope:** §6 item 1:
  - quickstarts (developer, **platform**, forfettario, SRL), each with an agent-prompt version;
  - webhooks; sandbox (magic codes, magic identifiers, `test_scenario`, clock); idempotency; errors and the SdI rejection pages (generated, with the sandbox value that reproduces each);
  - the API reference (Scalar static, try-it disabled); SDK, CLI `ofa`, MCP;
  - **hosted quotas** (budgets, ceiling, queue);
  - migration (file-based).
  - A snippet runner executes every snippet against a local sandbox API in CI.
- **Acceptance:** every snippet runs; a timed dry run by someone outside the team completes the developer quickstart in ≤ 10 minutes (human check); zero CSP violations.
- **Tests:** the docs snippet runner.
- **Docs:** this is documentation.
- **Deploy impact:** web bucket `docs/` prefix.

---

#### PR-61: Documentation content EN/IT: self-hosting and the complete AdE walkthrough for self-hosters

- **M6** · **Wave** 13 · **Depends on** PR-12, PR-52, PR-56 · **Deploys** yes (docs assets; agent-deployable)
- **Goal:** a self-hoster can go from nothing to a PEC-sent invoice with every AdE step explained (mission requirement).
- **Scope:** §6 item 5:
  - install, OIDC, backups, upgrades;
  - **PEC route** step by step: getting a PEC, configuration, the first send to `sdi01`, registering the PEC as indirizzo telematico in F&C with exact labels, mailbox hygiene;
  - the manual route;
  - B1/B2 previews;
  - the **common AdE steps** (opening a P.IVA, SPID/CIE, the F&C profile, indirizzo telematico, QR code, conservation with backdating, Delega Unica, bollo payment, receipt monitoring), persona-split per [R:ade-setup §12];
  - the operator runbooks for self-host (restore, upgrades, certificate renewal if behind a reverse proxy).
- **Acceptance:** parity clean; a dry run by a technical tester following only the docs reaches a sandbox invoice and a PEC-simulator send (human check recorded).
- **Tests:** parity and link checks; the compose snippet runner.
- **Docs:** this is documentation.
- **Deploy impact:** web bucket `docs/` prefix.
- **Addresses:** UX-06.

### 8.3 Post-v1 operational and backlog items (not counted in the 61)

- **OPS-A** (January 2027): rule pack `IT/2027` after the Legge di Bilancio 2027 is published in the GU (thresholds, employment cap) and after any AdE guidance on diciture (U-01). Remove the [P]/[U] flags accordingly.
- **OPS-B:** remove the legacy Cognito export, then delete the empty legacy pool manually (owner).
- **OPS-C:** the SdI pin rotation deploy with the real fingerprint (PR-06 mechanics).
- **OPS-D:** cleanup of `TENANT#` remnants and the legacy `cloudfront.net` origins (folded into PR-57).
- **OPS-E:** add `LICENSE` files and package `license` fields per D-22, enable branch protection, and register the `of_` secret-scanning pattern when the repo goes public.
- **OPS-F:** open the sign-up gate (Identity context `signupGate=open`) once its three conditions hold (§2.1.1). Owner-approved.
- **OPS-G:** if Aruba answers Q-4 (0034 semantics), a config change enabling automatic same-bytes resubmission inside the confirmed window.
- **BL-01** (from PR-17): a business-activity forfettario's invoices to EU businesses. A per-line goods/services input, then the services path (U-05, U-20, VIES and Intrastat, as for a professional) and the goods path (art. 41 c. 2-bis DL 331/1993 annotation, no VIES or Intrastat [V: R:forfettario §7.5]). Until then `derive()` refuses them with `derivation.feature_pending` (`rf19_eu_b2b_business`, `planned_in: 'BL-01'`).
- **BL-02** (from PR-17): RF01 VAT defaults toward a business abroad. Services: N2.1 with the art. 7-ter DPR 633/1972 reference and the `INVCONT` tag for EU businesses [V: R:fatturapa-sdi-rules §4.2, §4.5]; goods: N3.2 for an intra-EU supply (art. 41 DL 331/1993) and N3.1 for an export. It needs the same goods/services input as BL-01, and a commercialista review. Until then a line with no VAT toward a `foreign_business` is `derivation.feature_pending` (`rf01_foreign_business_vat`, `planned_in: 'BL-02'`); an explicit VAT is derived.
- **v1.1 candidates:**
  - `sdi-direct` SdIRiceviFile client; own-credentials Aruba for self-host;
  - PA (FPA12: IPA lookup, CIG/CUP, split payment, EC outcomes);
  - TD16 with the N6.x trigger; TD02/TD06;
  - RF02 minimi issuing (after research);
  - hosted PEC transport (after a security review);
  - SPID/CIE verification via an OIDC aggregator;
  - zero-signup `POST /v1/sandboxes`;
  - embeddable elements and component sessions;
  - a remote MCP with an OAuth front;
  - custom `auth.openfatture.com`, passkeys and a `docs.` subdomain (us-east-1 certificate);
  - STS export for health professionals;
  - quotes and recurring invoices;
  - a Python SDK (`openfatture-sdk`);
  - per-request STS tenant isolation;
  - a status-filter index if pilot-scale FilterExpressions become slow;
  - a second hosted intermediary adapter, if Aruba's provisioning remains human-only (Q-1).

---

## 9. Risks, open questions, decisions

### 9.1 Decisions (rationale), recorded as ADRs in PR-01

Each decision D-NN is recorded as `docs/adr/00NN-*.md`; see the [ADR index](adr/README.md).

| ID | Decision | Rationale |
| --- | --- | --- |
| D-01 | **Stay in the current AWS account for build and the invite-only pilot. The owner decides on a dedicated member account before the sign-up gate opens** (OPS-F). If prod moves later, users move with a Cognito user-migration trigger | The account is the org management account and is shared [R:aws-live-state R8]. Moving costs little now (0 users, 0 items), but account creation and org changes are outside agent authority. Every design element is account-portable: context profile, no hard-coded ARNs. With an invite-only pool the migration touches a handful of users (ROAD-01) |
| D-02 | Hosted live transports: **`manual` (default, immediate) and `aruba` (on request, after verification)**. The operator's SdI channel stays TEST | Manual needs no human at the operator and transmits under the user's own SPID (UX-05). Aruba is the mission's hosted provider. One WS channel per P.IVA; the accredited channel belongs to the operator's own company [R:ade-setup §10.6.10] |
| D-03 | Support **both** Aruba Route A (managed cedente) and Route B (delega). Both need `vat_verification=verified`; Route B's delega is itself proof. The default for third parties is **pending legal review** (Q-9) | Route A centralises data ownership with the Premium holder and deletes within 7 days on removal [V]. Route B is cleaner but more friction |
| D-04 | **Recreate the Cognito pool** (`UsersV2`) in a new **Identity stack** (Data → Identity → App), with SES verified one deploy earlier and no `ALLOW_REFRESH_TOKEN_AUTH` | Immutable bad settings with 0 users [V]; avoids the cross-stack cycle, the SES ordering failure and the invalid flag pair (ARCH-01) |
| D-05 | Stripe-style **test/live partitions per company**, test **sealed from the real world** (no email to non-members, watermarks, a separate profile), live **gated by explicit activation** | No accidental fiscal acts and no phishing vector (SEC-02) |
| D-06 | Single-table design in the **existing** `Ledger`. Keys derived from the **access-pattern table** (§4.5); GSI1 (`ALL`; Amended in PR-18: projection `ALL` by orchestrator decision, reversible until the Data deploy) for lists; sparse GSI2 (`KEYS_ONLY`) for global work queues; **uniqueness by guard items**, never by a GSI | Additive-only on a retained table; one GSI per deploy [V]; GSIs are eventually consistent (ARCH-02) |
| D-07 | **No NAT/EIP.** Aruba limits are enforced globally by a DynamoDB budget scheduler; `send` always queues; **stated tenant ceiling** on Tier 0: ≤ 50 Aruba bindings and ≤ 8,000 Aruba invoices per year, upgrade trigger at 70% | Strictly conservative versus per-IP limits; saves $35–45/month; revisit if Aruba requires allowlisting (ARCH-09, API-06) |
| D-08 | Aruba callbacks via **REST API → S3 direct integration**, prod path only in prod | Avoids Lambda's 6 MB limit and Fargate cost; durable storage before the ACK |
| D-09 | Keep the SdI TEST stack; add `desiredCount` control; scale down outside test windows after the rotation (owner approval for any teardown) | About $47/month idle; the stack is deliberately protected |
| D-10 | Docs at **`openfatture.com/docs`**, in their own CloudFront behaviour with a **hash-based CSP**. API at **`api.openfatture.com`** on a **regional REST API** | No us-east-1 bootstrap needed; Starlight's inline scripts allowed by hash only (ARCH-07); WAF attaches to REST APIs, not HTTP APIs (SEC-05) |
| D-11 | Merge gating is **procedural** (CI green + adversarial review) while the repo is private on the current plan; **branch protection on the day the repo goes public** | [R:repo-map §1]; branch protection is free for public repositories (ROAD-03) |
| D-12 | **No FIC API usage**; file-based migration only; FIC proxy removed | AUP §6 plus the token leak [R:fattureincloud-api §13] |
| D-13 | Money as **decimal strings only** in the API, BigInt micro-units internally; negative unit prices allowed with half-away-from-zero rounding; generation with zero tolerance | Matches SdI algorithms; one schema per field; stable idempotency fingerprints (API-05) |
| D-14 | Rule packs as versioned code data with sources and confidence; fiscal parameters never hard-coded in handlers | At least 6 parameter changes in 18 months [R:forfettario intro] |
| D-15 | A **four-card fork** (F, O, S, Developer), with "professionista o impresa?" inside F and O and an extended legal-form list in S; the API contract is identical across segments | The ordinario middle exists; collapsing it into SRL mis-configures withholding [R:ux-benchmark §7.4]; developers need a sandbox without a fiscal identity (UX-02, UX-03) |
| D-16 | PA sending, a remote MCP, hosted PEC, own-Aruba and `sdi-direct` for self-host, TD16, and RF02 issuing are **v1.1** | Not researched deeply enough (PA, RF02); security review needed (hosted PEC); auth unverified (MCP) |
| D-17 | An **account layer above companies**, `POST /v1/companies`, **account keys plus `OpenFatture-Company`**, and hosted **activation links** for platform end-companies | The headline "drop-in for any Italian SaaS" use case; retrofitting key ownership later would break clients (API-01) |
| D-18 | **Proof of P.IVA control** (`vat_verification`) gates Aruba bindings, automated live transmission, third-party email and inbound routing; methods `aruba_delegation`, `pec_challenge`, `operator_kyc` (pilot), SPID later | SdI does not authenticate the cedente; the intermediary is the control (SEC-01) |
| D-19 | Sign-up stays **invite-only** until onboarding, legal pages with a named controller and D-01 exist | GDPR and the cost of later account migration (ROAD-01) |
| D-20 | **Session token handler**: an HttpOnly, SameSite=Strict, encrypted refresh-token cookie on `api.openfatture.com`, with a CSRF header and an Origin check; access tokens in memory | "In memory" alone logs users out on every reload (UX-07) |
| D-21 | Storage classes: `Workspace` (unlocked, lifecycle), `FiscalArchive` (Object Lock, **only live fiscal originals and receipts at the terminal SdI outcome**, audit 11 years), `Backups` (90-day expiry), `ProviderInbox` (90 days); `Artifacts` untouched | Avoids locking test, unsent and rejected documents and backups for 11 years; makes erasure promises true (SEC-10, SEC-11) |
| D-22 | **Licence (proposed, owner decision before the repo goes public):** Apache-2.0 for the embeddable libraries (`domain`, `fatturapa`, `providers`, `storage`, `sdk`, `cli`, `mcp`); AGPL-3.0-or-later for the server, web app, workers, gateway and infra. **Repo goes public (proposed)** after M1 is deployed and a security review of M1 passes | Integrators can embed the libraries; hosted forks must share server changes (ROAD-03) |
| D-23 | npm scope `@openfatture`: the owner registers the npm organisation; **only the owner publishes**, with npm provenance from CI; nothing is published before D-22 | Supply chain and ownership (ROAD-03, SEC-12) |
| D-24 | CLI binary **`ofa`** (working name); the product-name collision with the PyPI "openfatture" project is an owner/legal decision (R-10) | `openfatture` is already a command installed by another project [R:dx-benchmark §0.7] |
| D-25 | **Pricing:** "free during the pilot, no card" on the sign-up page; the Aruba per-cedente cost (€15 + IVA/year) is borne by the operator during the pilot (**proposed; owner confirms**) | Sign-up must not show an undefined price (ROAD-03) |
| D-26 | **Self-host v1:** Docker only; OIDC auth plus a bootstrap token; `sandbox`, `manual` and **`pec`** adapters; the KV port shared with hosted | One flavour, no home-made password system, a zero-cost automatic route for forfettari (ARCH-06, UX-06) |

### 9.2 Risks

| # | Risk | Likelihood / impact | Mitigation |
| --- | --- | --- | --- |
| R-01 | The SdI TEST pin expires 2026-12-05 before a replacement arrives | High / low (TEST only, no production data) | PR-06 overlap support; the human obtains the kit; otherwise accept downtime and scale to 0 |
| R-02 | The Aruba commercial model disallows SaaS resale to unrelated third parties, or a natural person under a company Premium | Medium / high | The manual route works regardless; the binding model supports both routes; ask early (Q-1); fallback: a second intermediary (v1.1) |
| R-03 | The operator's Premium is on **Tier 0** (60/h, 10k/year) | Medium / medium | The queue; fair share; alarms at 70/90% annual; the stated ceiling; upgrade path |
| R-04 | Aruba does not accept XSD 1.2.4 on 2027-01-11 | Low / low | We never emit RF21; the output is valid under both; capability gate |
| R-05 | Fiscal defaults wrong in a [U] area | Medium / medium | §3.9 register (25 items); warnings; commercialista review before live; rule-pack PRs |
| R-06 | DDL Bilancio 2027 changes thresholds late in December | High / medium | Dual-threshold engine; OPS-A in January; banner |
| R-07 | The Identity swap fails mid-deploy | Low / medium | The Identity stack, SES verified first, the cycle test, the preflight allowlist; 0 users makes rollback trivial |
| R-08 | GSI creation rollback leaves a half-built index | Low / low | Single-change deploys; documented manual cleanup |
| R-09 | The WASM XSD validator is too big or slow | Medium / low | It runs in the fatturapa worker (1 GB); lazy load in the browser; the Python oracle stays in CI |
| R-10 | Brand/trademark conflict with the existing PyPI "openfatture" project | Medium / medium | Owner decision; CLI `ofa`; check the trademark; consider a distinct product mark |
| R-11 | Shared org management account: blast radius and audit | Medium / high | D-01 before the gate opens; least-privilege roles; reserved concurrency; audit in FiscalArchive |
| R-12 | Invoices to KRRH6B9 lost if registered before the cedente is active | Medium / high | Order guard in the checklist; ask Aruba (Q-6) |
| R-13 | Scope creep across 61 PRs | High / medium | Milestones with exit criteria; strict PR scopes and size targets; non-goals; M1 first |
| R-14 | Health-professional users send consumer invoices via SdI | Low / high (legal ban) | Profile flag plus a server-side block |
| R-15 | Over-reliance on VIES for Italian pre-fill (outages, sparse data) | High / low | Advisory only; manual fallback copy |
| **R-16** | Impersonation of a P.IVA holder (cartiera patterns) | Medium / high | D-18 verification gate; verified contacts only; no third-party email for unverified companies; the last-line invariant; audit |
| **R-17** | The Aruba operator queue becomes the bottleneck or a single person's job | High / medium | Manual is the default live route; turnaround metrics and alarms; Route B self-service; a second intermediary as v1.1 |
| **R-18** | PEC providers differ in SMTP/IMAP behaviour (self-host) | Medium / low | Configurable settings; a simulator in CI; docs for two providers; the manual fallback |
| **R-19** | Token-handler mistakes (CSRF, cookie scope) | Low / high | A small, reviewed module; header and Origin checks; tests asserting cookie attributes; strict CSP |
| **R-20** | The commercialista sign-off on U-items is delayed | Medium / medium | Conservative defaults; warnings; live activation shows the unconfirmed U-items to the user |
| **R-21** | Manual-route users skip the receipt import, so status stays `submitted` | Medium / low | Reminders after 2 and 5 days; the receipt page deep link; the dashboard counts unconfirmed invoices |

### 9.3 Open questions (owner or human, grouped by whom to ask)

**Aruba / reseller manager:**
1. Route A vs B for unrelated SaaS customers; whether a natural-person forfettario can be a cedente aggiuntivo; a **partner provisioning API**; the Premium tier and price; DEMO credentials (Premium plus a test cedente), their duration, and multicedente/callback support in DEMO.
2. Callback URL composition, the `updateUsage` path, retry intervals, OAuth2 mode details, per-cedente endpoints.
3. Whether the 2-day window applies with `modified*` filters; searching all cedenti without a VAT; 12/min per family or global; whether refresh counts toward auth/min; which downloads count toward 100/day and 50 MB.
4. `errorCode` `""` vs `"0000"`; HTTP statuses; **the 0034 window and whether it is keyed on a content hash** (gates OPS-G); omitting ContattiTrasmittente; whether `ProgressivoInvio` is rewritten; whether `dryRun` counts toward tier or 0034.
5. The 1.2.4 support date; the v1 sunset; the PdD format; conservation continuity after removal.
6. **The fate of invoices arriving at KRRH6B9 for a not-yet-active VAT.**
7. IP allowlisting on Aruba's side (this would reverse D-07).
8. Whether the cedente's consent email can go to a PEC, and whether the operator can use the verified PEC as the cedente contact.

**Legal:**
9. Aruba Route A data ownership for third-party tenants; the DPA chain.
10. **The legal entity operating `openfatture.com`** (controller; terms and privacy). This blocks opening the sign-up gate.
11. FIC AUP §6 confirmation for file-based import, and the brand.
12. The "OpenFatture" name collision.
13. Assess whether the private `operator_kyc` procedure and retention policy meet the service provider’s obligations. Review the notice, the necessity of each item, mitigations against identity misuse and access controls before opening intake.
14. The licence choice (D-22) and contributor terms (DCO or CLA).

**Commercialista** (sign-off of §3.9 before the pilot goes live with automated routes; the manual route shows unconfirmed items to the user):
15. U-01…U-25, especially the 2027 wording (U-01), bollo Natura (U-02), total with `absorb` (U-03), the EU services Natura and annotation (U-05, U-20), rivalsa base (U-19), c.67 on business invoices (U-23), chronology (U-24), the foreign-consumer placeholder (U-22) and the reverse-charge F24 code and frequency (U-08, U-21).

**Owner:**
16. Account placement (D-01), before the gate opens.
17. The SdI TEST stack's future (D-09).
18. The alarm email; the support mailbox provider (ROAD-05).
19. Licence and public-repo timing (D-22); the npm organisation (D-23); the CLI name (D-24); pilot pricing and the per-cedente cost owner (D-25).
20. SPID/CIE verification via an OIDC aggregator (cost, contract) for v1.1.
21. Whether to evaluate a second intermediary with a provisioning API if Q-1 confirms human-only onboarding.
22. Pilot users enter their own ATECO code, social-security scheme and linked companies in the product; these are never written to repo artifacts. The prevalence and controlled-SRL warnings must be read with the commercialista **before** a pilot user invoices any SRL they direct or control.

**AdE (verify after login):**
23. The exact labels and confirmation flow of "Registrazione dell'indirizzo telematico"; the "Trasmissione → Invia il file" and "Monitoraggio delle ricevute" pages (download format of receipts); the Sistema di Accreditamento B2B code menu; the conservation Accordo duration; the AA9/12 quadro B code; the value to enter for Aruba in "Censimento dei canali abituali".
24. Whether a lawful programmatic INI-PEC lookup exists for the `pec_challenge` method [U].

---

## 10. Definition of done for v1

- All 61 PRs merged with CI green and their reviews addressed. Production deployed per each PR's deploy impact, with no replacement of protected resources (preflight logs and owner approvals attached to the PRs).
- **M1 walk-through passed in production** by a pilot forfettario (§7 phase 1). Sandbox depth (§7 phase 2) passed. **The first live invoice delivered through the manual route** (§7 phase 3). Aruba DEMO contract suite green when credentials exist. Aruba live gated only by the human items in §9.3.
- A developer who has never seen the product gets a sandbox key without a fiscal identity and completes the quickstart (sandbox key → `invoice.delivered` webhook) in ≤ 10 minutes, using only `/docs/en`.
- A platform integration (account key → company → activation link → end-company verified → manual or Aruba live) is demonstrated end to end in sandbox, with the hosted human step documented.
- IT/EN parity: UI strings, docs, emails, PDFs.
- WCAG 2.2 AA: axe clean on every route, plus manual screen-reader passes recorded for sign-up, the fork, the editor, send and activation; the keyboard-only first-invoice flow passes; known limitations documented (managed login pages, untagged PDFs).
- Security: the checklist from [R:dx-benchmark §10] plus §5, verified by the adversarial review. Specifically checked:
  - test mode sent no email to non-members;
  - no unverified company reached an Aruba binding;
  - tenant bytes are served only as attachments from S3;
  - the fatturapa worker has no data permissions;
  - no DEMO secret exists in prod.
- The restore drill has been executed once, with evidence.
- The fiscal uncertainty register is published in the docs and visible in the UI.
- The sign-up gate is still **closed** unless its three conditions hold (§2.1.1).

---

## 11. Traceability: mission requirement → plan

| Mission requirement | Where |
| --- | --- |
| API-first drop-in tool for Italian SaaS | §2.2 (platform model), §4.7–4.8, PR-10/25/29/31/35/36/41/46/50 |
| Issuing and receiving, extraordinarily developer- and user-friendly | §2.1.4–2.1.5, §2.2, PR-31/35/40/42/48/49/54 |
| Hosted + self-hosted | §4, PR-43/44/51/58 (hosted), PR-52/56 (self-host) |
| Aruba via reseller, DEMO-first, no credential hunting | §4.2, §2.3 env matrix, PR-27/44/51/58, §4.6 |
| SRL vs forfettario path at sign-up | §2.1.2, PR-08/25/30/32 |
| Forfettario default home (cockpit, estimates, calendar, bollo) | §2.1.7, PR-39/47 |
| A pilot forfettario as test user, without personal data in the repo | §7, §5.6 |
| Docs EN + IT; self-host AdE walkthrough | §6, PR-12/59/60/61 |
| Optional onboarding tour | §6, PR-55 |
| Incremental, reviewable, deployable PRs | §8 |
| Security, usability and API-design review readiness | §5, §2.2, §10, [roadmap-review-response.md](roadmap-review-response.md) |

---

## 12. Primary sources (beyond the research reports)

Retrieved by the research agents on 29–30 Nov 2026. The sha256 of each download is recorded in the internal research reports; PR-13 records it again for every vendored schema in `references/sources.json`.

- FatturaPA format spec v1.5, XSD `Schema_VFPR12_v1.2.4.xsd` (sha256 `0b238434…7b31`), v1.2.3 (sha256 `152944f6…8a8c`): https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/
- SdI specifiche tecniche v1.8.4 and v1.8.5 (20/11/2026, valid 11/01/2027): https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/
- Elenco controlli v2.1: https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf
- AdE Allegato A Specifiche tecniche v1.10: https://www.agenziaentrate.gov.it/portale/specifiche-tecniche-versione-1.10-utilizzabili-dall-11-gennaio-2027
- AdE Allegato A Specifiche tecniche v1.9.1 (in force until 10 January 2027): https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-9-1
- DPR 633/1972 art. 13 (VAT base: the charges the customer bears for a supply): https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art13
- AdE guide "La fattura elettronica e i servizi gratuiti" (Dec 2025): https://www.agenziaentrate.gov.it/portale/documents/d/guest/guida_fattura_elettronica_dicembre_2025
- AdE bollo guide (June 2026): https://www.agenziaentrate.gov.it/portale/documents/d/guest/l-imposta_di_bollo_sulle_fatture_elettronichegiugno2026
- AdE Delega Unica guide (Aug 2026) and provv. 375356/2024, 225394/2025, 321918/2025; provv. 105669/2024 (consultation adhesion abolished); provv. 322727/2026 (online P.IVA)
- Guida Sistema di Accreditamento v2.0: https://www.fatturapa.gov.it/export/documenti/guide/Guida-SA_v2.0.pdf
- L. 190/2014 c.54-89; D.Lgs. 81/2025; L. 199/2025 c.27; D.Lgs. 10/2026 (TU IVA, GU 30/01/2026); D.Lgs. 117/2026 (new TUIR, artt. 232–243, Normattiva ELI 26G00131); Circ. AdE 32/E/2023, 10/E/2016, 9/E/2019; Risposte 428/2022 and 213/2026; Redditi PF 2026 instructions; INPS Circ. 8/2026 and 14/2026; ISTAT ATECO 2025↔2022 table (15 Jul 2026)
- Aruba FE API docs v2 (changelog 2.7.0, 26/11/2026): https://fatturazioneelettronica.aruba.it/apidoc/v2/docs.html; Premium manual v1.23: https://guide.pec.it/fatturazione-elettronica/manuale-account-premium.pdf
- Fatture in Cloud OpenAPI v2.1.8 (MIT) and AUP: https://github.com/fattureincloud/openapi-fattureincloud, https://developers.fattureincloud.it/docs/legal/policy-acceptable-use/
- Standard Webhooks spec; RFC 9457; IETF idempotency-key draft-09 and ratelimit-headers draft-12; MCP spec 2026-07-28; AWS Cognito, API Gateway (REST and HTTP; WAF support), DynamoDB, S3 Object Lock CloudFormation references (URLs in [R:dx-benchmark §12] and [R:aws-live-state §21])
- Reviewer-raised, **not verified** in this research and tracked as [U]: Circ. AdE 14/E/2019 on numbering (U-24); art. 21 c.6-bis DPR 633/72 "inversione contabile" (U-20); the foreign-consumer placeholder convention (U-22)
