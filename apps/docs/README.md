# @openfatture/docs

[Italiano](README.it.md)

The OpenFatture documentation site: [Astro Starlight](https://starlight.astro.build/), in Italian and English, served at `https://openfatture.com/docs/` (plan §6, [ADR-0010](../../docs/adr/0010-docs-path-and-regional-rest-api.md)). Every PR that changes something users see writes its IT and EN pages here.

## Run and check

```sh
npm run dev                          # app, API and docs; http://localhost:5173/docs/ proxies to the docs dev server
npm run dev -w @openfatture/docs     # docs alone, http://localhost:4321/docs/ (DOCS_PORT changes the port)
npm run build -w @openfatture/docs   # astro build, then scripts/docs-csp.ts writes docs-csp.json
npm run docs:site                    # parity and link checks over the sources and the build
npx playwright test --project docs   # the CSP check: search, theme, sample pages, redirects (needs the build)
```

The root `npm run build` and `npm run check` build the docs too. `tsx scripts/docs-serve.ts` serves the build the way CloudFront does: the same router function, the same CSP, and 403 for a missing key.

## Writing pages

- Pages live in `src/content/docs/it/` and `src/content/docs/en/`, **at the same path in both locales**: `it/guides/x.md` and `en/guides/x.md` are translations of each other, and the language picker links them.
- A page that exists in one language only gets a short page in the other one, with `translation_pending: true` and `translation_issue: <GitHub issue URL>` in its frontmatter. That page summarises the original and links to it. `npm run docs:site` fails on any page with no counterpart and no pending flag, and on a pending flag with no issue.
- Link to other pages by site path, `/docs/<locale>/...`. The repository's Markdown check skips these pages; `npm run docs:site` resolves every link and `#anchor` of the build.
- `migrated_from` records the repository file a page was moved from. A migrated page that still needs a rewrite carries a "Da aggiornare" banner (`banner.content`).
- Wide tables reflow to the page width (`src/styles/docs.css`) and code blocks wrap long lines, instead of scrolling: a scrolling region would have to take keyboard focus.

## Generated pages

- **Code lists:** `src/pages/[locale]/reference/codes/[list].astro` renders one page per list of `packages/domain` (`codeLists`), in both locales, with the labels, the official XSD text, status, notes and sources. Lists whose labels are not verified (`label_confidence` S or U) show a caution.
- **`/docs/llms.txt`:** every page of both locales with its description ([llmstxt.org](https://llmstxt.org/)).

## The docs CSP (ARCH-07)

`/docs/*` is a CloudFront behaviour of the app's distribution with its own response-headers policy, `DocsHeaders` (`infra/src/docs-site.ts`). Its CSP allows scripts only from the site and **by the SHA-256 hash of each inline script of the build**. It never allows `'unsafe-inline'` for scripts. Styles may be inline, `connect-src` stays on the site, and `'wasm-unsafe-eval'` is there for Pagefind's WebAssembly search. Without it, search fails.

- After `astro build`, `scripts/docs-csp.ts` hashes every inline `<script>` and writes `docs-csp.json` (ignored by Git). `cdk synth` reads it and refuses a missing, stale or oversized record.
- The build fails on what a hash cannot allow: inline event handlers (`onclick=`) and `javascript:` URLs. It also fails when the header would pass CloudFront's limit of 1,783 characters. Today 9 hashes use 734 characters; the limit allows 28.
- Content must not load anything from another site (scripts, fonts, images, frames). A `<script>` in MDX works but adds a hash; prefer a component with a bundled script.
- If hashing ever becomes impractical, the documented fallback is a `docs.openfatture.com` subdomain. It needs a us-east-1 certificate and an owner decision (plan §6).

## Serving and deploying

- The `SpaRouter` viewer-request function also runs on `/docs/*`. There it maps a directory or extensionless path to its `index.html` and never falls back to the SPA. `/docs` and `/docs/` redirect (302) to `/docs/it/` or `/docs/en/` by `Accept-Language`, Italian by default. The old `/guida.html`, `/self-hosting-and-sdi.html` and `/sdi-integration-testing.html` redirect permanently (301) to their pages. The stubs left in `apps/web/public` do the same where no CloudFront runs.
- `DocsDeployment` uploads the build below the `docs/` prefix of the web bucket and prunes only there. `WebDeployment` excludes `docs/*`, so an SPA deploy never deletes the docs (infra test "the SPA deployment never prunes docs/").
- Known limits: a missing page answers S3's 403, because the private bucket has no 404 document and a distribution-wide error page would also catch missing app assets. `/docs/*` is not cached at the edge (`CachingDisabled`, like the app's HTML); the hashed `/docs/_astro/*` files could get a cached behaviour later. Starlight logs a warning about its optional `i18n` collection, which is harmless.
