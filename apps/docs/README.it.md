# @openfatture/docs

[English](README.md)

Il sito della documentazione di OpenFatture: [Astro Starlight](https://starlight.astro.build/), in italiano e in inglese, pubblicato su `https://openfatture.com/docs/` (piano §6, [ADR-0010](../../docs/adr/0010-docs-path-and-regional-rest-api.md)). Ogni PR che cambia qualcosa di visibile agli utenti scrive qui le sue pagine IT ed EN.

Inizia dalla [guida RF19](src/content/docs/it/guides/forfettario.md) o dalla [prima fattura via API](src/content/docs/it/api/quickstart.mdx). Con `npm run dev:pilot` dalla radice avvii anche l’API temporanea e l’app corrispondente.

## Avvio e controlli

```sh
npm run dev                          # app, API e documentazione; http://localhost:5173/docs/it/ e /docs/en/ vanno al server della documentazione
npm run dev -w @openfatture/docs     # solo la documentazione, http://localhost:4321/docs/it/ (DOCS_PORT cambia la porta)
npm run build -w @openfatture/docs   # astro build, poi scripts/docs-csp.ts confronta gli script inline con csp-hashes.json
npm run docs:site                    # controlli di parità, delle pagine fiscali e dei link su sorgenti e build
npx tsx scripts/docs-serve.ts --port 4322   # la build come la serve CloudFront: http://127.0.0.1:4322/docs/
E2E_WEB_PORT=5174 E2E_API_PORT=3002 npx playwright test --project docs   # il controllo CSP e di accessibilità
```

- Il server di sviluppo resta in primo piano grazie a `--ignore-lock`: altrimenti Astro sposta `astro dev` in background quando lo avvia un agente AI, e `npm run dev` fermerebbe l'app insieme a lui. Una `DOCS_PORT` occupata fa fallire l'avvio invece di passare alla porta successiva, dove il proxy `/docs` dell'app non la troverebbe.
- `/docs` e `/docs/` reindirizzano a una lingua solo sull'edge (e in `docs-serve`): con `astro dev` apri `/docs/it/` o `/docs/en/`.
- Playwright avvia tutti i server web di `playwright.config.ts` (API, app e `docs-serve`), anche con `--project docs`: imposta `E2E_WEB_PORT` ed `E2E_API_PORT` su porte che nessun altro usa. Per guardare solo il sito usa `docs-serve`.

Anche `npm run build` e `npm run check` dalla radice costruiscono la documentazione. `docs-serve` usa la stessa funzione di instradamento e la stessa CSP di CloudFront, e risponde a un file assente con la pagina 404.

## Scrivere le pagine

- Le pagine stanno in `src/content/docs/it/` e `src/content/docs/en/`, **allo stesso percorso nelle due lingue**: `it/guides/x.md` e `en/guides/x.md` sono una la traduzione dell'altra, e il selettore della lingua le collega.
- Una pagina che esiste in una sola lingua ne ha una breve nell'altra, con `translation_pending: true` e `translation_issue: <URL della issue GitHub>` nel frontmatter. Quella pagina riassume l'originale e vi rimanda. `npm run docs:site` fallisce per una pagina senza controparte e senza segnalazione, e per una segnalazione senza issue.
- I link alle altre pagine usano il percorso del sito, `/docs/<lingua>/...`. Il controllo Markdown del repository salta queste pagine; `npm run docs:site` verifica ogni link e ogni `#ancora` della build.
- Un link a una pagina nell'altra lingua lo dice nel testo, «(in inglese)» o «(in Italian)». I link Markdown ricevono `hreflang` in automatico (`src/docs-markdown.ts`). Il testo nell'altra lingua, come un titolo inglese citato in una pagina italiana, va in HTML inline con `lang`: `<a href="/docs/en/..." hreflang="en" lang="en">English title</a>`.
- Una pagina che espone regole fiscali o procedure ufficiali ha `fiscal: true`, `last_reviewed: AAAA-MM-GG` e `sources:` (l'elenco degli URL ufficiali su cui è stata verificata). `npm run docs:site` fallisce per una pagina fiscale senza questi campi, e quando una pagina e la sua traduzione non concordano su `fiscal` (piano §6).
- `migrated_from` indica il file del repository da cui una pagina è stata spostata. Una pagina migrata da riscrivere porta l'avviso «Da aggiornare» (`banner.content`).
- Ogni tabella sta in una regione con un nome, che riceve il focus da tastiera e scorre in orizzontale quando la tabella è più larga della pagina (`src/docs-markdown.ts`, `src/styles/docs.css`). Parole e codici non vanno mai a capo al loro interno. I blocchi di codice vanno a capo invece di scorrere.
- L’intestazione rimanda all’app e a [GitHub](https://github.com/mlenarciak/openfatture). I link di modifica aprono il file corrispondente sul ramo `main`. Per un’installazione con repository privato, imposta `REPOSITORY_PUBLIC` su `false` in `astro.config.mjs` per nascondere i link al repository.
- A Starlight mancano alcuni testi dell'interfaccia in italiano, come quelli della finestra di ricerca. Sono in `src/content/i18n/it.json`.

## Pagine generate

- La [guida agli scarti](src/content/docs/it/reference/scarti.mdx) e il [simulatore](src/content/docs/it/api/sandbox.mdx) usano il catalogo del provider. `src/sdi-rejections.ts` abbina le regole XML per mostrare i controlli locali disponibili. Mantieni `/docs/errors/{code}` fuori dai percorsi localizzati. L’integrazione Astro registra le pagine bilingui da `src/layouts/Problem.astro`.
- Il [test degli esempi](../api/test/docs-examples.test.ts) esegue entrambe le versioni con l’API e il simulatore locali. Le [funzioni JavaScript](public/examples/http.mjs) devono corrispondere alle due guide. Dopo le modifiche esegui `npm run test -w @openfatture/api -- test/docs-examples.test.ts`.
- `src/api-contract.ts` legge il [documento OpenAPI](../../openapi/openapi.v1.yaml) durante la build. Per ogni nuova operazione aggiungi il titolo tradotto e una nota pratica in `src/api-tips.ts`. Il filtro dei metodi migliora un elenco di link che funziona anche senza script. Le pagine mostrano campi annidati, varianti, vincoli, esempi, stati e intestazioni. Le descrizioni del contratto mantengono la lingua originale.
- `src/problems.ts` importa durante la build il catalogo dei problemi pubblici dell’API. Mantieni entrambe le lingue nel catalogo. I percorsi senza estensione `/docs/errors/{code}` coincidono con gli URL dei problemi e funzionano senza reindirizzamento o scelta della lingua.
- I test confrontano byte per byte `/docs/openapi.v1.yaml` e `/docs/examples/forfettario.{mjs,sh}`. I blocchi curl di `api/quickstart.mdx` provengono da `src/examples/forfettario.sh` tramite `ScenarioStep.astro`. Mantieni i marcatori dei passaggi. Le prove del pilota nel browser eseguono entrambi gli esempi con dati di prova locali.
- Dopo una modifica del contratto esegui `npm run openapi:gen` e `npm run openapi:web`, ricostruisci la documentazione e verifica con `npm run docs:site`. Se esiste già `dist` ricostruisci prima di Playwright. Le prove dell’app richiedono Bash, curl 7.76+ e jq.

- **Liste di codici:** `src/pages/[locale]/reference/codes/[list].astro` genera una pagina per ogni lista di `packages/domain` (`codeLists`), nelle due lingue, con descrizioni, testo ufficiale della XSD, stato, note e fonti. Lo stato viene dagli stessi campi di `isCodeIssuable`: un codice è «In uso» solo se nessuna condizione lo limita, altrimenti lo stato indica le condizioni, come «Accettato dallo SdI dall'11 gennaio 2027» per RF21. Le liste con descrizioni non verificate (`label_confidence` S o U) mostrano un avviso. La barra laterale elenca tutte le tabelle dei codici (`astro.config.mjs`).
- **404:** `src/pages/404.astro` è una pagina semplice, bilingue e senza script. La distribuzione la serve per ogni file assente.
- **`/docs/llms.txt`:** tutte le pagine delle due lingue con la loro descrizione ([llmstxt.org](https://llmstxt.org/)).

## La CSP della documentazione (ARCH-07)

`/docs/*` è un comportamento CloudFront della distribuzione dell'app con una propria policy di intestazioni, `DocsHeaders` (`infra/src/docs-site.ts`). La sua CSP ammette gli script solo dal sito e **tramite l'hash SHA-256 di ogni script inline della build**. Non ammette mai `'unsafe-inline'` per gli script. Gli stili possono essere inline, `connect-src` resta sul sito, e `'wasm-unsafe-eval'` serve alla ricerca WebAssembly di Pagefind. Senza, la ricerca non funziona.

- **L'elenco autorizzato.** `csp-hashes.json` elenca ogni script inline che la documentazione può eseguire, ciascuno con il componente che lo produce. La policy ammette esattamente quegli hash. Gli script dei componenti sono emessi come file (`assetsInlineLimit` in `astro.config.mjs`), ammessi da `'self'`; solo i pochi script `is:inline` di Starlight richiedono un hash. Oggi 5 hash occupano 518 dei 1.783 caratteri di CloudFront; il limite ne ammette 28.
- **Il controllo.** Dopo `astro build`, `scripts/docs-csp.ts` calcola l'hash di ogni `<script>` inline della build. Fallisce per uno script inline che l'elenco non nomina, per una voce dell'elenco che la build non usa più, per ciò che un hash non può ammettere (gestori di eventi inline come `onclick=` e URL `javascript:`) e per un'intestazione oltre il limite. `cdk synth` esegue lo stesso controllo sulla build che pubblica e ne calcola la policy, quindi un semplice `astro build` non può mai pubblicare pagine con script bloccati dall'intestazione.
- **Un nuovo script inline è una modifica da revisionare.** Una PR di contenuti o di traduzione che aggiunge uno `<script>`, o HTML grezzo che Starlight mostra (come `banner.content`), fa fallire la build. La documentazione condivide l'origine dell'app, dove si trova il token di sessione: controlla lo script prima di aggiungerne l'hash a `csp-hashes.json`. Meglio un componente con uno script incluso nel bundle.
- **Aggiornamenti.** Quando un aggiornamento di Starlight cambia uno dei suoi script inline, aggiungi il nuovo hash e segna il vecchio con `"previous_release": true`. La policy lo mantiene per quel deploy: CloudFormation aggiorna `DocsHeaders` prima che `DocsDeployment` carichi le nuove pagine, così le pagine ancora online continuano a funzionare. Togli la vecchia voce dopo quel deploy. Una pagina nuova può ancora incontrare la vecchia intestazione nei minuti in cui la policy raggiunge tutti i punti di presenza.
- I contenuti non devono caricare nulla da altri siti (script, font, immagini, frame).
- Se gli hash diventassero impraticabili, l'alternativa documentata è un sottodominio `docs.openfatture.com`. Richiede un certificato in us-east-1 e una decisione del titolare (piano §6).

## Pubblicazione e deploy

- La funzione viewer-request `SpaRouter` gira anche su `/docs/*`. Lì associa un percorso di cartella o senza estensione al suo `index.html` e non ricade mai sulla SPA. `/docs` e `/docs/` reindirizzano (302) a `/docs/it/` o `/docs/en/` secondo `Accept-Language`, in italiano se non c'è preferenza. Le vecchie `/guida.html`, `/self-hosting-and-sdi.html` e `/sdi-integration-testing.html` reindirizzano in modo permanente (301) alle loro pagine. Le pagine rimaste in `apps/web/public` fanno lo stesso dove CloudFront non c'è.
- `DocsDeployment` carica la build sotto il prefisso `docs/` del bucket web e cancella solo lì. `WebDeployment` esclude `docs/*`, quindi un deploy della SPA non cancella mai la documentazione (test infra «the SPA deployment never prunes docs/»).
- `/docs/_astro/*` (i bundle con hash) e `/docs/pagefind/*` (l'indice di ricerca) sono in cache sull'edge, quindi CloudFront li comprime (gzip e Brotli); ogni deploy della documentazione invalida `/docs/*`. Le pagine invece non sono in cache (`CachingDisabled`, come l'HTML dell'app), così un deploy è subito visibile; il compromesso è che CloudFront comprime solo le risposte in cache, quindi le pagine viaggiano non compresse.
- Un file assente è il 403 di S3. La distribuzione lo trasforma in un 404 con `/docs/404.html`, in cache per 10 secondi. Il router manda ogni percorso dell'app senza estensione alla SPA, quindi questo riguarda solo pagine della documentazione e file mancanti.
