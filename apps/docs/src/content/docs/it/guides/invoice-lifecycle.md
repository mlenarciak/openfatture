---
title: 'Il ciclo di vita di una fattura'
description: "Come una fattura attraversa l'API di OpenFatture: bozza, validazione e anteprima, poi finalizzazione, invio, riapertura o annullamento."
fiscal: true
last_reviewed: 2026-12-08
sources:
  - https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-9-1
---
:::note[Pagina in costruzione]
Questa pagina cresce insieme all'API. Bozze, validazione, anteprima, finalizzazione, riapertura, annullamento e il file XML sono già disponibili. Seguirà l'invio tramite SdI.
:::

Una fattura appartiene a un'azienda e a una modalità, test o live. In modalità test niente arriva allo SdI.

## Bozza

`POST /v1/invoices` crea una **bozza**. OpenFatture la deriva da ciò che invii e dal profilo fiscale dell'azienda: per un professionista in regime forfettario, le righe senza IVA con la loro Natura, la rivalsa INPS del 4%, la riga del bollo quando si applica e le diciture obbligatorie. `defaults_applied` elenca ogni valore impostato così, con la sua fonte. Una bozza non ha numero e si può modificare liberamente (`PATCH`, con `If-Match`) o eliminare.

Puoi rinviare l'intera fattura che hai letto: OpenFatture ignora i campi calcolati e scarta le righe aggiunte da sé, così la riga del bollo non si duplica mai.

Quando cambiano il profilo dell'azienda o il cliente, una bozza mostra `derivation_stale: true`; la modifica successiva la deriva di nuovo.

## Controlla prima di confermare

- `POST /v1/invoices/preview` mostra la fattura come verrebbe salvata. Con `target_total` trova il prezzo unitario che dà un totale esatto.
- `POST /v1/invoices/validate` genera anche il file FatturaPA ed esegue i controlli dello SdI, con un numero segnaposto. Risponde `valid: false` con tutti gli errori invece di fallire.

## Finalizzare

`POST /v1/invoices/{id}/finalize` assegna il numero a una bozza e la rende definitiva. OpenFatture deriva la bozza ancora una volta alla data di oggi (una bozza senza data fissa prende la data di oggi), prende il numero successivo della sua serie per l'anno solare, genera il file FatturaPA, esegue i controlli dello SdI e salva il file. Numero e fattura si salvano insieme: due fatture finalizzate nello stesso momento non ricevono mai lo stesso numero, e nessun numero viene saltato.

- La serie predefinita è `FV`; una bozza può indicare un'altra serie dell'azienda con `series`. La numerazione riparte da 1 ogni anno (o, per l'anno in corso, dal numero indicato alla registrazione).
- Una data precedente all'ultima fattura finalizzata della serie è ammessa, con l'avviso `numbering.date_order`: se la numerazione debba seguire l'ordine delle date è una questione da verificare con il commercialista, e una serie separata per le fatture differite la evita. Una data futura, o di un anno diverso da quello del numero, è rifiutata (`422`).
- È rifiutata anche una data di un anno precedente a quello in cui hai iniziato a usare OpenFatture (`422 numbering.year_not_open`): i numeri di quell'anno sono stati assegnati con il software che usavi prima, quindi OpenFatture non può conoscere il successivo. Numera quella fattura lì.
- La finalizzazione usa il profilo dell'azienda com'è in quel momento. Se la bozza indica `derivation_stale`, i totali della fattura finalizzata saranno diversi da quelli della bozza: guarda prima l'anteprima.
- Da quel momento la data è fissata: se riapri la fattura in seguito, la data resta quella.
- In modalità live l'azienda deve prima aver attivato la modalità live (`403 live_mode_not_activated`).
- Se si finalizzano molte fatture della stessa serie nello stesso momento, una richiesta può rispondere `503` con `Retry-After`: ripetila.

`GET /v1/invoices/{id}/xml` scarica il file: la risposta reindirizza a un link di download valido 5 minuti. Un'app nel browser non può seguire quel reindirizzamento con `fetch`; chiede `GET /v1/invoices/{id}/xml?redirect=false`, che restituisce il link in JSON, e poi apre il link. L'intestazione `OpenFatture-Artifact: canonical` indica che è il file generato alla finalizzazione; il file effettivamente inviato allo SdI arriverà con l'invio. In modalità test la prima Causale del file dice che è un documento di prova: non inviarlo mai. OpenFatture conserva i file in modalità test per 90 giorni e le copie di lavoro dei file live per 400 giorni (dopo, `410 artifact_unavailable`). Non è un sistema di conservazione a norma: tieni una tua copia.

In modalità live scaricare il file conta come emettere la fattura: potresti caricarlo tu stesso sullo SdI. Per questo il primo download spetta a chi può finalizzare, e da quel momento la fattura non si può mai annullare (`409 invoice_exported`) e il suo numero non viene mai riassegnato. Se lo SdI ha scartato il file che hai caricato, la fattura non è mai stata emessa: riaprila con `{"reason": "sdi_rejected"}`, correggila, finalizzala di nuovo e caricala, preferibilmente entro cinque giorni dalla notifica di scarto. Mantiene il suo numero e la sua data (`422 numbering.date_held` se cambi la data). Dopo la consegna da parte dello SdI, la corregge solo una nota di credito.

## Riaprire e annullare

Una fattura finalizzata e non inviata si può modificare o ritirare:

- `POST /v1/invoices/{id}/reopen` la riporta a bozza, come nuova revisione, con lo stesso numero e la stessa data. Modificala, poi finalizzala di nuovo: mantiene il suo numero. Una bozza riaperta non si può eliminare.
- `POST /v1/invoices/{id}/void` la ritira e libera il numero, che la finalizzazione successiva riusa. Funziona solo finché ha l'ultimo numero della sua serie e del suo anno, così nessun numero viene saltato; altrimenti la risposta è `409 void_not_highest`: riapri la fattura per correggerla.
- Una fattura live il cui file è stato scaricato non si annulla mai, e si riapre solo dopo che lo SdI ha scartato quel file (vedi sopra).

## Riepilogo

`GET /v1/invoices/summary?year=2026` conta le fatture dell'anno per stato e somma quelle finalizzate (`document_total` e `revenue_effect`, in cui una nota di credito conta in negativo). Una fattura riaperta conta come bozza finché non viene finalizzata di nuovo.

## Invio (in arrivo)

L'invio consegna il file allo SdI, tramite la sandbox in modalità test, e la fattura segue l'esito dello SdI fino a `delivered`.
