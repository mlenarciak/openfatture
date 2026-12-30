---
title: Chiavi API e deleghe
description: Scegli i permessi per un gestionale, un servizio di fatturazione o uno studio. Crea una chiave di test, delega gli inviti e rigenera il segreto.
sidebar:
  order: 2.5
---
Inizia con una sola attività, un’applicazione e una chiave di **test**. Dai alla chiave un nome che indichi dove viene usata, per esempio `CRM Milano · collaudo`. Con una chiave per ogni integrazione puoi interrompere o aggiornare una connessione senza fermare le altre.

Per provare una S.r.l. online con PHP, TypeScript o curl [invia la prima fattura di prova](/docs/it/api/first-sale/).

## Scegli i permessi

| Compito | Accesso consigliato | Limite |
| --- | --- | --- |
| Commercialista che segue più clienti | Invita la persona come `accountant` in ogni attività | Nessuna password condivisa, emissione o gestione del team |
| CRM che sincronizza la rubrica | `customers:write` | Non legge le fatture |
| Gestionale che prepara bozze | `invoices:write` e `customers:read` per usare gli ID dei clienti salvati | Nessuna numerazione o invio |
| Addetto che finalizza le bozze | `invoices:issue` | Legge e assegna numeri. Non modifica bozze e non invia |
| Servizio di invio | `invoices:send` | Mette in coda un ID finalizzato senza leggere l’intera fattura |
| [Collegare un conservatore via API](/docs/it/api/preservation-integrations/) | `exports:read`, `invoices:read`, `received_invoices:read` | Prepara file in lettura. Nessun versamento o scrittura nel registro |
| [DDT](/docs/it/api/delivery-notes/) | `delivery_notes:read`, `delivery_notes:write` o `delivery_notes:issue` | Per preparare o numerare un DDT serve anche `customers:read`. |
| [Acquisti esteri](/docs/it/api/foreign-purchases/) | `self_invoices:read` o `self_invoices:write` | Serve anche `company:read`. Nessun invio allo SdI. |
| [Fatture ricorrenti](/docs/it/api/recurring-invoices/) | `recurring_invoices:read` o `recurring_invoices:write` | Serve la lettura delle fatture. Per generare bozze aggiungi `invoices:write` e `customers:read`. |
| [Preventivi](/docs/it/api/quotes/) | `quotes:read`, `quotes:write` o `quotes:decide` | Separa esito e preparazione. Per convertire serve anche `invoices:write`. |
| [Importazione movimenti](/docs/it/api/statements/) | `statements:write`, `collections:read`, `invoices:read`, `received_invoices:read` | Non registra pagamenti e non si collega alla banca |
| Consultazione fatture | `invoices:read` | Nessuna modifica. Il primo download dell’XML live richiede il permesso di emissione |
| Ufficio che invita collaboratori | Chiave di gestione con `members:invite` e permessi delegabili limitati | Non può nominare amministratori né usare le API delle fatture |
| Servizio che distribuisce credenziali | Chiave di gestione con `keys:create`, `keys:read`, `keys:rotate` | Rigenera solo le chiavi che ha emesso. La revoca è un permesso separato |

Nel [riferimento API](/docs/it/api/reference/) cerca un permesso come `invoices:issue`. La scrittura di una risorsa ne comprende la lettura. Anche l’emissione include la lettura. Una chiave di solo invio non può scaricare fatture o usare `finalize: true` su una bozza. Chi legge una fattura vede anche il destinatario riportato nel documento. Per risolvere un ID cliente fornito nella richiesta serve anche la lettura della rubrica.

## Prova cinque servizi sulla stessa fattura

[Avvia il progetto pilota in locale](/docs/it/api/quickstart/#avvia-la-prova-locale). Apri un secondo terminale nella cartella del progetto ed esegui l’esempio con Node.js 22.12 o successivo.

```sh
npm run pilot:keys
```

Puoi anche <a href="/docs/examples/team-keys.mjs" download="team-keys.mjs">scaricare team-keys.mjs</a>, leggerlo ed eseguire `node team-keys.mjs`. Lo script usa solo funzioni incluse in Node e l’API temporanea su `127.0.0.1`. Ignora eventuali chiavi reali. Se hai cambiato porta, usa lo stesso valore di `API_PORT` del progetto pilota.

1. Il titolare locale crea una sandbox RF19 e una chiave di gestione. Con questa chiave genera cinque credenziali temporanee, crea un invito senza inviare email e lo ritira.
2. Il CRM salva il cliente. Il gestionale ordini prepara la bozza. La fatturazione conferma il totale e assegna il numero. Il servizio di invio riceve solo ID, totale e versione. Il servizio di gestione rigenera il segreto dell’archivio. L’archivio usa la nuova chiave per leggere lo stato della fattura fino alla consegna simulata.
3. Quattro risposte `403` previste confermano i limiti. La chiave di gestione e il CRM non possono elencare le fatture. Il gestionale ordini non può emetterle. Il servizio di invio non può leggere il documento.

Cerca `"status":"delivered"`, `"total":"1042.00"` e `"livemode":false`. In **Studio** apri l’attività con l’ID restituito. In **Sviluppatori** la chiave dell’archivio e quella di gestione risultano revocate. Le altre quattro sono disabilitate perché la chiave che le ha generate è stata revocata. In **Persone → Attività recenti** trovi le modifiche fino al riavvio dell’API locale.

## Genera una chiave dalla dashboard

1. Apri un’attività in **Studio** e scegli **Sviluppatori**. Serve il ruolo di titolare o amministratore. Per usare dati inventati, [crea prima una sandbox](/docs/it/guides/registrazione-e-configurazione/).
2. Lascia selezionato **Questa attività** e controlla l’ID. **Intero account** è disponibile per titolari e amministratori dell’account. Le relative chiavi valgono per le attività attuali **e future** di quell’account, anche se apri la scheda da una sandbox.
3. Scegli **Genera chiave**. Assegna un nome e, per la prima lettura, mantieni **Operativa**, **Test** e **90 giorni**. La selezione iniziale concede solo `invoices:read`. Un **Modello di permessi** sostituisce la selezione. Controlla ogni risorsa e scegli separatamente emissione e invio.
4. Scegli **Verifica accesso**. Controlla ID, ambiente, permessi esatti e scadenza. Se richiesto, conferma l’accesso esteso. Scegli **Genera chiave** e poi **Copia segreto**. Salvalo nel gestore dei segreti del server prima di chiudere la finestra. L’ID o i quattro caratteri visibili non bastano per autenticarsi.
5. Imposta il segreto come `OPENFATTURE_API_KEY`. Copia l’esempio **Verifica chiave** da **Prima richiesta** ed eseguilo sul server. Controlla `credential.company`, `livemode` e `scopes`. Con una chiave di account controlla `credential.account` e aspettati `company` pari a `null`. L’esempio sulle fatture seleziona questa attività e richiede esplicitamente l’ambiente di test.

Puoi scegliere 30, 90 o 365 giorni, indicare una data futura secondo l’ora locale del browser oppure scegliere **Nessuna scadenza**. La verifica mostra l’ora di Roma. Per una credenziale senza scadenza, pianifica tu la rotazione. **Limita per agente AI** rimuove i permessi incompatibili per emissione, invio, modifica del profilo e creazione di attività.

Un titolare dell’attività può scegliere anche **Gestione**. Seleziona prima le operazioni amministrative. Per inviti, modifiche agli accessi e chiavi delegate, imposta i **Permessi massimi delegabili**. Per creare o ruotare chiavi verifica anche gli ambienti consentiti. Limitare al test le chiavi delegate non limita al test l’accesso delle persone.

Per sostituire un segreto, apri **Dettagli e permessi** e verifica l’ID. Scegli **Ruota segreto** e imposta zero ore di sovrapposizione se sospetti una perdita. Usa **Revoca chiave** per bloccare ogni versione. Se perdi la risposta, aggiorna l’elenco prima di riprovare. Una richiesta ripetuta può restituire `secret_already_issued`. Ruota il segreto della chiave elencata per ripristinare l’accesso.

## Controllare una richiesta

Apri **Sviluppatori → Questa attività → Registro chiamate API** nell’ambiente in cui usi la chiave aziendale. Sul server [registra una chiamata](/docs/it/api/requests/#registra-una-chiamata-api) aggiungendo `OpenFatture-Trace: record`. Inizia con `GET /v1/me` in test.

1. Inserisci il `Request-Id` completo della risposta per cercare quella chiamata. In alternativa filtra per ID pubblico della chiave (`key_…`) o nome dell’operazione OpenAPI e, se serve, per metodo e stato HTTP. Continua anche dopo una pagina senza risultati.
2. Apri una voce per vedere l’ID della chiave, l’orario, la scadenza e l’eventuale ripetizione idempotente. Seleziona **Chiamate con questa chiave** per cercare errori correlati. Il registro riguarda solo l’attività e l’ambiente selezionati. Le voci scadono dopo sette giorni.
3. Per scrivere al team del progetto pilota, controlla la nota diagnostica e copiala se utile. Descrivi cosa ti aspettavi con un breve esempio di fantasia. Il collegamento apre l’app di posta senza inserire i dati della richiesta. Non inviare segreti, dati personali, contenuti delle fatture o allegati.

## Prima chiave via HTTP

Un titolare o amministratore può [creare una chiave aziendale](/docs/it/api/operations/create-api-key/). Indica l’ID dell’attività in `OpenFatture-Company` e usa il token di accesso della sessione per questa prima richiesta. Nel [pilota locale](/docs/it/api/quickstart/) usa `Bearer demo` solo su loopback. Non inserire token in URL, log, codice lato client o memoria persistente del browser.

```http
POST /v1/api_keys HTTP/1.1
Host: api.openfatture.com
Authorization: Bearer <session-access-token>
OpenFatture-Company: <company-id>
Idempotency-Key: <unique-request-id>
Content-Type: application/json

{
  "name": "CRM Milano · collaudo",
  "mode": "test",
  "scopes": ["customers:write", "invoices:write"],
  "expires_at": "2030-01-01T00:00:00Z"
}
```

Scegli una data futura con fuso orario. Per una chiave senza scadenza imposta esplicitamente `expires_at` a `null`. La risposta `201` contiene i metadati in `key` e il segreto in `secret`. Il segreto appare una volta sola. Salvalo subito nel gestore dei segreti del server e fornisci all’applicazione solo la sua credenziale. Scegli un valore di idempotenza unico per ogni creazione o rotazione e riusalo nei tentativi successivi. Ripetendo la stessa richiesta entro 72 ore ottieni `409 secret_already_issued`. Se hai perso la prima risposta, controlla l’elenco e rigenera la chiave.

Con il segreto fornito come `OPENFATTURE_API_KEY`, verifica account, azienda, permessi e modalità prima di scrivere. L’esempio Node.js stampa solo i metadati.

```js
const token = process.env.OPENFATTURE_API_KEY
if (!token?.startsWith("of_test_")) throw new Error("Serve una chiave di test")
const base = "https://api.openfatture.com/v1"
const headers = { Authorization: `Bearer ${token}` }
const result = await fetch(`${base}/me`, { headers, redirect: "error" })
if (!result.ok) throw new Error(`HTTP ${result.status}`)
const { credential } = await result.json()
if (credential.livemode !== false || !credential.company) {
  throw new Error("Serve una chiave aziendale di test")
}
console.log(credential)
```

L’API accetta anche HTTP Basic con la chiave come nome utente e password vuota. Una chiave aziendale definisce attività e modalità. Per gestire una **chiave di account** serve una sessione di amministratore dell’account e `?owner=account` in tutte le operazioni sulle chiavi. In base ai permessi può accedere alle aziende presenti e future dell’account. Per operare sui dati richiede `OpenFatture-Company`. Se basta una sola attività, scegli una chiave aziendale.

## Permessi operativi

| Permesso | Operazioni |
| --- | --- |
| `company:read` / `company:write` | Leggere attività e profilo fiscale / modificare impostazioni e profilo nei limiti della modalità |
| `customers:read` / `customers:write` | Consultare / gestire clienti |
| `products:read` / `products:write` | Consultare / gestire il listino |
| `invoices:read` | Elenco, lettura, anteprima, validazione, riepiloghi, trasmissioni e XML disponibili |
| `invoices:write` | Lettura, creazione, modifica ed eliminazione delle bozze consentite |
| `invoices:issue` | Lettura, finalizzazione, riapertura, annullamento e primo download dell’XML live quando lo stato lo consente |
| `invoices:send` | Invio di una fattura finalizzata e simulazione delle notifiche di test |
| `received_invoices:read` | Elenco delle fatture passive e download dei file XML originali in modalità live. Assegna questo permesso separatamente |
| `companies:read` / `companies:write` | Solo chiavi di account. Elenco / creazione di attività. Se servono entrambe le funzioni seleziona entrambi i permessi |

`of_test_` simula la trasmissione. `of_live_` accede ai dati live. **L’invio live è riservato alle aziende verificate con un collegamento SdICoop attivo.** La chiave non attiva l’azienda. Consulta prima il [flusso live](/docs/it/api/sdicoop/). Le sandbox per sviluppatori ammettono solo test. Con `agent: true` limiti un agente automatico a operazioni che escludono emissione, invio e scrittura di azienda o account. La [guida alle fatture](/docs/it/api/invoices/) illustra totali attesi, stati e tentativi successivi.

## Delegare inviti e creazione di chiavi

Solo il **titolare dell’azienda** può creare o rigenerare una chiave `of_manage_`. Le chiavi di gestione non hanno una modalità dati. Ometti `OpenFatture-Mode`. Non possono usare le operazioni su fatture, anagrafiche, IVA o XML, creare chiavi di account o di gestione né accettare inviti. Possono identificarsi con `/v1/me`.

Per esempio, il titolare può inviare questo corpo a `POST /v1/api_keys` per delegare a un servizio interno gli inviti ai collaboratori e la creazione di chiavi di test.

```json
{
  "name": "Accessi collaboratori",
  "kind": "management",
  "scopes": ["members:invite", "keys:create", "keys:read", "keys:rotate"],
  "grantable_scopes": ["company:read", "customers:read", "products:read", "invoices:write"],
  "grantable_modes": ["test"],
  "expires_at": "2030-01-01T00:00:00Z"
}
```

Usa il segreto di gestione nell’intestazione Authorization. Questa è una [richiesta di invito](/docs/it/api/operations/invite-member/).

```http
POST /v1/companies/<company-id>/invitations HTTP/1.1
Host: api.openfatture.com
Authorization: Bearer <management-key>
Content-Type: application/json

{
  "email": "giulia@example.invalid",
  "role": "member",
  "scopes": ["company:read", "customers:read", "products:read", "invoices:write"],
  "send_email": true,
  "locale": "it"
}
```

La stessa chiave di gestione può chiamare `POST /v1/api_keys` con un corpo operativo come `{"name":"Importazione ordini","mode":"test","scopes":["invoices:write"],"expires_at":"2029-01-01T00:00:00Z"}`. Una chiave derivata non può durare più della chiave che la crea. Scegli date future per entrambe. Il limite di modalità riguarda le chiavi. **Le persone ricevono accesso a entrambe le modalità**, anche quando la chiave di gestione può creare solo chiavi di test.

| Permesso di gestione | Limite |
| --- | --- |
| `members:read` | Consultare membri e inviti in sospeso |
| `members:invite` | Invitare o revocare inviti entro i permessi delegabili |
| `members:write` | Modificare o rimuovere un membro senza privilegi. Sia i permessi attuali sia quelli nuovi devono rientrare nella delega |
| `keys:read` | Consultare i metadati delle chiavi operative, inclusi ultimo uso e ID della chiave che le ha create |
| `keys:create` | Creare chiavi operative entro permessi, modalità e durata della delega |
| `keys:rotate` | Rigenerare solo le chiavi emesse da questa chiave di gestione |
| `keys:revoke` | Revocare **qualsiasi chiave operativa di questa attività**, anche se emessa da un altro servizio |

La delega può includere collaboratori con permessi espliciti. I ruoli di lettore e commercialista richiedono tutti e quattro i permessi di lettura. Sono protetti titolari, amministratori, approvatori, vecchi ruoli senza permessi espliciti e ruoli ereditati dall’account. L’invito dura fino a sette giorni e richiede l’email verificata del destinatario. Con `access_expires_at` puoi abbreviare il termine. Dopo l’accettazione, l’accesso della persona resta valido anche se sostituisci o revochi la chiave. Scegli la scadenza quando inviti la persona. Durante il progetto pilota può servire un codice di registrazione separato. Leggi la [guida ai ruoli](/docs/it/api/requests/).

## Rotazione e revoca

1. [Elenca le chiavi](/docs/it/api/operations/list-api-keys/) e verifica nome, `last4`, attività e modalità. Controlla `parent_key`. L’ultimo utilizzo si aggiorna al massimo una volta al minuto.
2. [Rigenera la chiave](/docs/it/api/operations/roll-api-key/) con la versione tra virgolette in `If-Match`, un nuovo valore di idempotenza e `{"overlap_hours":24}`. Installa il nuovo segreto, prova `/v1/me` e sposta il traffico. I due segreti condividono l’ID. Permessi e scadenza restano invariati. Una nuova rotazione invalida il segreto più vecchio.
3. In caso di esposizione, [revoca subito](/docs/it/api/operations/revoke-api-key/) o scegli zero ore di sovrapposizione. La revoca blocca entrambi i segreti per le nuove richieste. Una chiave scaduta, disabilitata o revocata non si può rigenerare.
4. La rimozione di una persona lascia attive le chiavi aziendali. Rivedi le chiavi che poteva usare. La revoca della chiave di gestione disabilita le chiavi derivate e impedisce di accettare i suoi inviti in sospeso. Verifica a parte i membri già entrati. Gli amministratori possono consultare le [modifiche degli ultimi 30 giorni](/docs/it/api/operations/list-access-events/).

Con `401` controlla scadenza, revoca e prefisso. Con `403` verifica permessi e delega. Per una risorsa di un’altra azienda puoi ricevere `404`. Dopo un `412` aggiorna i metadati. La [guida agli errori](/docs/it/api/errors/) spiega come usare gli ID delle richieste e quando riprovare.

Consulta [Webhook e recupero degli eventi](/docs/it/api/webhooks/) per configurare `events:read`, `webhooks:write` e `webhooks:replay`.

Per i fornitori esterni, [collega un’app](/docs/it/api/apps/) e crea ogni chiave dal relativo pannello. Potrai revocarle tutte insieme.
