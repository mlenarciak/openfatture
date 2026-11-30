# @openfatture/docs

[English](README.md)

Il sito della documentazione di OpenFatture: [Astro Starlight](https://starlight.astro.build/), in italiano e in inglese, pubblicato su `https://openfatture.com/docs/` (piano §6, [ADR-0010](../../docs/adr/0010-docs-path-and-regional-rest-api.md)). Ogni PR che cambia qualcosa di visibile agli utenti scrive qui le sue pagine IT ed EN.

## Avvio e controlli

```sh
npm run dev                          # app, API e documentazione; http://localhost:5173/docs/ inoltra al server della documentazione
npm run dev -w @openfatture/docs     # solo la documentazione, http://localhost:4321/docs/ (DOCS_PORT cambia la porta)
npm run build -w @openfatture/docs   # astro build, poi scripts/docs-csp.ts scrive docs-csp.json
npm run docs:site                    # controlli di parità e dei link su sorgenti e build
npx playwright test --project docs   # il controllo CSP: ricerca, tema, pagine di esempio, redirect (richiede la build)
```

Anche `npm run build` e `npm run check` dalla radice costruiscono la documentazione. `tsx scripts/docs-serve.ts` serve la build come CloudFront: stessa funzione di instradamento, stessa CSP e 403 per un file assente.

## Scrivere le pagine

- Le pagine stanno in `src/content/docs/it/` e `src/content/docs/en/`, **allo stesso percorso nelle due lingue**: `it/guides/x.md` e `en/guides/x.md` sono una la traduzione dell'altra, e il selettore della lingua le collega.
- Una pagina che esiste in una sola lingua ne ha una breve nell'altra, con `translation_pending: true` e `translation_issue: <URL della issue GitHub>` nel frontmatter. Quella pagina riassume l'originale e vi rimanda. `npm run docs:site` fallisce per una pagina senza controparte e senza segnalazione, e per una segnalazione senza issue.
- I link alle altre pagine usano il percorso del sito, `/docs/<lingua>/...`. Il controllo Markdown del repository salta queste pagine; `npm run docs:site` verifica ogni link e ogni `#ancora` della build.
- `migrated_from` indica il file del repository da cui una pagina è stata spostata. Una pagina migrata da riscrivere porta l'avviso «Da aggiornare» (`banner.content`).
- Le tabelle larghe si adattano alla larghezza della pagina (`src/styles/docs.css`) e i blocchi di codice vanno a capo, invece di scorrere: un'area scorrevole dovrebbe ricevere il focus da tastiera.

## Pagine generate

- **Liste di codici:** `src/pages/[locale]/reference/codes/[list].astro` genera una pagina per ogni lista di `packages/domain` (`codeLists`), nelle due lingue, con descrizioni, testo ufficiale della XSD, stato, note e fonti. Le liste con descrizioni non verificate (`label_confidence` S o U) mostrano un avviso.
- **`/docs/llms.txt`:** tutte le pagine delle due lingue con la loro descrizione ([llmstxt.org](https://llmstxt.org/)).

## La CSP della documentazione (ARCH-07)

`/docs/*` è un comportamento CloudFront della distribuzione dell'app con una propria policy di intestazioni, `DocsHeaders` (`infra/src/docs-site.ts`). La sua CSP ammette gli script solo dal sito e **tramite l'hash SHA-256 di ogni script inline della build**. Non ammette mai `'unsafe-inline'` per gli script. Gli stili possono essere inline, `connect-src` resta sul sito, e `'wasm-unsafe-eval'` serve alla ricerca WebAssembly di Pagefind. Senza, la ricerca non funziona.

- Dopo `astro build`, `scripts/docs-csp.ts` calcola l'hash di ogni `<script>` inline e scrive `docs-csp.json` (ignorato da Git). `cdk synth` lo legge e rifiuta un file assente, superato o troppo lungo.
- La build fallisce per ciò che un hash non può ammettere: gestori di eventi inline (`onclick=`) e URL `javascript:`. Fallisce anche se l'intestazione supera il limite CloudFront di 1.783 caratteri. Oggi 9 hash occupano 734 caratteri; il limite ne ammette 28.
- I contenuti non devono caricare nulla da altri siti (script, font, immagini, frame). Uno `<script>` in MDX funziona ma aggiunge un hash; meglio un componente con uno script incluso nel bundle.
- Se gli hash diventassero impraticabili, l'alternativa documentata è un sottodominio `docs.openfatture.com`. Richiede un certificato in us-east-1 e una decisione del titolare (piano §6).

## Pubblicazione e deploy

- La funzione viewer-request `SpaRouter` gira anche su `/docs/*`. Lì associa un percorso di cartella o senza estensione al suo `index.html` e non ricade mai sulla SPA. `/docs` e `/docs/` reindirizzano (302) a `/docs/it/` o `/docs/en/` secondo `Accept-Language`, in italiano se non c'è preferenza. Le vecchie `/guida.html`, `/self-hosting-and-sdi.html` e `/sdi-integration-testing.html` reindirizzano in modo permanente (301) alle loro pagine. Le pagine rimaste in `apps/web/public` fanno lo stesso dove CloudFront non c'è.
- `DocsDeployment` carica la build sotto il prefisso `docs/` del bucket web e cancella solo lì. `WebDeployment` esclude `docs/*`, quindi un deploy della SPA non cancella mai la documentazione (test infra «the SPA deployment never prunes docs/»).
- Limiti noti: una pagina assente risponde con il 403 di S3, perché il bucket privato non ha un documento 404 e una pagina d'errore per tutta la distribuzione intercetterebbe anche i file mancanti dell'app. `/docs/*` non è in cache sull'edge (`CachingDisabled`, come l'HTML dell'app); i file con hash di `/docs/_astro/*` potranno avere un comportamento con cache in seguito. Starlight segnala in un avviso la sua collezione facoltativa `i18n`: è innocuo.
