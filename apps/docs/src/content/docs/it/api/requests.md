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
| `/v1/company`, profilo, clienti, listino, fatture e simulatore | Sessione con `OpenFatture-Company` e `OpenFatture-Mode`. Nessuna selezione implicita. |

Leggi `memberships.companies` in `/v1/me` anche se la lista degli account è vuota. Una persona può avere accesso diretto a una sola attività. Prima di scrivere controlla [GET /v1/company](/docs/it/api/operations/retrieve-current-company/) e il profilo di test. Separa la cache per utente, attività e modalità. Interrompi la prova se una risorsa restituisce `livemode: true`.

| Ruolo nell’attività | Operazioni in modalità test |
| --- | --- |
| `viewer`, `accountant` | Lettura, anteprima e validazione |
| `member` | Controlla `scopes`. Di norma un nuovo collaboratore prepara bozze e consulta attività, clienti e listino. Può eliminare solo le proprie bozze. I ruoli precedenti senza `scopes` conservano i permessi operativi e la modifica del profilo di test. |
| `approver` | Gestisce clienti, listino e fatture, incluso l’invio. Non modifica il profilo di test. Nel progetto pilota non c’è un flusso di approvazione separato. |
| `admin`, `owner` | Anche impostazioni dell’attività e invio, entro i vincoli di stato e modalità |

Un ruolo sull’account conferisce anche i poteri di amministrazione sulle sue attività per queste operazioni. Il server decide i permessi a ogni richiesta. Una sandbox ha solo la modalità test. Per [inviare in produzione tramite SdICoop](/docs/it/api/sdicoop/) occorre prima che l’operatore abiliti l’attività.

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

Il destinatario ha sette giorni per accedere, consultare [i propri inviti](/docs/it/api/operations/list-my-invitations/) e [accettare](/docs/it/api/operations/accept-invitation/) con l’indirizzo verificato a cui è stato inviato l’invito. Per registrarsi durante il progetto pilota serve un codice separato. Il limite di 20 inviti al giorno si azzera a mezzanotte UTC. Se l’email non parte, l’invito è già nell’app.

Prima di modificare un ruolo controlla [i membri](/docs/it/api/operations/list-members/) e l’elenco `account_access` dei permessi ereditati. Solo il titolare può assegnare o modificare i ruoli di amministratore e titolare. Per aggiungere un altro titolare, invitalo con un ruolo inferiore e [promuovilo](/docs/it/api/operations/update-member/) dopo l’accettazione. Una rimozione vale solo per quell’attività.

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
