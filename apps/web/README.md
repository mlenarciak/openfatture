# Web app (`apps/web`)

[Italiano](README.it.md)

The OpenFatture single-page app: TanStack Router and Query, React 19, shadcn/ui on Tailwind 4, built by Vite and
served from S3 and CloudFront (`WebDeployment` in the App stack). `npm run dev` at the root starts it with the API.

## Try the RF19 workspace

Run `npm run dev:pilot` at the root and follow [the walkthrough](../docs/src/content/docs/en/guides/forfettario.md). Start with an empty server to see setup. Run `npm run pilot:verify` separately to populate a new company through HTTP. The development-only pilot uses a local demo identity and no live storage. The browser-only `/demo` remains isolated.

The signed-in workspace scopes data by the selected company and test mode. Home shows numbered document totals, attention states and recent invoices. `/profilo` edits a versioned test profile. The editor supports reusable catalogue lines, customer search, XML checks, delivery simulation and rejection correction. The invoice detail offers a print summary and template reuse. For state transitions see [the lifecycle guide](../docs/src/content/docs/en/guides/invoice-lifecycle.md).

## Team and developer workflows

- `/studio` lists the user's companies and their allowed test figures. `/team` administers [members and invitations](../docs/src/content/docs/en/guides/team-e-studio.md). `src/features/access` contains the permission editor, roles and route guards. The API checks every action independently.
- `/sviluppatori` opens [Developers](../docs/src/content/docs/en/api/keys.md). Keys have their own scope and mode. Never put an issued secret into a query or mutation cache. The dialog owns it until dismissal. Onboarding for synthetic developer sandboxes is enabled by default.
- Run `npm run test:e2e -- tests/browser/teams.spec.ts tests/browser/developers.spec.ts` at the root. The fixture runs a disposable local API with isolated identities. The notification region in the demo supports Alt+T, Escape and localized close buttons.
- The Vite plugin in `vite.config.ts` generates a table of Tailwind class conflicts for the source files. `cn.mjs` uses it in development and production. Keep utilities as complete strings so the scan sees them.

## Layout

| Path | What lives there |
| --- | --- |
| `src/main.tsx` | Start-up (language and `config.json` in parallel), routes, the lazy workspace chunk |
| `src/public-entry.tsx` | Landing, sign-in, access-pending and error screens (no workspace code) |
| `src/app/` | The workspace frame: `shell.tsx` (one sidebar for desktop and the mobile sheet), `workspace.ts` (selected company, shell actions) |
| `src/features/{overview,documents,clients,payments,connections}/` | One folder per screen, with its dialogs |
| `src/app/signed-in.tsx`, `src/features/{signup,onboarding}/` | A Cognito session's entry (PR-30): the legal acceptance, onboarding, the company home, and the frame of the `/v1` workspace with its test-mode banner and navigation |
| `src/features/invoices/` | The `/v1` invoice workspace (PR-40), its own chunk: `/fatture` (list), `/fatture/nuova` and `/fatture/:id` (the editor for a draft, else the invoice with its status timeline, send and "Correggi e reinvia"), `/clienti`. `model.ts` maps the form to the canonical input (a JSON Merge Patch on `PATCH`), `money.tsx` reads `1.500,00` and `1500.00`, `api-snippet.tsx` is "Vedi come API" with a token placeholder |
| `src/features/legal/` | The legal pages `/privacy`, `/termini`, `/dpa` and `/cookie` (PR-24): a small Markdown reader for the texts in the repository's [`legal/`](../../legal/README.md), which a Vite plugin serves and emits as plain files at `/legal/<version>/<document>.<locale>.md`, outside the JavaScript bundle. `public/status.html` (`/status`) and `public/.well-known/security.txt` are static |
| `src/components/app-ui.tsx` | Shared workspace pieces: page header, metric card, dialog, form field, empty, loading and error states |
| `src/components/locale-switch.tsx` | The IT/EN switch on every screen |
| `src/components/ui/` | shadcn/ui primitives (their screen-reader labels are translated too) |
| `src/i18n/` | Message catalogues, glossary, `Intl` formatting, the `<Trans>` component |
| `src/api.ts` | The legacy `/api` client, used by the screens until they move to `/v1` |
| `src/api/v1-client.ts`, `src/api/v1-schema.ts` | The typed `/v1` client and its generated types |
| `src/flags.ts`, `src/config.ts` | Feature flags and the runtime `config.json` |
| `src/styles/tokens.css` | Design tokens for both themes |

## Text and languages (IT/EN)

Every user-visible string is in `src/i18n/it.json` (the source, which also types every key) and `src/i18n/en.json`
(the same keys). **Italian first, English always** (ux-benchmark §7.1): the app starts in Italian, whatever the
browser's language, unless the visitor chose English before. The switch is on every screen, public pages included,
and the choice is saved in the browser.

- **Use** `const { t, money, date } = useI18n()` in components, and `t()` from `@/i18n` outside React. Keys are typed:
  an unknown key fails `tsc`.
- **Placeholders** are `{name}`; numbers get the locale's grouping. **Plurals** are objects with `one` and `other`,
  chosen by `Intl.PluralRules` from `count`: `t('documents.shown', { count })`.
- **Inline markup** (`<br/>`, `<accent>…</accent>`, `<code>…</code>`) is rendered by
  `<Trans k="…" components={{ br: <br /> }} />`. Parameters are never parsed as markup.
- **Errors shown on screen** are thrown as `LocalizedError(key)`; `errorMessage(error)` writes them in the current
  language, so an error screen follows a later switch. `ApiError` (legacy `/api`) and `DemoError` (browser demo) are
  `LocalizedError`s too.
- **Terms** follow `src/i18n/glossary.json` (the bilingual glossary of the UX research, §7.12): a message that uses an
  Italian term uses its English counterpart. `test/i18n.test.ts` checks it, with key, placeholder, plural and
  markup parity between the two catalogues.
- **Lint:** `npm run lint` runs the `openfatture/no-literal-ui-text` rule (`eslint-rules/`). It rejects text in JSX
  (string concatenations included), in user-visible props (`aria-label`, `placeholder`, `title`, `label`,
  `description`, `text`, …), in the `value` or `defaultValue` an input shows, in notification calls (`notify`,
  `toast.*`, `notifyToast.*`, the messages of `toast.promise`) and in sentences passed to `Error`, `TypeError`,
  `RangeError`, `ApiError` and `DemoError`. Option and toggle values, which are codes, pass. Brand and SdI service
  names that never change are allowed in `eslint.config.js`. The rule cannot see strings in plain object literals
  (a table of labels) or a library's default labels: review and the e2e checks cover those.
- **Language loading.** The public page, sign-in, signup and legal pages share one small chunk in each
  language. `catalogues.ts` selects those sections from the source JSON before compilation. Entering a demo or
  signed-in workspace loads the remaining sections alongside its code. A language switch waits for all required
  sections before replacing the UI. When a switch cannot load a chunk, the choice is saved and the page reloads.
  A failed workspace import offers a translated reload action.
- **Payload measurement.** `npm run web:budget` adds both chunks for each language and uses the larger sum for
  the full visit. First load counts the HTML entry assets and Italian public messages. The report compares the
  current build to the deployment in `release` as well as the incremental limits in `baseline`. Record the
  measured release reference when a new version goes live. The `--record` option updates only the incremental
  baseline.
- **Adding a message:** add the key to `it.json` and `en.json` (same placeholders, plural forms and markup), use it
  with `t()`, and run `npm test -w @openfatture/web` and `npm run lint`.

**Text the legacy `/api` sends.** The legacy `/api` writes fixed Italian text. The app never shows it as received
when it can write it itself:

- the three known channels (`sdi-channel`, `sdicoop`, `conservation`) are written from the catalogue by their id;
- activity entries are written from their structured fields (`type`, `number`, `clientName`, `status`);
- the details of a bulk request are written from its state;
- errors are written from their stable `code` (`CLIENT_EXISTS`, `OVERPAYMENT`, …); an unknown code reads
  "request failed" with its status. The API's own message, which is English, is never shown;
- a request that gets no answer (offline, DNS, a CORS refusal) reads "could not connect" (`errors.network`, code
  `NETWORK_ERROR`, status 0), not the browser's English "Failed to fetch".

Server text the app cannot write (a channel it does not know, an activity entry from an older API) is shown as
received and marked `lang="it"`. The `/v1` API negotiates `Accept-Language`, so this goes away as the screens move.

**The browser demo** writes its own channel descriptions, activity entries, bulk-request details and errors in the
page's language when they are read, so they follow a switch. Its sample records (document notes, line descriptions,
payment references) are written in the language active when the demo starts or is reset; like a visitor's own
records, they do not change on a later switch.

**Formatting.** `money(cents)`, `compactMoney(euros)`, `number(n)` and `date(value, style)` use `Intl` with
`it-IT` or `en-GB`. Amounts always group thousands (`1.464,00 €`, `€1,464.00`), as Italian invoices do. A civil
date (`YYYY-MM-DD`, fiscal dates) is formatted as that calendar day in every time zone; an instant (an ISO
timestamp) is shown in Europe/Rome. Date styles: `dayMonth` (`12 nov`), `long`, `month`, `monthYear`
(`novembre 2026`, read out in the chart's accessible name), `monthYearShort` and `numeric`.

## Feature flags

`flag('name')` reads `features` in `config.json`. Register a flag with its default in `FLAG_DEFAULTS`
(`src/flags.ts`) before using it: an absent flag means the default (off, except `invoices.editor`, on since PR-40 closes M1), so a new flow stays off until the deployed
configuration turns it on (plan §8.0). Dotted names read nested objects (`onboarding.pathS` →
`{"onboarding": {"pathS": true}}`); a value that is not a JSON boolean falls back to the default, with a warning.

## The typed `/v1` client

`npm run openapi:web` generates `src/api/v1-schema.ts` from `openapi/openapi.v1.yaml` (run it after
`npm run openapi:gen`); CI fails when it is stale (`npm run openapi:web:check`). `v1()` returns an openapi-fetch
client that sends `OpenFatture-Version`, the page's language as `Accept-Language`, the selected company as
`OpenFatture-Company` and the session token, and `OpenFatture-Mode: test` once the workspace selects the mode (`selectMode`, PR-40).
`unwrap(call)` returns the data or throws `V1ProblemError` with the RFC 9457 problem; a request that got no answer
throws one too, with the code `network_error`:

```ts
const me = await unwrap(v1().GET('/v1/me'));
```

In the public browser demo, `v1()` sends nothing: every call fails with the code `demo_offline` before `fetch` runs,
so a screen that moves to `/v1` keeps the demo's "no request leaves the page" promise. Give it a demo path first.

## Design tokens

Colours, radius and fonts are defined once, for both themes, in `src/styles/tokens.css`; components use the semantic
names. `test/tokens.test.ts` computes the WCAG contrast of every text pair in both themes from that file (4.5:1).

## Accessibility and budgets

- `npm run test:e2e` runs axe (WCAG 2.2 A/AA tags) in Italian and in English (`tests/browser/i18n.spec.ts`) on:
  the landing and sign-in pages; the five workspace screens of the browser demo; the new-document, document,
  new-customer, record-payment and bulk-request dialogs; a notification; the not-found page; the mobile menu; the
  signed-in Overview and Channels screens with the SdI readiness card (against a mocked `/api`); the access-pending
  and start-up error screens. It also checks that no catalogue key, no sentence of the other language and no English
  library label reaches the screen, that every workspace screen reflows at 320 px, and the locale switch (keyboard
  focus, a reload when the other catalogue is gone, remembered choice, route and company kept). The other browser
  specs run with the browser's default language: the app starts in Italian.
- `tests/browser/invoices.spec.ts` walks the M1 path on a 390 px phone by keyboard (every control used with key presses on the element the test focuses, with real Tab steps checked where the view changes; a customer from a pasted
  partita IVA with VIES, the preview with the stamp duty and the INPS surcharge, the test file, finalize, a simulated
  rejection, "Correggi e reinvia" with the same number, attempt 2 delivered, the XML download) and checks the editor,
  the customer form, the finalize dialog and every invoice status at 1280 px in both languages, with axe, and a rejected invoice, a new invoice and `/clienti` at 390 px in both languages (axe, no sideways scroll). Its `/v1` is
  mocked in `tests/browser/support/invoices-api.ts`, which derives every draft with the domain engine.
- `npm run web:budget` (part of `npm run check`) compares two gzip sizes with `bundle-budget.json`, each at most
  15 KiB above the recorded baseline (PR-40's build; PR-30's before it; main before PR-16 until PR-30): what one visitor downloads (every JS and CSS file, one catalogue) and the first
  load (the assets `index.html` references and the Italian catalogue). Every file with both catalogues is printed
  but not gated. `npm run web:budget -- --record <ref>` rewrites the baseline from the current build; a PR that does
  so says why.
