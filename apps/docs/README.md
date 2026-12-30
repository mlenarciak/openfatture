# @openfatture/docs

[Italiano](README.it.md)

The OpenFatture documentation site: [Astro Starlight](https://starlight.astro.build/), in Italian and English, served at `https://openfatture.com/docs/` (plan §6, [ADR-0010](../../docs/adr/0010-docs-path-and-regional-rest-api.md)). Every PR that changes something users see writes its IT and EN pages here.

Start at the [RF19 guide](src/content/docs/en/guides/forfettario.md) or [API quickstart](src/content/docs/en/api/quickstart.mdx). Run `npm run dev:pilot` from the repository root to use the disposable API and the corresponding web app alongside this site.

## Run and check

```sh
npm run dev                          # app, API and docs; http://localhost:5173/docs/it/ and /docs/en/ go to the docs dev server
npm run dev -w @openfatture/docs     # docs alone, http://localhost:4321/docs/it/ (DOCS_PORT changes the port)
npm run build -w @openfatture/docs   # astro build, then scripts/docs-csp.ts checks the inline scripts against csp-hashes.json
npm run docs:site                    # parity, fiscal-page and link checks over the sources and the build
npx tsx scripts/docs-serve.ts --port 4322   # the build as CloudFront serves it: http://127.0.0.1:4322/docs/
E2E_WEB_PORT=5174 E2E_API_PORT=3002 npx playwright test --project docs   # the CSP and accessibility check
```

- The dev server runs in the foreground with `--ignore-lock`: Astro otherwise moves `astro dev` to the background when an AI agent runs it, and `npm run dev` would stop the app with it. A busy `DOCS_PORT` fails instead of moving to the next port, where the app's `/docs` proxy would not find it.
- `/docs` and `/docs/` redirect to a language only at the edge (and in `docs-serve`): in `astro dev`, open `/docs/it/` or `/docs/en/`.
- Playwright starts every web server of `playwright.config.ts` (API, app and `docs-serve`), also for `--project docs`; set `E2E_WEB_PORT` and `E2E_API_PORT` to ports nobody else uses. To look at the site alone, use `docs-serve`.

The root `npm run build` and `npm run check` build the docs too. `docs-serve` uses the same router function and the same CSP as CloudFront, and answers a missing key with the 404 page.

## Writing pages

- Pages live in `src/content/docs/it/` and `src/content/docs/en/`, **at the same path in both locales**: `it/guides/x.md` and `en/guides/x.md` are translations of each other, and the language picker links them.
- A page that exists in one language only gets a short page in the other one, with `translation_pending: true` and `translation_issue: <GitHub issue URL>` in its frontmatter. That page summarises the original and links to it. `npm run docs:site` fails on any page with no counterpart and no pending flag, and on a pending flag with no issue.
- Link to other pages by site path, `/docs/<locale>/...`. The repository's Markdown check skips these pages; `npm run docs:site` resolves every link and `#anchor` of the build.
- A link to a page in the other language says so in its text, "(in inglese)" or "(in Italian)". Markdown links get `hreflang` automatically (`src/docs-markdown.ts`). Text in the other language, such as an English title quoted on an Italian page, goes in inline HTML with `lang`: `<a href="/docs/en/..." hreflang="en" lang="en">English title</a>`.
- A page that states fiscal rules or official procedures sets `fiscal: true`, `last_reviewed: YYYY-MM-DD` and `sources:` (a list of the official URLs it was checked against). `npm run docs:site` fails on a fiscal page without them, and when a page and its translation disagree on `fiscal` (plan §6).
- `migrated_from` records the repository file a page was moved from. A migrated page that still needs a rewrite carries a "Da aggiornare" banner (`banner.content`).
- Every table sits in a named region that takes keyboard focus and scrolls sideways when the table is wider than the page (`src/docs-markdown.ts`, `src/styles/docs.css`). Words and codes never break inside. Code blocks wrap long lines instead of scrolling.
- The header links to the app and [GitHub](https://github.com/mlenarciak/openfatture). Edit links open the corresponding source file on `main`. Private deployments can set `REPOSITORY_PUBLIC` to `false` in `astro.config.mjs` to hide repository links.
- Starlight lacks some Italian interface strings, such as those of the search dialog. They are in `src/content/i18n/it.json`.

## Generated pages

- [Rejections](src/content/docs/en/reference/scarti.mdx) and the [simulator walkthrough](src/content/docs/en/api/sandbox.mdx) use the provider catalogue. `src/sdi-rejections.ts` joins it with the XML rules to show which checks are available locally. Keep `/docs/errors/{code}` outside language-specific routing. The Astro integration registers these bilingual pages from `src/layouts/Problem.astro`.
- The [guide test](../api/test/docs-examples.test.ts) runs both translations against the in-process API and simulator. The downloadable [JavaScript helpers](public/examples/http.mjs) must match the guides. Run `npm run test -w @openfatture/api -- test/docs-examples.test.ts` after editing the examples.
- `src/api-contract.ts` reads the committed [OpenAPI document](../../openapi/openapi.v1.yaml) at build time. Add a localized title and a practical note in `src/api-tips.ts` with every new operation. The method filter progressively enhances ordinary links. The detail pages render nested fields, variants, constraints, examples, statuses and headers. Descriptions from the contract keep their original language.
- `src/problems.ts` imports the API’s public problem catalogue at build time. Keep both language variants in the catalogue. The extensionless `/docs/errors/{code}` paths match the exact problem type URLs, with no redirect or locale selection.
- `/docs/openapi.v1.yaml`, `/docs/examples/forfettario.{mjs,sh}` and `/docs/examples/team-keys.mjs` are tested byte for byte. The curl blocks in `api/quickstart.mdx` come from `src/examples/forfettario.sh` via `ScenarioStep.astro`. Keep the step markers intact. The [pilot tests](../../tests/browser/pilot.spec.ts) execute all three examples on loopback. The scoped key scenario also checks the final key metadata and empty invitation list.
- After contract changes run `npm run openapi:gen`, `npm run openapi:web`, rebuild the docs and check `npm run docs:site`. Rebuild before Playwright when a previous `dist` exists. The app tests require Bash, curl 7.76+ and jq.

- **Code lists:** `src/pages/[locale]/reference/codes/[list].astro` renders one page per list of `packages/domain` (`codeLists`), in both locales, with the labels, the official XSD text, status, notes and sources. The status comes from the same fields as `isCodeIssuable`: a code is "In use" only when nothing gates it, otherwise the status states the conditions, such as "Accepted by SdI from 11 January 2027" for RF21. Lists whose labels are not verified (`label_confidence` S or U) show a caution. The sidebar lists every code table (`astro.config.mjs`).
- **404:** `src/pages/404.astro` is a plain bilingual page with no script. The distribution serves it for every missing key.
- **`/docs/llms.txt`:** every page of both locales with its description ([llmstxt.org](https://llmstxt.org/)).

## The docs CSP (ARCH-07)

`/docs/*` is a CloudFront behaviour of the app's distribution with its own response-headers policy, `DocsHeaders` (`infra/src/docs-site.ts`). Its CSP allows scripts only from the site and **by the SHA-256 hash of each inline script of the build**. It never allows `'unsafe-inline'` for scripts. Styles may be inline, `connect-src` stays on the site, and `'wasm-unsafe-eval'` is there for Pagefind's WebAssembly search. Without it, search fails.

- **The allowlist.** `csp-hashes.json` lists every inline script the docs may run, each with the component that emits it. The policy allows exactly those hashes. Component scripts are emitted as files (`assetsInlineLimit` in `astro.config.mjs`), which `'self'` allows; only Starlight's few `is:inline` scripts need a hash. Today 5 hashes use 518 characters of CloudFront's 1,783; the limit allows 28.
- **The gate.** After `astro build`, `scripts/docs-csp.ts` hashes every inline `<script>` of the build. It fails on an inline script the allowlist does not name, on an allowlist entry the build no longer uses, on what a hash cannot allow (inline event handlers such as `onclick=`, and `javascript:` URLs), and on a header over the limit. `cdk synth` runs the same check on the build it deploys and computes the policy from it, so a plain `astro build` can never ship pages whose scripts the header blocks.
- **A new inline script is a reviewed change.** A content or translation PR that adds a `<script>`, or raw HTML that Starlight renders (such as `banner.content`), fails the build. The docs share the app's origin, where the session token lives, so review the script before you add its hash to `csp-hashes.json`. Prefer a component with a bundled script.
- **Upgrades.** When a Starlight upgrade changes one of its inline scripts, add the new hash and mark the old one `"previous_release": true`. The policy keeps it for that deploy: CloudFormation updates `DocsHeaders` before `DocsDeployment` uploads the new pages, so the pages still online keep working. Remove the old entry after that deploy. A new page can still meet the old header for the minutes the policy takes to reach every edge location.
- Content must not load anything from another site (scripts, fonts, images, frames).
- If hashing ever becomes impractical, the documented fallback is a `docs.openfatture.com` subdomain. It needs a us-east-1 certificate and an owner decision (plan §6).

## Serving and deploying

- The `SpaRouter` viewer-request function also runs on `/docs/*`. There it maps a directory or extensionless path to its `index.html` and never falls back to the SPA. `/docs` and `/docs/` redirect (302) to `/docs/it/` or `/docs/en/` by `Accept-Language`, Italian by default. The old `/guida.html`, `/self-hosting-and-sdi.html` and `/sdi-integration-testing.html` redirect permanently (301) to their pages. The stubs left in `apps/web/public` do the same where no CloudFront runs.
- `DocsDeployment` uploads the build below the `docs/` prefix of the web bucket and prunes only there. `WebDeployment` excludes `docs/*`, so an SPA deploy never deletes the docs (infra test "the SPA deployment never prunes docs/").
- `/docs/_astro/*` (hashed bundles) and `/docs/pagefind/*` (the search index) are cached at the edge, so CloudFront compresses them (gzip and Brotli); every docs deploy invalidates `/docs/*`. The pages themselves are not cached (`CachingDisabled`, like the app's HTML), so a deploy is live at once; the trade-off is that CloudFront compresses only cached responses, so pages travel uncompressed.
- A missing key is S3's 403. The distribution answers it with a 404 and `/docs/404.html`, cached for 10 seconds. The router sends every extensionless app path to the SPA, so this reaches only missing docs pages and missing files.
