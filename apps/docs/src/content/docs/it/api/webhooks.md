---
title: Webhook e recupero degli eventi
description: Ricevi aggiornamenti firmati, verifica i dati originali e recupera un esito mancante senza inviare di nuovo la fattura.
sidebar:
  order: 2.6
---
Dopo una risposta positiva a `send`, l’esito finale può ancora essere in attesa. Puoi tornare alla tua app e ricevere gli aggiornamenti su un endpoint. Segui `invoice.submitted` per la presa in carico e `invoice.delivered`, `invoice.not_delivered` o `invoice.rejected` per l’esito. Ogni webhook segnala una modifica. Prima di agire leggi la risorsa aggiornata.

## Registra un endpoint

In **Sviluppatori → Webhook** scegli **Aggiungi endpoint** per l’attività e l’ambiente correnti. Un titolare o amministratore può anche usare una [chiave dell’attività](/docs/it/api/keys/) con `webhooks:write` e i permessi di lettura per tutti gli eventi scelti, per esempio `invoices:read`. Assegna separatamente `webhooks:replay` per le riconsegne e `events:read` per consultare gli eventi. Entrambi i permessi webhook consentono di consultare il registro. Le chiavi agente e quelle dell’account non possono gestire i webhook. La revoca o la scadenza dell’autorizzazione blocca i tentativi successivi.

```http
POST /v1/webhook_endpoints HTTP/1.1
Host: api.openfatture.com
Authorization: Bearer <test-api-key>
Content-Type: application/json

{
  "url": "https://hooks.example.com/openfatture",
  "description": "ERP",
  "enabled_events": ["invoice.delivered", "invoice.not_delivered", "invoice.rejected"]
}
```

Sostituisci indirizzo e chiave. Usa un dominio DNS pubblico in HTTPS sulla porta 443, senza credenziali, parametri, reindirizzamenti o frammenti. Non inserire segreti nel percorso. Puoi registrare fino a 16 indirizzi distinti per attività e ambiente. L’URL è fisso. Per cambiarlo aggiungi un altro endpoint.

La risposta `201` mostra `secret` una sola volta. Salvalo in un gestore di segreti. Se perdi la risposta, controlla `GET /v1/webhook_endpoints` e ruota la chiave dell’endpoint esistente. Usa il suo ETag come `If-Match` quando lo modifichi, lo elimini o ruoti la chiave. Con `POST /v1/webhook_endpoints/{id}/roll_secret`, `{"overlap_seconds":3600}` firma con entrambe le chiavi per un’ora. In caso di compromissione usa subito zero. Una seconda rotazione esclude la chiave più vecchia.

Scegli **Invia evento di prova** oppure chiama `POST /v1/webhook_endpoints/{id}/test`. L’evento `webhook_endpoint.test` raggiunge quell’indirizzo anche in modalità test. Non invia fatture. Apri **Registro delle consegne** per consultare tentativi e codici di risposta.

## Verifica i dati originali

Usa [Standard Webhooks v1](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md). Per l’esempio Node.js installa `standardwebhooks`. Passa il corpo originale come Buffer e i nomi degli header in minuscolo. La libreria verifica insieme `webhook-signature`, `webhook-id` e `webhook-timestamp`, compresa la tolleranza temporale. Sincronizza l’orologio. Evita di ricostruire il corpo a partire dal JSON già letto.

```js
import { Webhook } from "standardwebhooks"

const verifier = new Webhook(process.env.OPENFATTURE_WEBHOOK_SECRET)

export async function receive(rawBody, headers, inbox) {
  let event
  try {
    event = verifier.verify(rawBody, headers)
  } catch {
    return 400
  }
  if (event.id !== headers["webhook-id"] ||
      event.company !== process.env.OPENFATTURE_COMPANY ||
      event.livemode !== (process.env.OPENFATTURE_MODE === "live")) {
    return 403
  }
  await inbox.putIfAbsent(event.id, event)
  return 204
}
```

Implementa `inbox.putIfAbsent` con un inserimento atomico permanente per ID evento. In caso di duplicato già salvato restituisci un esito positivo. Rispondi con lo stato restituito dalla funzione e usa un 5xx in caso di errore di salvataggio. Elabora la coda in background. Conferma la ricezione entro sei secondi. Conserva gli ID già elaborati per almeno 30 giorni.

- `id` rimane invariato anche in caso di riconsegna. `openfatture-delivery` è un header diagnostico senza firma. Una riconsegna manuale ha un ID di consegna proprio.
- `company`, `livemode`, `api_version`, `type` e `created` danno il contesto. `data.id` identifica la risorsa. `data.version` può essere null. Se disponibili, `data.revision` identifica la revisione della fattura e `data.attempt` il numero del tentativo di trasmissione. Per `sdi_notification.received` leggi la fattura indicata da `data.id`. In un evento di prova l’ID identifica l’endpoint.
- Gli eventi possono ripetersi o arrivare fuori sequenza. Non dedurre lo stato della fattura dall’ordine di arrivo. I corpi delle risposte vengono scartati.

## Recupera un aggiornamento mancante

1. Consulta `GET /v1/webhook_deliveries?endpoint=we_…`. Una risposta 2xx conferma la ricezione. HTTP 410 disattiva la destinazione. Gli altri errori comportano nuovi tentativi dopo circa 5 secondi, 5 minuti, 30 minuti, 2 ore, 6 ore, 12 ore e poi ogni giorno. Gli errori ripetuti rallentano le consegne e dopo cinque giorni possono disattivare l’endpoint.
2. Verifica indirizzo e autorizzazione. La sospensione può annullare le consegne in attesa. Riattiva esplicitamente con `PATCH /v1/webhook_endpoints/{id}` e `{"status":"enabled"}` dopo aver verificato chi controlla l’indirizzo. Le richieste già in corso possono concludersi.
3. Per una consegna esistente usa `POST /v1/webhook_deliveries/{id}/replay`. Per un evento perso durante una pausa usa `POST /v1/events/{id}/redeliver` con `{"endpoint":"we_…"}`. L’endpoint deve ricevere quel tipo di evento. **Nessuna delle due operazioni invia di nuovo la fattura.**
4. Anche senza webhook puoi leggere `GET /v1/events?type=invoice.delivered&since=2026-12-01T00:00:00Z`. Usa una data recente in UTC. Segui `next_cursor` con gli stessi filtri anche dopo una pagina vuota. Leggi dal meno recente, salva ogni evento e poi riparti con `after=evt_…`. Rileggi periodicamente un intervallo sovrapposto con `since` e scarta gli ID già salvati per recuperare scritture simultanee. Oltre i 30 giorni riconcilia direttamente le risorse. Gli eventi di prova sono esclusi da questo elenco.

Nel [riferimento API](/docs/it/api/reference/) trovi eventi, filtri e permessi.
