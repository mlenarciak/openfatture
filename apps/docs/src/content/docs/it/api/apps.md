---
title: Collega una software house
description: Autorizza un’app esterna per una sola attività, controlla i consumi e interrompi l’accesso senza perdere le fatture.
sidebar:
  order: 2.7
---
Il cliente mantiene il controllo dell’attività. Ogni installazione (`ins_…`) autorizza l’accesso a **una sola attività in un solo ambiente**. Le chiavi collegate identificano i singoli processi. Due clienti che usano lo stesso software hanno autorizzazioni, chiavi e storici distinti. Un nuovo cliente resta fuori finché non autorizza il collegamento.

## Prova un’integrazione

1. Come titolare apri **Sviluppatori → App e consumi → Collega un’app** in modalità test. Verifica direttamente il fornitore e la destinazione dei dati. Il nome del fornitore è un’etichetta scelta da te. OpenFatture non ne certifica l’identità.
2. Controlla permessi e scadenza. Parti dalla sola lettura. Abilita bozze, emissione, invio e ricezione solo se necessari. Un amministratore può controllare le installazioni. Solo il titolare può collegare o scollegare l’app, creare chiavi collegate o rigenerarne i segreti.
3. Scegli **Crea chiave per l’app** nell’installazione. Riduci i permessi e imposta una scadenza entro quella dell’autorizzazione. Salva il segreto mostrato una sola volta sul server del fornitore tramite un canale sicuro. Tieni per te credenziali personali, chiavi di gestione e chiavi indipendenti dell’attività.

## Sequenza API per il titolare

Una sessione autenticata del titolare seleziona `OpenFatture-Company` e `OpenFatture-Mode: test`. [Autorizza l’app](/docs/it/api/operations/create-app-installation/) con `POST /v1/app_installations`. Scegli un riferimento univoco senza dati personali. Nell’esempio il titolare lascia l’autorizzazione senza scadenza e limita la durata della chiave.

```json
{
  "name": "Orders",
  "publisher": "Example Software",
  "reference": "orders-test-2026",
  "scopes": ["customers:read", "invoices:write", "events:read", "usage:read"],
  "expires_at": null
}
```

La ripetizione identica restituisce l’installazione con lo stato aggiornato. Se cambi le condizioni mantenendo lo stesso riferimento ricevi `409 installation_conflict`. Per sostituire l’autorizzazione disconnetti l’app e usa un nuovo riferimento. Con `GET /v1/app_installations` e [la lettura per ID](/docs/it/api/operations/retrieve-app-installation/) controlli autore, scadenza e stato.

Dalla sessione del titolare, per la stessa attività, [crea la chiave aziendale](/docs/it/api/operations/create-api-key/) con `POST /v1/api_keys`. Sostituisci l’ID di esempio. Invia un nuovo `Idempotency-Key` per la creazione della chiave. Solo la prima risposta positiva contiene il segreto.

```json
{
  "installation": "ins_01JF9B6Z3V8Q4W2N7R5T0YXKCB",
  "name": "Orders reader",
  "mode": "test",
  "scopes": ["invoices:read", "usage:read"],
  "expires_at": "2030-01-01T00:00:00Z"
}
```

Prima dell’uso l’app verifica `credential.company`, `credential.installation`, `credential.livemode` e `credential.scopes` tramite `GET /v1/me`. La scrittura implica la lettura della risorsa. L’app non può modificare le impostazioni aziendali, delegare permessi di gestione o creare altre chiavi. Il collegamento non genera una credenziale globale per il fornitore né inviti automatici.

Per i [webhook](/docs/it/api/webhooks/) crea l’endpoint **con una chiave collegata all’app** con `webhooks:write` e lettura della risorsa. L’app vede solo gli endpoint e le consegne dell’installazione. La sospensione mantiene il collegamento. Usa una credenziale aziendale distinta per le destinazioni controllate dal cliente. Eventi, consegne ed esiti dello SdI hanno identificativi indipendenti.

## Controlla i consumi

[GET /v1/usage](/docs/it/api/operations/list-usage/) accetta `period=YYYY-MM` secondo il fuso Europe/Rome. Puoi aggiungere `installation=ins_…`. Titolari, amministratori, commercialisti e chiavi aziendali con `usage:read` possono consultare il registro. Un’app autorizzata vede solo le proprie righe. Mantieni i filtri e segui `next_cursor` anche dopo una pagina vuota. Somma `page_units` su tutte le pagine. Ricontrolla i periodi recenti dopo eventuali arrivi tardivi.

| Voce | Conteggio |
| --- | --- |
| `outbound_queued` | Primo invio registrato in coda per ID fattura. La chiave e l’installazione iniziali restano associate anche dopo scarti, nuovi tentativi o ricevute. |
| `inbound_received` | Un file ricevuto, a prescindere dal numero di corpi. Le consegne effettive dello SdI sono dell’attività. |
| Test | Le simulazioni valgono zero unità. |
| Importazioni, bozze, webhook, tentativi successivi e ricevute tardive | Nessuna unità aggiuntiva. |

Ogni riga riporta `chargeable: false`. La misurazione in produzione inizia dal rilascio della funzione. Non dimostra l’emissione e non genera addebiti. La raccolta delle prove di consegna non dipende dal credito disponibile.

### Verifica il mese intero

In **Sviluppatori → App e consumi** scegli il mese e, se serve, un’installazione. **Verifica tutto il mese** confronta ogni pagina con i totali del servizio. Controlla la ripartizione per giorno e confronta una soglia facoltativa in unità. La soglia resta nella pagina. Superarla non blocca gli invii o i file ricevuti. Il JSON include gli identificativi delle risorse, delle app e delle chiavi. Proteggilo come il registro delle attività.

Chiama [GET /v1/usage/summary](/docs/it/api/operations/retrieve-usage-summary/) con lo stesso `period` e l’eventuale `installation`. La risposta indica il filtro effettivo anche quando la chiave seleziona automaticamente l’installazione. Un valore nullo indica l’intera impresa. Sia `outbound_queued + inbound_received` sia `direct + via_installation` corrispondono a `records`. Conta le unità separatamente. `days` riporta solo i giorni di attività, a partire dal primo.

Per una verifica indipendente leggi tutte le pagine di `GET /v1/usage` mantenendo gli stessi filtri. Unisci gli array `data` in ordine, proseguendo anche dopo una pagina vuota con cursore. Calcola l’impronta SHA-256 del seguente oggetto in JSON UTF-8 con chiavi ordinate ricorsivamente e senza spazi. Mantieni l’ordine degli array.

```js
const { company, livemode, period, installation, records_sha256 } = summary
const input = { company, livemode, period, installation, records }
if (await checksum(input) !== records_sha256) throw Error("Rileggi il mese")

async function checksum(input) {
  function ordered(value) {
    if (Array.isArray(value)) return value.map(ordered)
    if (!value || typeof value !== "object") return value
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]))
  }
  const bytes = new TextEncoder().encode(JSON.stringify(ordered(input)))
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return Array.from(digest, n => n.toString(16).padStart(2, "0")).join("")
}
```

Le due letture devono coincidere. In caso di `409 usage_changed` ripeti il controllo dall’inizio. Oltre 15.000 voci di origine o 32 MiB per impresa e mese, il riepilogo restituisce `422 period_too_large`. Usa l’elenco paginato. L’impronta descrive la situazione osservata, quindi ricontrolla il periodo dopo arrivi tardivi.

## Termina il rapporto

Filtra `GET /v1/api_keys?installation=ins_…` e controlla separatamente chiavi indipendenti, collaboratori e altri endpoint. Salva lo [storico](/docs/it/api/history/) e verifica gli invii aperti. Scegli **Disconnetti** o [DELETE /v1/app_installations/{id}](/docs/it/api/operations/revoke-app-installation/) con `If-Match` aggiornato.

L’autorizzazione resta nello storico. I segreti attuali e quelli ancora validi durante la rotazione smettono di funzionare. Le nuove scritture ricontrollano i permessi al salvataggio. I tentativi webhook successivi si fermano. Una richiesta HTTP già partita non può essere ritirata. Invii in coda e ricevute in arrivo proseguono per il cliente. Chiavi indipendenti, persone e webhook del cliente restano attivi fino a revoca separata.

### Verificare la disconnessione senza rete

Chiedi a un amministratore dell’account di salvare il [rapporto sugli accessi](/docs/it/api/requests/) senza filtri subito prima di **Disconnetti** e di nuovo dopo. Mantieni la stessa attività e la stessa copertura. Conserva separatamente entrambe le impronte SHA-256. Per un’attività in produzione includi entrambe le modalità. Proteggi i rapporti. Nella [guida alla consegna al cliente](/docs/it/api/period-exports/) trovi `handover.mjs` e `period-close.mjs` e le istruzioni per recuperare i documenti fiscali con una chiave separata sotto il controllo del cliente.

```sh
chmod 600 before.json after.json
node handover.mjs check-access "$INSTALLATION_ID" before.json "$BEFORE_SHA256" after.json "$AFTER_SHA256"
```

Usa l’ID `ins_…` dell’installazione. Il confronto non richiede credenziali né rete. Un esito positivo (uscita 0) riguarda questa autorizzazione nella modalità indicata. La revoca è avvenuta fra le due osservazioni, le chiavi collegate non sono più utilizzabili e le destinazioni hanno perso il permesso di consegna. Un webhook configurato può rimanere visibile.

L’uscita 2 indica che l’installazione o le sue dipendenze richiedono un controllo oppure che il revisore non vede le chiavi dell’account. Risolvi la causa e ripeti il rapporto. L’uscita 1 indica che i file, le impronte o la copertura impediscono il confronto. Anche dopo un esito positivo verifica nei rapporti originali le persone, gli inviti, le altre app, le chiavi e le destinazioni indipendenti. `review_separately` riporta i conteggi. Il comando non effettua revoche e non può sapere chi possiede una copia delle credenziali indipendenti.
