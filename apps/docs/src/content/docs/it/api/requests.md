---
title: Richieste, sessioni e permessi
description: Scegli URL e versione, verifica l’identità, seleziona l’attività e scorri elenchi con cursori.
sidebar:
  order: 2
---
Per una prima chiamata completa segui la [prova locale](/docs/it/api/quickstart/). Il contratto [OpenAPI](/docs/openapi.v1.yaml) usa come origine ospitata `https://api.openfatture.com`. Negli esempi locali l’origine è `http://127.0.0.1:3001`. Aggiungi il percorso `/v1/…` una volta sola. Le rotte `/api/…` appartengono all’applicazione precedente.

## Una richiesta con sessione

Questo è un messaggio HTTP illustrativo per il server locale. Sostituisci `cmp_…` con l’ID restituito alla creazione. Usa `Bearer demo` solo nel pilota locale. Per inviare un corpo JSON aggiungi `Content-Type: application/json`.

```http
GET /v1/invoices?limit=25 HTTP/1.1
Host: 127.0.0.1:3001
Authorization: Bearer demo
OpenFatture-Version: 2026-12-01
OpenFatture-Company: cmp_…
OpenFatture-Mode: test
Accept-Language: it
```

- Specifica `OpenFatture-Version` per fissare il contratto. Al momento è disponibile `2026-12-01`. Una versione sconosciuta produce `400 unsupported_version`.
- `Accept-Language` controlla messaggi di errore e campi tradotti. Usa `it` o `en`, il valore predefinito. I codici restano stabili. Conserva `Request-Id` per l’assistenza.
- Usa stringhe decimali con il punto per gli importi (`"1000.00"`), date `YYYY-MM-DD` e stringhe per CAP, numeri fiscali e numeri di fattura. Conserva gli zeri iniziali. Gli ID sono opachi.
- Nel servizio ospitato usa un **access token** della sessione nell’intestazione `Authorization: Bearer …`. Non usare l’ID token. Tieni i token fuori da URL, log, repository e schermate condivise. Gli esempi copiati dall’app contengono un segnaposto al posto della credenziale ma possono contenere dati della fattura.

:::note[Chiavi API]
Per le integrazioni [scegli una chiave con permessi specifici](/docs/it/api/keys/). Le chiavi operative definiscono la modalità. Le chiavi di gestione amministrano solo gli accessi. Le pagine di ogni operazione indicano il permesso minimo e le eventuali condizioni aggiuntive.
:::

## Registra una chiamata API

Dal tuo server puoi richiedere la registrazione di una singola chiamata con una [chiave operativa aziendale](/docs/it/api/keys/). Inizia con un’attività di fantasia e una chiave di test. Nell’esempio HTTP i puntini indicano la chiave custodita sul server.

```http
GET /v1/me HTTP/1.1
Host: api.openfatture.com
Authorization: Bearer of_test_…
OpenFatture-Version: 2026-12-01
OpenFatture-Trace: record
```

Conserva il `Request-Id` della **risposta**. Un titolare o amministratore può usare una sessione con `OpenFatture-Company` e `OpenFatture-Mode: test` per [cercare l’ID](/docs/it/api/operations/retrieve-request-log/) o [consultare le chiamate recenti](/docs/it/api/operations/list-request-logs/). Per le chiamate di produzione usa `live`. Le chiavi non possono leggere il registro.

- `GET /v1/request_logs?method=POST&status=422&operation_id=createInvoice` trova gli errori di validazione delle bozze. Aggiungi `api_key_id=key_…` per un singolo ID pubblico della chiave. I filtri sono esatti e si applicano insieme. Mantienili quando passi `cursor`. Anche una pagina vuota può avere un `next_cursor`.
- Per sette giorni il registro mostra l’ID della richiesta assegnato dal server, azienda, modalità, ID pubblico della chiave, metodo HTTP, ID dell’operazione OpenAPI, versione API, stato, durata sul server, indicatore di ripetizione, orari di registrazione e scadenza. Esclude percorsi, parametri URL, indirizzi IP, contenuti delle richieste e delle risposte, testi degli errori e segreti. `idempotent_replayed` indica soltanto la presenza di `Idempotent-Replayed: true`.
- La registrazione è facoltativa per ogni chiamata. Comprende le risposte positive e alcuni errori dopo l’autenticazione, ad esempio quelli di validazione. Sono esclusi percorsi pubblici, credenziali non valide, chiavi dell’account o di gestione e chiamate con sessione. Se la registrazione fallisce può mancare anche una chiamata riuscita. Il registro non influisce su fatture, conteggi di utilizzo o log operativi esistenti.
- Una voce assente o un `404` non dimostrano che l’operazione sia fallita. Prima di ritentare una scrittura controlla la risorsa e usa [la stessa chiave di idempotenza e lo stesso contenuto](/docs/it/api/errors/). Per chiedere aiuto condividi soltanto ID della richiesta, ambiente, operazione, stato e una breve descrizione.

## Accesso dell’app ospitata

1. L’app avvia l’accesso gestito con PKCE. Al ritorno verifica `state` e scambia `code` e `code_verifier` con [POST /v1/session](/docs/it/api/operations/create-session/). Questa rotta non riceve la password o il codice a sei cifre.
2. Le tre rotte di sessione richiedono l’origine web configurata, `OpenFatture-CSRF: 1` e le credenziali del browser (`credentials: "include"`). L’app mantiene i token in memoria. Il server imposta il cookie di rinnovo HttpOnly `__Host-of_rt`.
3. [POST /v1/session/refresh](/docs/it/api/operations/refresh-session/) rinnova i token e ruota il cookie. Coordina le schede per evitare rinnovi simultanei. Con `401 session_expired` torna all’accesso.
4. [POST /v1/session/logout](/docs/it/api/operations/delete-session/) risponde `204` senza corpo. Svuota memoria e cache del profilo. Un access token già emesso può restare valido fino alla propria scadenza.

Con [GET /v1/me/consents](/docs/it/api/operations/retrieve-my-consents/) verifica le versioni correnti. Registra solo le scelte esplicite della persona, inclusa l’approvazione separata delle clausole. In caso di `legal_version_outdated` ricarica i testi prima di richiedere la conferma.

## Scegli account, attività e modalità

| Operazione con sessione | Contesto |
| --- | --- |
| `GET /v1/meta/rules`, `GET /v1/meta/sandbox`, `GET /v1/meta/codes/natura` | Pubbliche. Nessun identificativo richiesto. |
| [GET /v1/me](/docs/it/api/operations/retrieve-me/), consensi, strumenti FatturaPA e ricerca IVA | Credenziale. Nessuna attività richiesta. |
| [GET /v1/companies](/docs/it/api/operations/list-companies/) e creazione | Livello account. Con più account indica `account` nella query della lista o nel corpo della creazione. |
| `/v1/api_keys` e azioni sulle chiavi | Sessione con `OpenFatture-Company` o una chiave di gestione autorizzata. Ometti la modalità. |
| `/v1/companies/{id}` | Attività nel percorso. Se manca la modalità, si usa quella di origine. Specifica `test` per chiarezza. |
| `/v1/company`, profilo, clienti, listino, fatture, preventivi e simulatore | Sessione con `OpenFatture-Company` e `OpenFatture-Mode`. Nessuna selezione implicita. |

Leggi `memberships.companies` in `/v1/me` anche se la lista degli account è vuota. Una persona può avere accesso diretto a una sola attività. Prima di scrivere controlla [GET /v1/company](/docs/it/api/operations/retrieve-current-company/) e il profilo di test. Separa la cache per utente, attività e modalità. Interrompi la prova se una risorsa restituisce `livemode: true`.

| Ruolo nell’attività | Operazioni in modalità test |
| --- | --- |
| `viewer`, `accountant` | Lettura, anteprima e validazione |
| `member` | Controlla `scopes`. Di norma un nuovo collaboratore prepara bozze e consulta attività, clienti e listino. Può eliminare solo le proprie bozze. I ruoli precedenti senza `scopes` conservano i permessi operativi e la modifica del profilo di test. |
| `approver` | Gestisce clienti, listino e fatture, incluso l’invio. Non modifica il profilo di test. Nel progetto pilota non c’è un flusso di approvazione separato. |
| `admin`, `owner` | Anche impostazioni dell’attività e invio, entro i vincoli di stato e modalità |

Un ruolo sull’account conferisce anche i poteri di amministrazione sulle sue attività per queste operazioni. Il server decide i permessi a ogni richiesta. Una sandbox ha solo la modalità test. Per [inviare in produzione tramite SdICoop](/docs/it/api/sdicoop/) occorre prima che l’operatore abiliti l’attività.

## Verifica un’azienda in produzione

Chi ha una sessione può chiamare [GET /v1/live_workspace](/docs/it/api/operations/retrieve-live-workspace/) con `OpenFatture-Company` e `OpenFatture-Mode: live`. La risposta indica persona, azienda, account, ruolo effettivo, eventuali permessi specifici e scadenza. La verifica riguarda il collegamento diretto attivo per i profili personali RF19 e le S.r.l. in regime ordinario supportati. L’amministrazione dell’account resta indipendente da un incarico a termine nell’azienda.

- Chi legge solo le fatture ricevute o solo i [preventivi](/docs/it/api/quotes/) può verificare l’accesso senza ricevere profilo fiscale, partita IVA, codice fiscale, canale di ricezione o documenti di attivazione. Senza il permesso di leggere l’azienda `profile_version` vale `null`.
- Dopo una pausa o prima di una decisione, confronta `revision`, azienda, persona e incarico. Se cambiano, ricarica e ricontrolla. In caso di 403, 404 o 409 interrompi l’operazione e verifica ruolo, ambiente o collegamento. Il valore di confronto non attribuisce permessi.
- Ogni risorsa continua a verificare i propri permessi. Chiavi API, sandbox, sessioni di prova e persone prive di sezioni leggibili non possono accedere alla schermata. Le integrazioni continuano a usare le operazioni autorizzate. La verifica non abilita l’invio e non registra il codice destinatario.

## Dare accesso a una sola attività

Per gestire i ruoli dalla dashboard, consulta [Persone e vista studio](/docs/it/guides/team-e-studio/).

Il titolare o un amministratore può [invitare un collaboratore](/docs/it/api/operations/invite-member/). Per esempio, per una persona che aggiorna i clienti e prepara le bozze usa questi permessi.

```json
{
  "email": "giulia@example.invalid",
  "role": "member",
  "scopes": ["company:read", "customers:write", "products:read", "invoices:write"],
  "send_email": true,
  "locale": "it"
}
```

Per numerare, riaprire, annullare o scaricare per la prima volta l’XML live serve anche `invoices:issue`. L’invio richiede `invoices:send`. Un’integrazione con il solo permesso di invio può trasmettere una fattura già finalizzata usando il suo ID senza leggerne il contenuto.

Il destinatario ha fino a sette giorni per accedere, consultare [i propri inviti](/docs/it/api/operations/list-my-invitations/) e [accettare](/docs/it/api/operations/accept-invitation/) con l’indirizzo verificato a cui è stato inviato l’invito. Per registrarsi durante il progetto pilota serve un codice separato. Il limite di 20 inviti al giorno si azzera a mezzanotte UTC. Se l’email non parte, l’invito è già nell’app.

Prima di modificare un ruolo controlla [i membri](/docs/it/api/operations/list-members/) e l’elenco `account_access` dei permessi ereditati. Solo il titolare può assegnare o modificare i ruoli di amministratore e titolare. Per aggiungere un altro titolare, invitalo con un ruolo inferiore e [promuovilo](/docs/it/api/operations/update-member/) dopo l’accettazione. Una rimozione vale solo per quell’attività.

### Più inviti

La pagina dei gruppi usa le operazioni esistenti per singola azienda. Per automatizzare con chiavi di gestione usa una credenziale autorizzata per azienda, con `members:read`, `members:invite` e una delega che copra i ruoli proposti. Leggi tutte le pagine di [membri](/docs/it/api/operations/list-members/) e [inviti in attesa](/docs/it/api/operations/list-invitations/). Confronta le email normalizzate e controlla a parte le righe senza email. Escludi accessi esistenti e inviti in attesa. Conferma l’elenco dei destinatari e invia [una richiesta](/docs/it/api/operations/invite-member/) per ogni coppia rimasta.

Registra `invitation.id` e `delivery` per ogni esito. Se ricevi `invitation_pending` esiste già un invito. Con `429` fermati per l’azienda interessata e rispetta `Retry-After`. Se perdi la risposta consulta entrambi gli elenchi prima di riprovare. Le richieste sono indipendenti. Per interrompere il processo revoca tramite ID i singoli inviti ancora in attesa che vuoi annullare. Se l’invito è già stato accettato controlla a parte l’accesso del membro.

### Accesso temporaneo all’attività

Per un incarico a termine aggiungi `"access_expires_at": "2030-07-01T00:00:00+02:00"` all’invito. Indica una data futura con fuso orario. L’API restituisce l’ora UTC. Nell’esempio l’accesso termina alla mezzanotte tra il 30 giugno e il 1° luglio a Roma. Se ometti il campo, l’accesso resta valido senza scadenza. Puoi indicare un termine per `member`, `accountant`, `viewer` o `approver`. Titolari e amministratori devono avere accesso senza scadenza.

- `expires_at` indica il termine per accettare. È il primo tra sette giorni e la scadenza dell’accesso, arrotondato per difetto al secondo. Accetta prima di quell’istante. Un invito sostituito non è più valido.
- `access_expires_at` indica il termine dell’accesso diretto in entrambi gli ambienti. Alla scadenza la persona perde i permessi e la voce scompare da `GET /v1/me`. Chi amministra vede ancora l’accesso scaduto e la sua versione in `GET /v1/companies/{company}/members`. I ruoli ereditati, le altre aziende, le credenziali e gli invii in coda seguono regole proprie.
- Leggi ruolo, permessi completi e versione. Per la versione 3 invia `If-Match: "3"` con ruolo e permessi completi a `PATCH /v1/companies/{company}/members/{subject}`. Indica una scadenza futura per rinnovare o `null` per rendere l’accesso permanente. In entrambi i casi, se usi un asterisco o ometti la versione ricevi `412`. Omettendo il campo mantieni il termine attuale. Se è già scaduto, rinnova esplicitamente o rimuovi l’accesso. Prima di invitare di nuovo la stessa persona, rimuovi la vecchia appartenenza.
- Alla scadenza svuota la cache dell’azienda. Ricarica l’elenco delle attività e interrompi le modifiche in sospeso se i permessi sono cambiati. Accettazione, modifiche e rimozione entrano nel registro degli accessi. Il trascorrere del tempo non genera un altro evento.

## Verifica gli accessi prima di una revoca

Chi è titolare o amministratore dell’azienda o dell’account può chiamare `GET /v1/companies/{company}/access_report` con la propria sessione. Le chiavi API non sono ammesse. Ometti la modalità per controllare entrambi gli ambienti di un’azienda reale. In una sandbox o con `OpenFatture-Mode: test` vedi solo le operazioni di prova. Team, inviti in sospeso e deleghe di gestione sono condivisi. Controlla prima `coverage.modes` e `coverage.account_keys`. Solo chi amministra l’account vede le relative chiavi. Se trovi `not_authorized`, chiedi a un amministratore dell’account di controllarle.

1. Cerca la persona tramite `subject`. Leggi insieme `company_status` e `account_role`. La scadenza o la revoca dell’incarico nell’azienda lascia attivo un eventuale ruolo nell’account. Per associare nomi e identificativi consulta a parte il [team](/docs/it/guides/team-e-studio/).
2. Segui `created_by` per trovare chiavi e installazioni attive. Risali alle deleghe tramite `parent_key` e `installation` e controlla `owner` per i webhook. Le credenziali aziendali restano valide quando la persona lascia l’azienda. Dopo una rotazione il segreto precedente può restare valido fino a `previous_expires_at` o `previous_until`. Verifica anche le possibili copie di credenziali create da altri.
3. Controlla `grant_active` e la configurazione `status` del webhook. Un endpoint può risultare abilitato dopo che il titolare ha perso i permessi. Anche gli inviti in sospeso dipendono da chi li ha emessi. All’accettazione si applicano ulteriori controlli. I ruoli già accettati sono indipendenti.
4. Conserva il rapporto in un luogo riservato solo se necessario. Per verificarlo rimuovi `sha256`, ordina ricorsivamente le chiavi degli oggetti mantenendo l’ordine degli array e codifica il JSON compatto in UTF-8. Confronta il suo SHA-256 con quello ricevuto. Chi ha il file può ricalcolarlo. Per un confronto successivo conserva l’impronta attesa separatamente.
5. Applica le modifiche con i comandi di team, chiavi, webhook e installazioni. Richiedi un nuovo rapporto e ripeti il controllo. Il rapporto lascia invariati gli accessi e consente modifiche contemporanee.

Due letture coerenti devono concordare sui campi esposti. In caso di modifica simultanea puoi ricevere `409 access_changed`. Verifica i tuoi permessi e aggiorna. Oltre 5.000 righe o 12 MiB di dati per lettura, oppure 3 MiB di risposta, ricevi `422 access_report_too_large`. Usa gli elenchi separati e percorri tutte le pagine. Il rapporto esclude email, nomi delle integrazioni, URL dei webhook e credenziali. Identificativi e permessi restano riservati.

## Continua una lista

Il limite ordinario è 25 elementi, configurabile fra 1 e 100. Mantieni filtri e intestazioni, invia `next_cursor` nel parametro `cursor` finché `has_more` è vero. Una pagina filtrata può essere corta o vuota. Codifica la query una volta. Con `invalid_cursor` riparti dalla prima pagina e deduplica per ID.

Questa funzione riceve una funzione `get` che mantiene le intestazioni, verifica lo stato HTTP e restituisce il JSON della risposta. Puoi usarla con `pages(get, "/v1/invoices", { status: "draft" })`.

<a href="/docs/examples/http.mjs" download="http.mjs">Scarica le funzioni JavaScript</a> per riusare l’esempio e la lettura degli XML.

```js
async function* pages(get, path, filters = {}) {
  const params = new URLSearchParams(filters);
  const seen = new Set([params.get('cursor')]);
  for (;;) {
    const page = await get(path + '?' + params);
    yield* page.data;
    if (!page.has_more) break;
    if (!page.next_cursor || seen.has(page.next_cursor)) {
      throw new Error('Invalid continuation');
    }
    seen.add(page.next_cursor);
    params.set('cursor', page.next_cursor);
  }
}
```

Gli elenchi si aggiornano con un breve ritardo. Dopo una scrittura usa prima la risposta o la lettura per ID. Per evitare duplicati e risolvere conflitti leggi [errori e nuovi tentativi](/docs/it/api/errors/). Prosegui con [profili, clienti e listino](/docs/it/api/records/).
