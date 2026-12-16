# App web (`apps/web`)

[English](README.md)

La single-page app di OpenFatture: TanStack Router e Query, React 19, shadcn/ui su Tailwind 4, compilata da Vite e
servita da S3 e CloudFront (`WebDeployment` nello stack App). `npm run dev` nella radice la avvia insieme all'API.

## Prova il percorso RF19

Esegui `npm run dev:pilot` dalla radice e segui [la guida](../docs/src/content/docs/it/guides/forfettario.md). Parti con un server vuoto per vedere la configurazione. In un secondo terminale `npm run pilot:verify` crea una nuova attività tramite HTTP. Il pilota di sviluppo usa un’identità locale e dati temporanei. La demo `/demo` resta isolata nel browser.

Nell’area autenticata i dati dipendono dall’attività selezionata e dalla modalità test. Inizio mostra i totali dei documenti numerati, gli stati da controllare e le fatture recenti. `/profilo` modifica la versione di prova del profilo. L’editor include listino, ricerca dei clienti, verifica XML, invio simulato e correzione degli scarti. Dal dettaglio puoi stampare il riepilogo e riusare i dati come modello. Vedi il [ciclo della fattura](../docs/src/content/docs/it/guides/invoice-lifecycle.md).

## Team e strumenti per sviluppatori

- `/studio` elenca le attività e mostra le cifre di prova consentite. `/team` gestisce [persone e inviti](../docs/src/content/docs/it/guides/team-e-studio.md). `src/features/access` contiene l’editor dei permessi, i ruoli e i controlli di navigazione. L’API verifica ogni operazione.
- `/sviluppatori` apre [Sviluppatori](../docs/src/content/docs/it/api/keys.md). Le chiavi hanno permessi e ambiente propri. Il segreto resta nel dialogo fino alla chiusura e non va salvato nella cache di query o mutazioni. Il percorso per creare sandbox sintetiche è attivo per impostazione predefinita.
- Dalla radice esegui `npm run test:e2e -- tests/browser/teams.spec.ts tests/browser/developers.spec.ts`. Le prove usano un’API locale temporanea con identità separate. Nella demo le notifiche supportano Alt+T, Esc e pulsanti di chiusura tradotti.
- Il plugin Vite in `vite.config.ts` genera la tabella dei conflitti fra classi Tailwind a partire dai sorgenti. `cn.mjs` la usa in sviluppo e produzione. Scrivi le classi per intero per consentirne il rilevamento.

## Struttura

| Percorso | Contenuto |
| --- | --- |
| `src/main.tsx` | Avvio (lingua e `config.json` in parallelo), rotte, il chunk lazy del workspace |
| `src/public-entry.tsx` | Pagina iniziale, accesso, schermate di accesso in attesa e di errore (senza codice del workspace) |
| `src/app/` | La cornice del workspace: `shell.tsx` (un'unica barra laterale per desktop e per il pannello mobile), `workspace.ts` (azienda selezionata, azioni della cornice) |
| `src/features/{overview,documents,clients,payments,connections}/` | Una cartella per schermata, con le sue finestre di dialogo |
| `src/app/signed-in.tsx`, `src/features/{signup,onboarding}/` | L'ingresso di una sessione Cognito (PR-30): l'accettazione dei testi legali, l'onboarding, la pagina dell'attività e la cornice del workspace `/v1` con il banner della modalità test e la navigazione |
| `src/features/invoices/` | Il workspace delle fatture su `/v1` (PR-40), in un chunk proprio: `/fatture` (elenco), `/fatture/nuova` e `/fatture/:id` (l'editor per una bozza, altrimenti la fattura con la cronologia dello stato, l'invio e "Correggi e reinvia"), `/clienti`. `model.ts` traduce il modulo nell'input canonico (un JSON Merge Patch per il `PATCH`), `money.tsx` legge `1.500,00` e `1500.00`, `api-snippet.tsx` è "Vedi come API" con una chiave segnaposto |
| `src/features/legal/` | Le pagine legali `/privacy`, `/termini`, `/dpa` e `/cookie` (PR-24): un piccolo lettore Markdown per i testi della cartella [`legal/`](../../legal/README.md), che un plugin di Vite serve e copia nella build come file semplici in `/legal/<versione>/<documento>.<lingua>.md`, fuori dal bundle JavaScript. `public/status.html` (`/status`) e `public/.well-known/security.txt` sono statici |
| `src/components/app-ui.tsx` | Elementi condivisi del workspace: intestazione di pagina, scheda metrica, finestra di dialogo, campo di modulo, stati vuoto, caricamento ed errore |
| `src/components/locale-switch.tsx` | Il selettore IT/EN su ogni schermata |
| `src/components/ui/` | Primitive shadcn/ui (anche le loro etichette per i lettori di schermo sono tradotte) |
| `src/i18n/` | Cataloghi dei messaggi, glossario, formattazione `Intl`, il componente `<Trans>` |
| `src/api.ts` | Il client della vecchia `/api`, usato dalle schermate finché non passano a `/v1` |
| `src/api/v1-client.ts`, `src/api/v1-schema.ts` | Il client tipizzato di `/v1` e i suoi tipi generati |
| `src/flags.ts`, `src/config.ts` | Feature flag e `config.json` di runtime |
| `src/styles/tokens.css` | Token di design per i due temi |

## Testi e lingue (IT/EN)

Ogni testo visibile sta in `src/i18n/it.json` (la sorgente, che tipizza anche ogni chiave) e in `src/i18n/en.json`
(le stesse chiavi). **Prima l'italiano, sempre anche l'inglese** (ux-benchmark §7.1): l'app parte in italiano,
qualunque sia la lingua del browser, a meno che il visitatore non abbia già scelto l'inglese. Il selettore è su ogni
schermata, pagine pubbliche comprese, e la scelta resta salvata nel browser.

- **Uso:** `const { t, money, date } = useI18n()` nei componenti, e `t()` da `@/i18n` fuori da React. Le chiavi sono
  tipizzate: una chiave sconosciuta fa fallire `tsc`.
- **Segnaposto** nella forma `{name}`; i numeri hanno il raggruppamento della lingua. I **plurali** sono oggetti con
  `one` e `other`, scelti da `Intl.PluralRules` in base a `count`: `t('documents.shown', { count })`.
- **Markup in linea** (`<br/>`, `<accent>…</accent>`, `<code>…</code>`) è reso da
  `<Trans k="…" components={{ br: <br /> }} />`. I parametri non vengono mai interpretati come markup.
- **Gli errori mostrati a schermo** si lanciano come `LocalizedError(key)`; `errorMessage(error)` li scrive nella
  lingua corrente, così una schermata di errore segue un cambio di lingua successivo. Anche `ApiError` (vecchia `/api`)
  e `DemoError` (demo nel browser) sono `LocalizedError`.
- **I termini** seguono `src/i18n/glossary.json` (il glossario bilingue della ricerca UX, §7.12): un messaggio che usa
  un termine italiano usa il corrispondente inglese. Lo verifica `test/i18n.test.ts`, insieme alla parità di chiavi,
  segnaposto, plurali e markup tra i due cataloghi.
- **Lint:** `npm run lint` esegue la regola `openfatture/no-literal-ui-text` (`eslint-rules/`). Rifiuta testo nel JSX
  (concatenazioni di stringhe comprese), nelle prop visibili all'utente (`aria-label`, `placeholder`, `title`,
  `label`, `description`, `text`, …), nel `value` o `defaultValue` che un campo mostra, nelle chiamate di notifica
  (`notify`, `toast.*`, `notifyToast.*`, i messaggi di `toast.promise`) e nelle frasi passate a `Error`, `TypeError`,
  `RangeError`, `ApiError` e `DemoError`. I valori di opzioni e toggle, che sono codici, passano. I nomi del marchio e
  dei servizi SdI, che non cambiano, sono ammessi in `eslint.config.js`. La regola non vede le stringhe dentro
  semplici oggetti (una tabella di etichette) né le etichette predefinite di una libreria: le coprono la revisione e
  i controlli e2e.
- **Ogni catalogo è un chunk a sé:** un visitatore ne scarica uno, prima del primo rendering. Se un cambio di lingua
  non riesce a caricare l'altro (una scheda aperta prima di un deploy, il cui vecchio chunk non esiste più, oppure
  nessuna rete), la scelta viene salvata e la pagina si ricarica.
- **Aggiungere un messaggio:** aggiungi la chiave a `it.json` e a `en.json` (stessi segnaposto, forme plurali e
  markup), usala con `t()`, poi esegui `npm test -w @openfatture/web` e `npm run lint`.

**Testi inviati dalla vecchia `/api`.** La vecchia `/api` scrive testi fissi in italiano. L'app non li mostra mai così
come arrivano quando può scriverli da sé:

- i tre canali noti (`sdi-channel`, `sdicoop`, `conservation`) sono scritti dal catalogo in base al loro id;
- le voci di attività sono scritte dai loro campi strutturati (`type`, `number`, `clientName`, `status`);
- il dettaglio di una richiesta massiva è scritto dal suo stato;
- gli errori sono scritti dal loro `code` stabile (`CLIENT_EXISTS`, `OVERPAYMENT`, …); un codice sconosciuto si legge
  "richiesta non riuscita" con il suo stato. Il messaggio dell'API, in inglese, non viene mai mostrato;
- una richiesta rimasta senza risposta (offline, DNS, un rifiuto CORS) si legge "connessione non riuscita"
  (`errors.network`, codice `NETWORK_ERROR`, stato 0), non con il "Failed to fetch" inglese del browser.

Il testo del server che l'app non sa scrivere (un canale che non conosce, una voce di attività di un'API meno
recente) è mostrato così come arriva e marcato `lang="it"`. L'API `/v1` negozia `Accept-Language`, quindi il limite
sparisce man mano che le schermate passano a `/v1`.

**La demo nel browser** scrive le proprie descrizioni dei canali, voci di attività, dettagli delle richieste massive ed
errori nella lingua della pagina nel momento in cui li legge, quindi seguono un cambio di lingua. I suoi dati di
esempio (note dei documenti, descrizioni delle righe, riferimenti degli incassi) sono scritti nella lingua attiva
quando la demo parte o viene ripristinata; come i dati inseriti dal visitatore, non cambiano con un cambio di lingua
successivo.

**Formattazione.** `money(cents)`, `compactMoney(euros)`, `number(n)` e `date(value, style)` usano `Intl` con `it-IT`
o `en-GB`. Gli importi raggruppano sempre le migliaia (`1.464,00 €`, `€1,464.00`), come nelle fatture italiane. Una
data civile (`YYYY-MM-DD`, le date fiscali) è formattata come quel giorno di calendario in ogni fuso orario; un
istante (un timestamp ISO) è mostrato nell'ora di Europe/Rome. Stili di data: `dayMonth` (`12 nov`), `long`, `month`,
`monthYear` (`novembre 2026`, letto per intero nel nome accessibile del grafico), `monthYearShort` e `numeric`.

## Feature flag

`flag('name')` legge `features` in `config.json`. Registra un flag con il suo valore predefinito in `FLAG_DEFAULTS`
(`src/flags.ts`) prima di usarlo: un flag assente vale il predefinito (spento, salvo `invoices.editor`, acceso perché la PR-40 chiude M1), così un nuovo flusso resta spento finché la
configurazione distribuita non lo accende (piano §8.0). I nomi con il punto leggono oggetti annidati (`onboarding.pathS`
→ `{"onboarding": {"pathS": true}}`); un valore che non è un booleano JSON torna al predefinito, con un avviso.

## Il client tipizzato di `/v1`

`npm run openapi:web` genera `src/api/v1-schema.ts` da `openapi/openapi.v1.yaml` (eseguilo dopo
`npm run openapi:gen`); la CI fallisce se il file non è aggiornato (`npm run openapi:web:check`). `v1()` restituisce un
client openapi-fetch che invia `OpenFatture-Version`, la lingua della pagina come `Accept-Language`, l'azienda
selezionata come `OpenFatture-Company` e il token di sessione, e `OpenFatture-Mode: test` quando il workspace sceglie la
modalità (`selectMode`, PR-40). `unwrap(call)` restituisce i dati o lancia `V1ProblemError` con il problema RFC 9457; anche una
richiesta rimasta senza risposta ne lancia uno, con il codice `network_error`:

```ts
const me = await unwrap(v1().GET('/v1/me'));
```

Nella demo pubblica nel browser `v1()` non invia nulla: ogni chiamata fallisce con il codice `demo_offline` prima che
`fetch` parta, così una schermata che passa a `/v1` mantiene la promessa della demo ("nessuna richiesta lascia la
pagina"). Prevedi prima un percorso per la demo.

## Token di design

Colori, raggi e font sono definiti una sola volta, per i due temi, in `src/styles/tokens.css`; i componenti usano i
nomi semantici. `test/tokens.test.ts` calcola da quel file il contrasto WCAG di ogni coppia di testo nei due temi
(4,5:1).

## Accessibilità e budget

- `npm run test:e2e` esegue axe (tag WCAG 2.2 A/AA) in italiano e in inglese (`tests/browser/i18n.spec.ts`) su: la
  pagina iniziale e quella di accesso; le cinque schermate del workspace della demo nel browser; le finestre nuovo
  documento, documento, nuovo cliente, registra incasso e richiesta massiva; una notifica; la pagina non trovata; il
  menu mobile; le schermate Panoramica e Canali con la scheda di prontezza SdI, da utente autenticato (con una `/api`
  simulata); le schermate di accesso in attesa e di errore all'avvio. Verifica anche che nessuna chiave del catalogo,
  nessuna frase dell'altra lingua e nessuna etichetta inglese di una libreria arrivi a schermo, che ogni schermata del
  workspace si adatti a 320 px, e il selettore di lingua (focus da tastiera, ricarica quando l'altro catalogo non
  esiste più, scelta ricordata, rotta e azienda mantenute). Le altre specifiche del browser usano la lingua predefinita
  del browser: l'app parte in italiano.
- `tests/browser/invoices.spec.ts` percorre il cammino M1 su un telefono da 390 px con la tastiera (ogni controllo usato con i tasti sull'elemento che il test mette a fuoco, con passi di Tab reali verificati dove la vista cambia; un cliente da una
  partita IVA incollata con VIES, l'anteprima con il bollo e la rivalsa INPS, il file di prova, la finalizzazione, uno
  scarto simulato, "Correggi e reinvia" con lo stesso numero, il tentativo 2 consegnato, il download dell'XML) e
  controlla l'editor, il modulo cliente, la finestra di finalizzazione e ogni stato della fattura a 1280 px nelle due
  lingue, con axe, e una fattura scartata, una nuova fattura e `/clienti` a 390 px nelle due lingue (axe, nessuno
  scorrimento laterale). La sua `/v1` è simulata in `tests/browser/support/invoices-api.ts`, che deriva ogni bozza con il
  motore di dominio.
- `npm run web:budget` (parte di `npm run check`) confronta due dimensioni gzip con `bundle-budget.json`, ciascuna al
  massimo 15 KiB sopra la base registrata (la build della PR-40; prima la build della PR-30; fino alla PR-30, main prima della PR-16): ciò che scarica un visitatore (ogni file JS e CSS, un solo catalogo) e
  il primo caricamento (i file che `index.html` richiama e il catalogo italiano). Il totale di tutti i file, con
  entrambi i cataloghi, viene stampato ma non bloccato. `npm run web:budget -- --record <ref>` riscrive la base dalla
  build corrente; una PR che lo fa ne spiega il motivo.
