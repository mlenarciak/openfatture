# Legal texts

The privacy notice, the terms of service, the data processing agreement (DPA) and the cookie notice of the hosted service at openfatture.com, in Italian and English (plan §2.1.1, §5.6, PR-24; ADR-0019).

| File | Page | What the user gives |
| --- | --- | --- |
| `privacy.it.md`, `privacy.en.md` | `/privacy` | confirms reading it, at sign-up and after each new version |
| `terms.it.md`, `terms.en.md` | `/termini` | accepts them, and separately approves their onerous clauses (§15, arts. 1341–1342 c.c.), at sign-up and after each new version |
| `dpa.it.md`, `dpa.en.md` | `/dpa` | part of the terms (art. 28 GDPR): accepting the terms accepts it |
| `cookie.it.md`, `cookie.en.md` | `/cookie` | nothing: the site uses only technical cookies and browser storage |

`legal.json` holds, for each document:

- `version`: the date the text is published, `YYYY-MM-DD`;
- `reviewed`: whether a lawyer has reviewed it;
- `sha256`: the digest of its two languages and the controller values.

It also holds the `controller` that fills the placeholders `{{controller.name}}`, `{{controller.address}}`, `{{controller.vat_number}}` (11 digits), `{{controller.email}}` and `{{controller.dpo}}`. A value is one string, or `{"it": …, "en": …}` when it differs by language.

## Status: drafts

Every text is a draft awaiting legal review. The controller is not decided yet (roadmap §9.3 Q-10), so every placeholder is empty. The pages say so: each one shows a draft banner, and a visible marker wherever a controller value is missing. The Markdown never says "draft" and carries no date (a test enforces it). The page shows the banner while `reviewed` is false, and takes the version from `legal.json`.

Review is recorded per document by setting `reviewed` to `true` in a pull request that a human approves.

## Open points for the legal review

**Privacy notice:**

- the retention of acceptance records: the life of the account plus 10 years, art. 2946 c.c.;
- legitimate-interest assessments for each art. 6(1)(f) purpose;
- transfers: the AWS SCCs, and whether to rely on the EU–US Data Privacy Framework too;
- Aruba PEC as sub-processor once that route is enabled;
- whether a DPO must be designated.

**Terms:**

- the forum;
- the liability heads;
- whether the clauses in §15 need the specific approval of arts. 1341–1342 c.c., and whether a separate click satisfies it;
- the notice period at the end of the pilot;
- use by consumers;
- what applies to a user who neither accepts a new version nor closes the account.

**DPA:**

- the notice period and channel for sub-processor changes;
- a fixed deadline for breach notification;
- audits;
- whether the security measures are adequate before go-live (audit trails and operator 2FA are still being built and are not claimed);
- the different written instruction on fiscal originals at closure (§11).

**Cookie notice:**

- the names and durations of Amazon Cognito's sign-in cookies;
- whether those cookies count as the controller's technical cookies.

**Retention of fiscal originals.** At least 10 years under art. 2220 c.c. and art. 39 d.P.R. 633/1972 (which refers to art. 22 d.P.R. 600/1973), longer if assessment terms are extended. This is flagged unverified in roadmap §5.6.

## Changing a text

1. Edit both languages in the same pull request. They must keep the same sections, lists, tables, placeholders and links (`apps/web/test/legal.test.ts` compares them).
2. Give the document a new `version`, the date the change is published, and its new `sha256`. `infra/test/legal.test.ts` fails until the digest matches and prints the value to use.
   - Naming the controller changes every text, so every document gets a new version.
   - Publish at most one version of a document per day.
3. A new version of the terms or the privacy notice makes `GET /v1/me/consents` report `action_required`, and the user gives their acceptance again (`POST /v1/me/consents`). The approval of the onerous clauses follows the terms version.
4. The DPA is part of the terms. A new DPA version needs a new terms version too: the open-gate check refuses a DPA newer than the terms.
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

The web tests refuse any other construct (`apps/web/src/features/legal/markdown-check.ts`), so a page never renders differently from what GitHub shows. The cookie notice must list every key that `apps/web` keeps in the browser and every cookie that `apps/api` sets; a test checks both.

## Opening sign-up

`signupGate` stays `invite`. It may become `open` only when every document has `reviewed: true`, every placeholder has a real value and every digest matches. Until then:

- the production profile loader refuses it before any AWS call;
- the Identity stack refuses to synthesize it (`infra/src/legal.ts`).

Changing the gate is an owner-approved Identity deploy in any case ([infra/README.md](../infra/README.md#user-pool-usersv2)). Before opening, also check that the texts no longer depend on the pilot. Their statements about invite codes are conditional ("while sign-up is by invitation").

## Acceptance records

Each acceptance is a `CONSENT#<sub>` / `<terms|privacy|onerous_clauses>#<version>` item in the Ledger with:

- `accepted_at`;
- `source`;
- for `POST /v1/me/consents`, an HMAC-SHA256 of the client IP address under the App secret `ConsentIpKey` (never the address).

The pre-sign-up trigger records the sign-up acceptances from the `terms_version`, `privacy_version` and `onerous_clauses_version` of `SignUp` `ClientMetadata`. It refuses a sign-up without them, or with a version dated after today (`[consent_required]`). An acceptance given before its version's date never counts. A version is recorded once, and the first acceptance is kept.

## In italiano

Questa cartella contiene i testi legali del servizio ospitato su openfatture.com, in italiano e in inglese: l'informativa privacy (`/privacy`), i termini di servizio (`/termini`), l'accordo sul trattamento dei dati (DPA, `/dpa`) e l'informativa sui cookie (`/cookie`). Per ogni documento, `legal.json` indica:

- la versione, cioè la data di pubblicazione;
- se un legale l'ha rivisto (`reviewed`);
- l'impronta `sha256` dei due testi e dei dati del titolare.

Contiene anche i dati del titolare che sostituiscono i segnaposto `{{controller.*}}`.

- **Stato.** Tutti i testi sono bozze in attesa di revisione legale. Il titolare non è ancora deciso (domanda Q-10 della roadmap), quindi i segnaposto sono vuoti. Le pagine mostrano un avviso di bozza e un segno dove manca un dato del titolare. I punti aperti per la revisione sono elencati sopra.
- **Modificare un testo.**
  - Si modificano le due lingue nella stessa pull request. Si assegnano una nuova versione (la data di pubblicazione) e la nuova impronta, che il test stampa.
  - Indicare il titolare cambia tutti i testi.
  - Una nuova versione dei termini o dell'informativa privacy va accettata di nuovo dagli utenti, e con i termini si approvano di nuovo le clausole vessatorie (artt. 1341–1342 c.c.).
  - Il DPA fa parte dei termini: una sua nuova versione richiede una nuova versione dei termini.
- **Aprire la registrazione.** `signupGate` resta `invite`. Diventa `open` solo con tutti i documenti rivisti, il titolare indicato e le impronte aggiornate; altrimenti il profilo di produzione e lo stack Identity lo rifiutano. Il cambio richiede comunque l'approvazione del titolare del progetto.
- **Registri di accettazione.** Ogni accettazione è un elemento `CONSENT#<sub>` con versione, data e ora e, se registrata dall'API, un hash HMAC dell'indirizzo IP (mai l'indirizzo).
  - Alla registrazione lo scrive il trigger di pre-registrazione. Rifiuta una registrazione senza le tre versioni accettate, o con una versione successiva a oggi (`[consent_required]`).
  - Un'accettazione data prima della data della sua versione non vale mai.
