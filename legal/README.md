# Legal texts

The privacy notice, the terms of service, the data processing agreement (DPA) and the cookie notice of the hosted service at openfatture.com, in Italian and English (plan §2.1.1, §5.6, PR-24; ADR-0019).

| File | Page | What the user gives |
| --- | --- | --- |
| `privacy.it.md`, `privacy.en.md` | `/privacy` | confirms reading it, at sign-up and after each new version |
| `terms.it.md`, `terms.en.md` | `/termini` | accepts them, and separately approves their onerous clauses (§15, arts. 1341–1342 c.c.), at sign-up and after each new version |
| `dpa.it.md`, `dpa.en.md` | `/dpa` | part of the terms (art. 28 GDPR): accepting the terms accepts it |
| `cookie.it.md`, `cookie.en.md` | `/cookie` | nothing: the site uses only technical cookies and browser storage |

`legal.json` holds, for each document:

- `version`: a date no later than the day the text goes live, `YYYY-MM-DD` (deploy it on that day);
- `reviewed`: whether a lawyer has reviewed it;
- `sha256`: the digest of its two languages and the controller values.

It also holds the `controller` that fills the placeholders `{{controller.name}}`, `{{controller.address}}`, `{{controller.vat_number}}` (11 digits), `{{controller.email}}` and `{{controller.dpo}}`. A value is one string, or `{"it": …, "en": …}` when it differs by language.

## Status: drafts

Every text is a draft awaiting legal review. The controller is not decided yet (roadmap §9.3 Q-10), so every placeholder is empty. The pages say so: each one shows a draft banner, and a visible marker wherever a controller value is missing. The Markdown never says "draft" and carries no version date or number of its own (a test refuses both). The page shows the banner while `reviewed` is false, and takes the version from `legal.json`.

Review is recorded per document by setting `reviewed` to `true` in a pull request that a human approves.

## Open points for the legal review

**Privacy notice:**

- the retention of acceptance records: the life of the account plus 10 years, art. 2946 c.c.;
- legitimate-interest assessments for each art. 6(1)(f) purpose;
- transfers: the AWS SCCs, and whether to rely on the EU–US Data Privacy Framework too;
- Aruba PEC as sub-processor once that route is enabled;
- whether a DPO must be designated;
- the retention of the company profile after closure, of security events and of messages to the contact address (worded neutrally);
- audit records kept 11 years: proportionality, and whether to list a processing that does not exist yet;
- the legal basis for keeping the fiscal originals after closure (art. 6(1)(b), as a commitment of the terms that survives closure);
- consistency between the notice and the DPA.

**Terms:**

- the forum;
- the liability heads;
- whether the clauses in §15 need the specific approval of arts. 1341–1342 c.c., and whether a separate click satisfies it;
- the notice period at the end of the pilot;
- use by consumers;
- what applies to a user who neither accepts a new version nor closes the account;
- how a closed account obtains copies of the fiscal originals kept for it (the sign-in user is deleted at closure);
- commitments the drafts make without a fact behind them yet: notice of changes, maintenance announcements, export during a suspension, liability for invited members, and that the Italian text prevails;
- how the terms of the hosted service describe the [AGPLv3 software license](../LICENSE) ([D-22](../docs/adr/0022-licence-and-publication.md)).

**DPA:**

- the notice period and channel for sub-processor changes;
- a fixed deadline for breach notification;
- audits;
- whether the security measures are adequate before go-live (audit trails and operator 2FA are still being built and are not claimed);
- the different written instruction on fiscal originals at closure (§11);
- the sub-processor contracts: the AWS GDPR DPA, and the Aruba contract before that route is enabled;
- confidentiality undertakings of the administrators once the entity exists;
- liability aligned with the terms (art. 1229 c.c., art. 82 GDPR, arts. 1341–1342 c.c.);
- the clauses added to the usual art. 28 content: accepted with the terms, the DPA prevails, measures may change without lowering protection, requests forwarded, team and webhook actions as instructions, extra instructions, objections on data-protection grounds.

**Cookie notice:**

- the names and durations of Amazon Cognito's sign-in cookies;
- whether those cookies count as the controller's technical cookies;
- whether `openfatture.signed-in` and `openfatture.session-ended`, which serve the session without being credentials, count as strictly necessary.

**Retention of fiscal originals.** At least 10 years under art. 2220 c.c. and art. 39 d.P.R. 633/1972 (which refers to art. 22 d.P.R. 600/1973), with an 11-year lock, then a scheduled deletion. Only the 10-year term is flagged unverified in roadmap §5.6. Deletion before the end of the period is a drafting choice for the lawyer: on the user's written request (terms §11.4; art. 17 GDPR where the data is personal, otherwise a commitment of the terms) or the customer's written instruction (DPA §11, art. 28(3)(g) GDPR), through the break-glass erasure (roadmap §5.6, amended in PR-24); the texts recommend exporting first but do not require it.

## Changing a text

1. Edit both languages in the same pull request. They must keep the same sections, lists, tables, placeholders and links (`apps/web/test/legal.test.ts` compares them).
2. Give the document a new `version`, later than the published one and no later than the day it goes live, and its new `sha256`. `infra/test/legal.test.ts` fails until the digest matches and prints the value to use.
   - CI fails when a change keeps a version already on `main`, moves a version back, or changes the DPA without a later terms version (`npm run legal:versions`, on pull requests and on pushes to `main`).
   - The production deploy refuses a version dated after the deploy day (`futureLegalVersions`). A sign-up cannot declare such a version either.
   - Deploy a new version on its date. The trigger refuses only future dates, so a sign-up between a version's date and its deploy may already declare it, and that record counts once the version is live.
   - Naming the controller changes every text, so every document gets a new version.
   - Publish at most one version of a document per day.
3. A new version of the terms or the privacy notice makes `GET /v1/me/consents` report `action_required`, and the user gives their acceptance again (`POST /v1/me/consents`). The approval of the onerous clauses follows the terms version.
4. The DPA is part of the terms. A new DPA version needs a new terms version too: CI refuses a DPA change without one, and the open-gate check refuses a DPA newer than the terms.
5. A new text deploys with the web app and the API (the App stack); the Identity stack is not involved.

Older versions remain in the git history, where each one is identified by its version and digest.

The pages render a small Markdown subset and nothing else:

- `#` to `###` headings, with one `#` title, first;
- paragraphs;
- one-level `-` and `1.` lists, followed by a blank line;
- pipe tables, followed by a blank line;
- `**bold**`;
- links to site paths, `https:` or `mailto:`;
- the placeholders.

The web tests refuse any other construct (`apps/web/src/features/legal/markdown-check.ts`), so a page never renders differently from what GitHub shows. The cookie notice must list every key that `apps/web` keeps in the browser, with the storage it lives in, and every cookie that `apps/api` sets, and must name no key or cookie of ours that the code no longer sets; a test checks both directions. A name the app uses without keeping anything (`openfatture.session`: the key in which builds before PR-19 kept the access token, now only deleted at start-up, and the name of a cross-tab lock) is on the test's `NOT_KEPT` list. Since PR-19 the session is the API's `__Host-of_rt` cookie, and the access and ID tokens stay in the page's memory.

## Opening sign-up

`signupGate` stays `invite`. It may become `open` only when every document has `reviewed: true`, every placeholder has a real value and every digest matches. Until then:

- the production profile loader refuses it before any AWS call;
- the Identity stack refuses to synthesize it (`infra/src/legal.ts`).

Changing the gate is an owner-approved Identity deploy in any case ([infra/README.md](../infra/README.md#user-pool-usersv2)). Before opening, also check that nothing still depends on the pilot. The texts' statements about invite codes are conditional ("while sign-up is by invitation"), but `apps/web/public/status.html` describes the invite-only pilot.

## Acceptance records

Each acceptance is a `CONSENT#<sub>` / `<terms|privacy|onerous_clauses>#<version>` item in the Ledger with:

- `accepted_at`;
- `source`;
- for `POST /v1/me/consents`, an HMAC-SHA256 of the client IP address under the App secret `ConsentIpKey` (never the address).

The pre-sign-up trigger records the sign-up acceptances from the `terms_version`, `privacy_version` and `onerous_clauses_version` of `SignUp` `ClientMetadata`. It refuses a sign-up without them, with a version dated after today, or with an onerous-clauses version other than the terms version (`[consent_required]`). A version is recorded once, and the first acceptance is kept.

## In italiano

Questa cartella contiene i testi legali del servizio ospitato su openfatture.com, in italiano e in inglese: l'informativa privacy (`/privacy`), i termini di servizio (`/termini`), l'accordo sul trattamento dei dati (DPA, `/dpa`) e l'informativa sui cookie (`/cookie`). Per ogni documento, `legal.json` indica:

- la versione: una data `AAAA-MM-GG` non successiva al giorno in cui il testo entra in vigore (va pubblicato quel giorno);
- se un legale l'ha rivisto (`reviewed`);
- l'impronta `sha256` dei due testi e dei dati del titolare.

Contiene anche i dati del titolare che sostituiscono i segnaposto `{{controller.*}}`.

- **Stato.** Tutti i testi sono bozze in attesa di revisione legale. Il titolare non è ancora deciso (domanda Q-10 della roadmap), quindi i segnaposto sono vuoti. Le pagine mostrano un avviso di bozza e un segno dove manca un dato del titolare. I punti aperti per la revisione sono elencati sopra.
- **Modificare un testo.**
  - Si modificano le due lingue nella stessa pull request. Si assegnano una nuova versione, successiva a quella pubblicata, e la nuova impronta, che il test stampa.
  - La CI, sulle pull request e sui push su `main`, rifiuta un testo cambiato sotto una versione già su `main`, una versione che torna indietro e un DPA cambiato senza una nuova versione dei termini.
  - Il deploy di produzione rifiuta una versione con data futura. Una nuova versione va pubblicata nel giorno della sua data: una registrazione fatta tra quella data e il deploy può già dichiararla.
  - Si pubblica al massimo una versione al giorno per documento.
  - Un nuovo testo va in produzione con lo stack App, non con lo stack Identity.
  - Indicare il titolare cambia tutti i testi.
  - Una nuova versione dei termini o dell'informativa privacy va accettata di nuovo dagli utenti, e con i termini si approvano di nuovo le clausole vessatorie (artt. 1341–1342 c.c.).
  - Il DPA fa parte dei termini: una sua nuova versione richiede una nuova versione dei termini, e il controllo di apertura rifiuta un DPA più recente dei termini.
- **Aprire la registrazione.** `signupGate` resta `invite`. Diventa `open` solo con tutti i documenti rivisti, il titolare indicato e le impronte aggiornate; altrimenti il profilo di produzione e lo stack Identity lo rifiutano. Il cambio richiede comunque l'approvazione del titolare del progetto. Prima di aprire, aggiornare anche `apps/web/public/status.html`, che descrive la fase pilota su invito.
- **Registri di accettazione.** Ogni accettazione è un elemento `CONSENT#<sub>` con versione, data e ora e, se registrata dall'API, un hash HMAC dell'indirizzo IP (mai l'indirizzo).
  - Alla registrazione lo scrive il trigger di pre-registrazione. Rifiuta una registrazione senza le tre versioni accettate, con una versione successiva a oggi, o con la versione delle clausole vessatorie diversa da quella dei termini (`[consent_required]`).
  - Ogni versione si registra una volta e resta la prima accettazione; il campo `source` indica `sign_up` (registrazione) o `api`.
