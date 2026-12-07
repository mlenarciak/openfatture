# Legal texts

The privacy notice, the terms of service, the data processing agreement (DPA) and the cookie notice of the hosted service at openfatture.com, in Italian and English (plan §2.1.1, §5.6, PR-24; ADR-0019).

| File | Page | Accepted by the user |
| --- | --- | --- |
| `privacy.it.md`, `privacy.en.md` | `/privacy` | read and acknowledged at sign-up and after each new version |
| `terms.it.md`, `terms.en.md` | `/termini` | accepted at sign-up and after each new version |
| `dpa.it.md`, `dpa.en.md` | `/dpa` | part of the terms (art. 28 GDPR): accepting the terms accepts it |
| `cookie.it.md`, `cookie.en.md` | `/cookie` | no: the site uses only technical cookies and storage |

`legal.json` holds each document's `version` (the date the text is published, `YYYY-MM-DD`), whether a lawyer has `reviewed` it, and the `controller` that fills the `{{controller.name}}`, `{{controller.address}}`, `{{controller.vat_number}}`, `{{controller.email}}` and `{{controller.dpo}}` placeholders. A value is one string, or `{"it": …, "en": …}` when it differs by language.

## Status: drafts

Every text is a draft awaiting legal review, and the controller is not decided yet (roadmap §9.3 Q-10), so every placeholder is empty. The pages say so: a draft banner on each page, and a visible marker where a controller value is missing. Nothing in the Markdown says "draft" or carries a date; the page shows the banner while `reviewed` is false, and the version from `legal.json`.

The points a reviewer must settle are listed in the pull request of PR-24. Review is recorded per document by setting `reviewed` to `true` in a pull request that a human approves.

## Changing a text

1. Edit both languages in the same pull request; they must keep the same sections, lists, tables, placeholders and links (`apps/web/test/legal.test.ts` compares them).
2. Give the document a new `version`: the date the change is published. For the terms and the privacy notice, a new version makes `GET /v1/me/consents` report `action_required`, and the user accepts again (`POST /v1/me/consents`). The DPA is part of the terms: a new DPA version needs a new terms version too (the build refuses a DPA newer than the terms when the gate is open).
3. A new text deploys with the web app and the API (the App stack); the Identity stack is not involved.

The pages render a small Markdown subset, nothing else: `#` to `###` headings (one `#` title, first), paragraphs, one-level `-` and `1.` lists, pipe tables, `**bold**`, links to site paths, `https:` or `mailto:`, and the placeholders. The web tests refuse any other construct (`apps/web/src/features/legal/markdown-check.ts`), so a text never renders differently from what it says.

## Opening sign-up

`signupGate` stays `invite`. It may become `open` only when every document has `reviewed: true` and every placeholder has a value: the production profile loader refuses it before any AWS call, and the Identity stack refuses to synthesize it (`infra/src/legal.ts`). Changing the gate is an owner-approved Identity deploy in any case ([infra/README.md](../infra/README.md#user-pool-usersv2)).

## Acceptance records

Each acceptance is a `CONSENT#<sub>` / `<document>#<version>` item in the Ledger with `accepted_at`, `source` and, for `POST /v1/me/consents`, an HMAC-SHA256 of the client IP address under the App secret `ConsentIpKey` (never the address). The pre-sign-up trigger records the sign-up acceptance from the `terms_version` and `privacy_version` of `SignUp` `ClientMetadata`, and refuses a sign-up without them (`[consent_required]`). A version is recorded once; the first acceptance is kept.

## In italiano

Questa cartella contiene l'informativa privacy, i termini di servizio, l'accordo sul trattamento dei dati (DPA) e l'informativa sui cookie del servizio ospitato su openfatture.com, in italiano e in inglese. Le pagine sono `/privacy`, `/termini`, `/dpa` e `/cookie`. `legal.json` indica per ogni documento la versione (la data di pubblicazione), se un legale l'ha rivisto (`reviewed`) e i dati del titolare che sostituiscono i segnaposto `{{controller.*}}`.

- **Stato.** Tutti i testi sono bozze in attesa di revisione legale e il titolare non è ancora deciso (domanda Q-10 della roadmap): i segnaposto sono vuoti. Le pagine mostrano un avviso di bozza e un segno dove manca un dato del titolare.
- **Modificare un testo.** Si modificano le due lingue nella stessa pull request e si assegna una nuova versione (la data di pubblicazione). Una nuova versione dei termini o dell'informativa privacy va accettata di nuovo dagli utenti. Il DPA fa parte dei termini: una sua nuova versione richiede una nuova versione dei termini.
- **Aprire la registrazione.** `signupGate` resta `invite`. Diventa `open` solo con tutti i documenti rivisti e il titolare indicato: altrimenti il profilo di produzione e lo stack Identity lo rifiutano. Il cambio richiede comunque l'approvazione del titolare del progetto.
- **Registri di accettazione.** Ogni accettazione è un elemento `CONSENT#<sub>` con versione, data e ora e, se registrata dall'API, un hash HMAC dell'indirizzo IP (mai l'indirizzo). Alla registrazione lo scrive il trigger di pre-registrazione, che rifiuta una registrazione senza le versioni accettate (`[consent_required]`).
