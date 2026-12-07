# Roadmap di OpenFatture: sintesi in italiano

> **English:** the complete plan is in [roadmap.md](roadmap.md). This page is an Italian summary of it.

Questa pagina riassume il piano di prodotto v2 (30 novembre 2026). Il testo completo, in inglese, è in [roadmap.md](roadmap.md); le decisioni sono registrate come ADR in [`docs/adr/`](adr/README.md); l'avanzamento è seguito nella [issue #2](https://github.com/mlenarciak/openfatture/issues/2). In caso di differenze fa fede la versione inglese.

## Cosa costruiamo

OpenFatture è una piattaforma open source di fatturazione elettronica italiana (FatturaPA via SdI), pensata prima di tutto come API. Esiste in due forme:

- un **servizio ospitato** multi-azienda su `openfatture.com`. Le fatture reali partono dal primo giorno con il caricamento guidato su Fatture e Corrispettivi, e tramite Aruba quando l'azienda è verificata e collegata;
- un'**installazione in proprio** per una sola azienda, in Docker, che trasmette via PEC o con il caricamento manuale.

Il punto di forza è un'**API consapevole del regime fiscale**. Un forfettario indica il cliente e qualche riga; il server ricava tutti i campi fiscali (RF19, aliquota 0% con Natura N2.2, le diciture obbligatorie, il bollo virtuale quando dovuto, la rivalsa INPS 4% se scelta (solo Gestione Separata, predefinita: no), nessuna ritenuta) e spiega ognuno in `defaults_applied[]`. Una **sandbox deterministica** riproduce gli esiti SdI con i codici reali.

**Quattro percorsi alla registrazione:** forfettario (F), ditta individuale o professionista in regime ordinario (O), società, studio associato o ente (S), sviluppatore (D, solo sandbox con identità sintetiche). Il segmento cambia valori predefiniti, cruscotto, checklist AdE e domande di onboarding, non il contratto dell'API ([ADR-0015](adr/0015-four-card-onboarding-fork.md)).

## Come leggere le affermazioni fiscali

| Etichetta | Significato |
| --- | --- |
| **[V]** | Verificata su una fonte primaria (legge, documento AdE o INPS, XSD o specifica ufficiale) |
| **[S]** | Concordata da più fonti secondarie |
| **[U]** | Incerta. Non si scrive mai nel codice come regola fissa: è un valore predefinito configurabile, con un avviso visibile, ed è elencata nel registro delle incertezze (§3.9 della roadmap) |
| **[P]** | Legge in attesa di approvazione, non in vigore al 30/11/2026 |

Regola del piano: quando correttezza fiscale e ampiezza delle funzioni sono in conflitto, vince la correttezza. Nulla di [U] o [P] si applica in silenzio.

## Traguardi (milestone)

| Milestone | PR | Criterio di uscita |
| --- | --- | --- |
| **M0 Sicurezza** | PR-01, 02, 04, 05, 06, 07 | Strumenti di deploy in uso; gli allarmi raggiungono una persona; identità SES verificata; sovrapposizione dei pin pronta |
| **M1 Scheletro funzionante** | PR-03, 08, 09, 10, 11, 13, 14, 15, 16, 18, 19, 20, 21, 22, 25, 26, 28, 30, 31, 35, 40 | In produzione un forfettario invitato si registra, completa il percorso F, crea una bozza, la vede in anteprima, la finalizza, la invia in sandbox e vede `delivered`, sia via API sia dall'app web |
| **M2 Superficie per sviluppatori** | PR-12, 29, 36, 41, 46, 53 | Quickstart per sviluppatori verde in CI; chiavi, idempotenza, webhook, SDK, CLI, MCP |
| **M3 Emissione completa** | PR-17, 32, 33, 37, 38, 39, 47, 48 | Percorsi O e S, sezionali e note di variazione, team e approvazioni, PDF e regole email, cruscotto |
| **M4 Ricezione** | PR-23, 42, 49, 54 | Importazione, posta in arrivo, acquisti dall'estero, autofatture |
| **M5 Live** | PR-24, 27, 34, 43, 44, 45, 50, 51, 55, 58 | Pagine legali; verifica della P.IVA; invio manuale live; attivazione; percorso Aruba da DEMO a produzione; operatività di base |
| **M6 Documentazione, installazione in proprio, pulizia** | PR-52, 56, 57, 59, 60, 61 | Documentazione IT/EN completa; installazione Docker con PEC; codice legacy rimosso |

Il piano conta **61 PR in 13 ondate**. Ogni PR lascia `main` verde e rilasciabile; le risorse con stato cambiano solo in modo additivo, e ogni modifica con stato si rilascia da sola, con l'approvazione del proprietario sul diff salvato.

## Scadenze

- **5 dicembre 2026, 10:24:02 UTC:** scade il certificato del peer SdI TEST fissato nel gateway. Dopo quel momento le chiamate SdI TEST falliscono finché il pin non viene ruotato. PR-06 aggiunge il supporto ai pin sovrapposti; il certificato sostitutivo arriva dal kit di accreditamento ed è un compito umano ([ADR-0009](adr/0009-sdi-test-stack-and-desired-count.md)). Se non arriva in tempo si accetta il fermo del TEST: prima di PR-06 il task del ricevitore resta attivo e, dopo la scadenza, rifiuta ogni chiamata; dopo PR-06 si porta `sdiReceiverDesiredCount` a 0 con un deploy SdiTest approvato dal proprietario. Il servizio ECS non si modifica mai a mano.
- **1 gennaio 2027:** il Testo Unico IVA (D.Lgs. 10/2026) e il nuovo TUIR (D.Lgs. 117/2026) cambiano i riferimenti normativi stampati in fattura. Il commercialista sceglie la dicitura (U-01); fino ad allora resta la dicitura AdE 2026.
- **11 gennaio 2027:** entrano in vigore l'XSD 1.2.4, le regole SdI 1.8.5 e l'Elenco controlli 2.1. Lo schema si sceglie in base alla **data di ricezione prevista**. Il codice regime RF21 si accetta solo da quella data e non riguarda i forfettari.
- **DDL Bilancio 2027:** le modifiche al forfettario sono **[P]**. Il motore supporta soglie separate, ma si usano solo i valori 2026 fino alla pubblicazione in Gazzetta Ufficiale.

## Regole di processo per ogni PR (§8.0)

- **Partenza:** `git fetch origin` e un branch da `origin/main`; `npm run baseline` (PR-02) fallisce se il branch non discende da `origin/main` o se ci sono modifiche estranee.
- **Branch e descrizione:** branch `feat/pr-NN-<slug>`, un worktree per PR. La descrizione contiene: obiettivo, ambito, fuori ambito, rilievi della revisione affrontati, fonti fiscali, prove dei test, **impatto sul deploy** (sintesi del diff CloudFormation, checklist delle risorse con stato, approvazione del proprietario sì/no), documentazione IT/EN.
- **Dimensione:** obiettivo ≤ 800 righe modificate, esclusi file generati, fixture e lockfile.
- **Prima del merge:** CI verde (`npm run check`, build Docker, `sdi:check`, `test:integration`, `infra:synth` con il test dei cicli tra stack, e2e, più i controlli che arrivano nel tempo) e una revisione avversariale completata e risolta. Finché il repository è privato questi controlli sono procedurali e obbligatori ([ADR-0011](adr/0011-procedural-merge-gating.md)).
- **Lockfile:** i conflitti si risolvono con rebase e `npm install`, mai a mano. La CI usa `npm ci --ignore-scripts` (da PR-02 per il workflow principale).
- **Feature flag:** ogni flusso visibile che attraversa più PR sta dietro un flag in `config.json`, così `main` non mostra mai un percorso a metà.
- **Contenuti fiscali:** ogni regola ha una citazione nel codice (`source_url`) e un test; le voci [U] compaiono nel registro e nell'interfaccia.
- **Accessibilità:** le PR web eseguono axe in entrambe le lingue; PR-30, PR-32, PR-40 e PR-55 richiedono anche un passaggio manuale registrato con lettore di schermo (VoiceOver e NVDA) sui flussi che toccano.
- **Documentazione:** le modifiche visibili agli utenti includono documentazione IT ed EN nella stessa PR, una volta pronto il sito della documentazione (PR-12); altrimenti si apre una issue di tracciamento.

### Confine dei deploy

Il testo di riferimento è la sezione [Deploy boundary](deployment.md#deploy-boundary) del registro di deploy.

- Si rilascia **solo** con `npm run deploy:prod`, da un `cdk synth` congelato e dopo un `cdk diff` salvato e allegato alla PR. Niente `--hotswap` né `--express`.
- **Finché PR-02 non è integrata** `npm run deploy:prod` non esiste: non si eseguono mai `npm run infra:deploy`, `npm run deploy` o `cdk deploy '*'` sulla produzione. Si sintetizza il contesto di produzione completo in una cartella congelata, si salva il `cdk diff --app <cartella>` e si rilascia uno stack alla volta con `cdk deploy <stack> --app <cartella> --exclusively` ([percorso provvisorio](deployment.md#until-pr-02-merges)).
- Il preflight (PR-02) classifica il diff e si blocca su: sostituzione o cancellazione di un ID logico protetto (`Ledger`, `DataKey`, `Artifacts`, `Outbox`, `OutboxDeadLetters`, `Users`, `UsersV2`, `Workspace`, `FiscalArchive`, `Backups`, `ProviderInbox`, l'identità SES e, nello stack SdiTest, `InboxKey`, `Inbox` e `IngressLogs`); rimozione di un export in uso; modifica del contesto del dominio; un ciclo tra stack. Dalla PR-11 blocca anche ogni modifica del bucket `Artifacts` già rilasciato (congelato), una policy, un access point o una notifica su un bucket protetto definiti fuori dal suo costrutto, e una retention predefinita.
- **Gli agenti possono rilasciare** un diff che tocca solo lo stack App e gli asset web, dopo il preflight e l'approvazione del revisore sul diff salvato. Lo script risponde da solo alla richiesta di conferma di CloudFormation sugli ampliamenti dei permessi solo per questi diff App, e mai per quelli riservati al proprietario; negli altri casi risponde una persona, dopo l'approvazione del proprietario.
- **Serve l'approvazione del proprietario** sul diff salvato per:
  - gli stack Data, Identity o SdiTest, qualsiasi record Route 53 e qualsiasi impostazione Cognito;
  - l'apertura o la chiusura delle registrazioni;
  - un diff App che CDK segnala come ampliamento di sicurezza e che tocca credenziali fiscali: i segreti `openfatture/<stage>/aruba/<env>/*`, `openfatture/<stage>/session-cookie-key`, le loro policy di risorsa e i permessi su `DataKey` o `FiscalArchive` (il preflight verifica i permessi dalla PR-11: il primo scrittore App di `FiscalArchive` richiede il proprietario);
  - in qualsiasi stack, ogni modifica che può esporre un segreto (verificata dal preflight dalla PR-19): una risorsa Secrets Manager aggiunta, modificata o rimossa, un nuovo riferimento dinamico a un segreto, una funzione che passa a un ruolo autorizzato a leggere segreti, un nuovo permesso Secrets Manager;
  - ogni modifica di `arubaEnabled` o della configurazione e degli endpoint di un trasporto live, compresa la riattivazione dopo una disattivazione, non solo la prima attivazione.
- **Una PR con un GSI si rilascia da sola**; il deploy Data successivo aspetta che l'indice sia `ACTIVE`. Lo stack Data si pianifica e distribuisce da solo (`--stacks Data`, senza nient'altro della tabella o del suo stack: `gsi-alone`), e la PR si integra solo quando il proprietario può distribuirla subito. `AWS_PROFILE=dlt npx tsx scripts/wait-gsi-active.ts <indice>` attende lo stato `ACTIVE` ed esegue una query di prova. Il deploy Data successivo, e ogni deploy che concede a un ruolo un indice, attende che ogni indice sia `ACTIVE` (`indexes-active`); la parte App della PR (i permessi sull'indice) si distribuisce dopo (dalla PR-18). Anche una modifica del TTL si rilascia senza altre modifiche di risorse del suo stack (esclusi gli output e un nuovo stream con il solo tipo di vista sulla stessa tabella) né modifiche di Conditions, Mappings, Parameters o Transform del template, né in un template con un Transform o un `Fn::Transform` (una macro si riesegue a ogni aggiornamento), e le impostazioni di TTL e del tipo di vista dello stream devono essere valori letterali (regola `ttl-alone`, dalla PR-14): DynamoDB accetta un cambio di TTL all'ora per tabella, quindi un aggiornamento fallito non potrebbe annullarlo. I deploy partono solo da `origin/main`: ogni modifica Data in sospeso (oggi i bucket della PR-11) va distribuita prima che venga integrata una PR che cambia un TTL, e nessun'altra modifica Data (compreso l'aggiornamento di una dipendenza che cambia il synth dello stack Data) viene integrata finché quella modifica del TTL non è distribuita. I deploy Data sono in serie: PR-05 → PR-11 → PR-14 → PR-18 → PR-26 → PR-51.
- **Non cambiano mai:** gli ID dei costrutti delle risorse con stato, gli schemi delle chiavi DynamoDB e gli attributi immutabili di un pool Cognito esistente. Un disegno diverso richiede una risorsa nuova (come il pool `UsersV2`) e il preflight rifiuta ogni sostituzione.
- **I pin di fiducia SdI TEST** cambiano solo con il deploy di rotazione revisionato e approvato dal proprietario (OPS-C, PR-06).

## Decisioni

| ADR | Decisione | Stato |
| --- | --- | --- |
| [0001](adr/0001-aws-account-placement.md) | Sviluppo e fase pilota su invito nell'account AWS attuale; il proprietario decide su un account dedicato prima di aprire le registrazioni | Accettata (provvisoria) |
| [0002](adr/0002-hosted-live-transports.md) | Invio reale ospitato: `manual` predefinito, `aruba` su richiesta; il canale SdI dell'operatore resta in TEST | Accettata |
| [0003](adr/0003-aruba-binding-routes.md) | Entrambe le modalità di collegamento Aruba (A: cedente aggiuntivo, B: delega), sempre con P.IVA verificata | Accettata; predefinita per terzi in revisione legale |
| [0004](adr/0004-identity-stack-and-cognito-pool-v2.md) | Nuovo pool Cognito in un nuovo stack Identity, con SES verificato prima | Accettata |
| [0005](adr/0005-test-and-live-partitions.md) | Partizioni test e live per azienda; test isolato dal mondo reale; live solo dopo attivazione | Accettata |
| [0006](adr/0006-single-table-key-design.md) | Tabella unica `Ledger`, chiavi dai pattern di accesso, GSI1 e GSI2, unicità con elementi di guardia | Accettata |
| [0007](adr/0007-aruba-rate-budget-and-tenant-ceiling.md) | Niente NAT; limiti Aruba applicati globalmente; invio sempre in coda; tetto dichiarato di aziende e fatture | Accettata |
| [0008](adr/0008-aruba-callbacks-rest-api-to-s3.md) | Notifiche Aruba tramite REST API che scrive direttamente su S3 | Accettata |
| [0009](adr/0009-sdi-test-stack-and-desired-count.md) | Si mantiene lo stack SdI TEST, con controllo del numero di task | Accettata |
| [0010](adr/0010-docs-path-and-regional-rest-api.md) | Documentazione su `openfatture.com/docs` con CSP a hash; API su REST API regionale con WAF | Accettata |
| [0011](adr/0011-procedural-merge-gating.md) | Controlli prima del merge procedurali finché il repository è privato | Accettata |
| [0012](adr/0012-no-fatture-in-cloud-api.md) | Nessun uso delle API di Fatture in Cloud; migrazione solo tramite file | Accettata |
| [0013](adr/0013-money-as-decimal-strings.md) | Importi come stringhe decimali nell'API, interi BigInt all'interno | Accettata |
| [0014](adr/0014-versioned-rule-packs.md) | Parametri fiscali in *rule pack* versionati, mai nel codice dei gestori | Accettata |
| [0015](adr/0015-four-card-onboarding-fork.md) | Onboarding con quattro schede e un solo contratto API | Accettata |
| [0016](adr/0016-v1-1-deferrals.md) | Rinvio alla v1.1 di PA, MCP remoto, PEC ospitata, Aruba proprio, SdI diretto, TD16 e RF02 | Accettata |
| [0017](adr/0017-account-layer-and-platform-model.md) | Livello account sopra le aziende, chiavi d'account e link di attivazione | Accettata |
| [0018](adr/0018-vat-ownership-verification.md) | Verifica del controllo della P.IVA prima di invio automatico, email a terzi e instradamento in ingresso | Accettata |
| [0019](adr/0019-invite-only-sign-up.md) | Registrazione solo su invito fino a onboarding, pagine legali e decisione sull'account | Accettata |
| [0020](adr/0020-session-token-handler.md) | Gestore di sessione con cookie di refresh HttpOnly cifrato | Accettata |
| [0021](adr/0021-storage-classes-and-retention.md) | Classi di archiviazione: blocco solo per gli originali fiscali live | Accettata |
| [0022](adr/0022-licence-and-publication.md) | Licenze Apache-2.0 / AGPL-3.0-or-later; repository pubblico dopo M1 | **Proposta: decide il proprietario** |
| [0023](adr/0023-npm-scope-and-publishing.md) | Scope npm `@openfatture`, pubblica solo il proprietario | **Proposta: decide il proprietario** |
| [0024](adr/0024-cli-binary-name.md) | Comando della CLI `ofa` (nome di lavoro) | **Proposta: decide il proprietario** |
| [0025](adr/0025-pilot-pricing.md) | Gratis durante la fase pilota; costo Aruba per cedente a carico dell'operatore | **Proposta: decide il proprietario** |
| [0026](adr/0026-self-host-v1.md) | Installazione in proprio: Docker, OIDC, adattatori sandbox, manual e PEC | Accettata |

## Dipendenze umane e domande aperte

Gli agenti non possono risolvere queste voci; ognuna blocca solo la parte che la richiede (§9.3 della roadmap):

- **Aruba:** credenziali DEMO, tier del Premium, modello commerciale per clienti terzi, semantica del codice 0034, destino delle fatture che arrivano a `KRRH6B9` prima che il cedente sia attivo.
- **Certificato SdI TEST** sostitutivo, dal kit di accreditamento.
- **Account AWS** (ADR-0001), prima di aprire le registrazioni.
- **Legale:** il soggetto che gestisce `openfatture.com` (titolare del trattamento), la proprietà dei dati nella Route A, l'adeguatezza della verifica dell'operatore, la licenza e i termini per i contributori.
- **Commercialista:** conferma dei valori predefiniti incerti U-01…U-25, prima dei percorsi automatici live.
- **Proprietario:** licenza e pubblicazione, organizzazione npm, nome della CLI, prezzo della fase pilota (ADR-0022…0025), email degli allarmi e casella di supporto.

## Definizione di "fatto" per la v1 (in breve)

- Tutte le 61 PR integrate con CI verde e revisioni risolte; produzione rilasciata senza sostituire risorse protette.
- Percorso M1 superato in produzione da un forfettario della fase pilota; prima fattura reale consegnata tramite il percorso manuale.
- Uno sviluppatore nuovo ottiene una chiave sandbox senza identità fiscale e completa il quickstart in ≤ 10 minuti usando solo la documentazione.
- Parità IT/EN di interfaccia, documentazione, email e PDF; WCAG 2.2 AA verificato con axe e con passaggi manuali con lettore di schermo.
- Il registro delle incertezze fiscali è pubblicato nella documentazione e visibile nell'interfaccia.
- Le registrazioni restano **solo su invito** finché le tre condizioni di apertura non sono soddisfatte.
