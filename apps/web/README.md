# Web app (`apps/web`)

The OpenFatture single-page app: TanStack Router and Query, React 19, shadcn/ui on Tailwind 4, built by Vite and
served from S3 and CloudFront (`WebDeployment` in the App stack). `npm run dev` at the root starts it with the API.

## Layout

| Path | What lives there |
| --- | --- |
| `src/main.tsx` | Start-up (language and `config.json` in parallel), routes, the lazy workspace chunk |
| `src/public-entry.tsx` | Landing, sign-in, access-pending and error screens (no workspace code) |
| `src/app/` | The workspace frame: `shell.tsx` (one sidebar for desktop and the mobile sheet), `workspace.ts` (selected company, shell actions) |
| `src/features/{overview,documents,clients,payments,connections}/` | One folder per screen, with its dialogs |
| `src/components/app-ui.tsx` | Shared workspace pieces: page header, metric card, dialog, form field, empty, loading and error states |
| `src/components/ui/` | shadcn/ui primitives |
| `src/i18n/` | Message catalogues, glossary, `Intl` formatting, the `<Trans>` component |
| `src/api.ts` | The legacy `/api` client, used by the screens until they move to `/v1` |
| `src/api/v1-client.ts`, `src/api/v1-schema.ts` | The typed `/v1` client and its generated types |
| `src/flags.ts`, `src/config.ts` | Feature flags and the runtime `config.json` |
| `src/styles/tokens.css` | Design tokens for both themes |

## Text and languages (IT/EN)

Every user-visible string is in `src/i18n/it.json` (the source, which also types every key) and `src/i18n/en.json`
(the same keys). Italian is the default; the starting language is the visitor's saved choice, else the first
Italian or English language of the browser, else Italian. The switch is on every screen and is saved in the browser.

- **Use** `const { t, money, date } = useI18n()` in components, and `t()` from `@/i18n` outside React. Keys are typed:
  an unknown key fails `tsc`.
- **Placeholders** are `{name}`; numbers get the locale's grouping. **Plurals** are objects with `one` and `other`,
  chosen by `Intl.PluralRules` from `count`: `t('documents.shown', { count })`.
- **Inline markup** (`<br/>`, `<accent>…</accent>`, `<code>…</code>`) is rendered by
  `<Trans k="…" components={{ br: <br /> }} />`. Parameters are never parsed as markup.
- **Errors shown on screen** are thrown as `LocalizedError(key)`; `errorMessage(error)` writes them in the current
  language, so an error screen follows a later switch.
- **Terms** follow `src/i18n/glossary.json` (the bilingual glossary of the UX research, §7.12): a message that uses an
  Italian term uses its English counterpart. `test/i18n.test.ts` checks it, with key, placeholder, plural and
  markup parity between the two catalogues.
- **Lint:** `npm run lint` runs the `openfatture/no-literal-ui-text` rule (`eslint-rules/`). It rejects text in JSX,
  in user-visible props (`aria-label`, `placeholder`, `title`, `label`, `description`, …), in notification calls
  and in error sentences. Brand and SdI service names that never change are allowed in `eslint.config.js`.
- **Each catalogue is its own chunk:** a visitor downloads one, before the first render.

**Known limit.** Text that the legacy `/api` sends (integration names and descriptions, activity entries, bulk-request
messages, server errors) is Italian data, shown as received. The browser demo writes its own data in the page's
language. The `/v1` API negotiates `Accept-Language`, so this goes away as the screens move to `/v1`.

**Formatting.** `money(cents)`, `compactMoney(euros)`, `number(n)` and `date(value, style)` use `Intl` with
`it-IT` or `en-GB`. A civil date (`YYYY-MM-DD`, fiscal dates) is formatted as that calendar day in every time zone;
an instant (an ISO timestamp) is shown in Europe/Rome.

## Feature flags

`flag('name')` reads `features` in `config.json`. Register a flag with its default in `FLAG_DEFAULTS`
(`src/flags.ts`) before using it: an absent flag means the default, so a new flow stays off until the deployed
configuration turns it on (plan §8.0). Dotted names read nested objects (`onboarding.pathS` →
`{"onboarding": {"pathS": true}}`); a value that is not a JSON boolean falls back to the default, with a warning.

## The typed `/v1` client

`npm run openapi:web` generates `src/api/v1-schema.ts` from `openapi/openapi.v1.yaml` (run it after
`npm run openapi:gen`); CI fails when it is stale (`npm run openapi:web:check`). `v1()` returns an openapi-fetch
client that sends `OpenFatture-Version`, the page's language as `Accept-Language` and the session token;
`unwrap(call)` returns the data or throws `V1ProblemError` with the RFC 9457 problem:

```ts
const me = await unwrap(v1().GET('/v1/me'));
```

## Design tokens

Colours, radius and fonts are defined once, for both themes, in `src/styles/tokens.css`; components use the semantic
names. `test/tokens.test.ts` computes the WCAG contrast of every text pair in both themes from that file (4.5:1).

## Accessibility and budgets

- `npm run test:e2e` runs axe (WCAG 2.2 A/AA tags) on every screen and dialog in Italian and in English
  (`tests/browser/i18n.spec.ts`), plus the locale switch on desktop and on a phone. The other browser specs run with
  an Italian browser (`locale: 'it-IT'` in `playwright.config.ts`).
- `npm run web:budget` (part of `npm run check`) compares the gzip size of what one visitor can download with
  `bundle-budget.json`: at most 15 KiB above main before PR-16. Both catalogues are built, but a visitor loads one,
  so they count once.

## Sintesi (IT)

L'app web è divisa per funzionalità (`src/features/`), con un'unica barra laterale. Tutti i testi visibili stanno nei
cataloghi `src/i18n/it.json` (sorgente) e `en.json`, con le stesse chiavi; i termini seguono il glossario
bilingue. La lingua iniziale è quella scelta in precedenza, altrimenti quella del browser (italiano o inglese),
altrimenti l'italiano; il pulsante per cambiarla è su ogni schermata. Importi e date usano `Intl` (le date fiscali
restano lo stesso giorno di calendario, gli istanti sono mostrati in ora italiana). La regola ESLint
`openfatture/no-literal-ui-text` blocca i testi scritti direttamente nel codice. Le funzionalità nuove restano spente
finché un flag di `config.json` non le attiva. Il client `/v1` è tipizzato dal contratto OpenAPI. I token di design
sono in `src/styles/tokens.css` e il loro contrasto è verificato nei due temi. axe controlla ogni schermata in
entrambe le lingue e `npm run web:budget` limita la crescita del bundle a 15 KiB. Limite noto: i testi inviati
dalla vecchia API `/api` restano in italiano finché le schermate non passano a `/v1`.
