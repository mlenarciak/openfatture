---
title: 'Il ciclo di vita di una fattura'
description: "Come una fattura attraversa l'API di OpenFatture: bozza, validazione e anteprima, poi finalizzazione, invio, riapertura o annullamento."
fiscal: true
last_reviewed: 2026-12-08
sources:
  - https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-9-1
  - https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/guida_fattura_elettronica_dicembre_2025
---
:::note[Pagina in costruzione]
Questa pagina cresce insieme all'API. Bozze, validazione, anteprima, finalizzazione, riapertura, annullamento, il file XML e l'invio in modalità test (tramite la sandbox) sono già disponibili. Seguirà l'invio live.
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
- La finalizzazione usa il profilo dell'azienda com'è in quel momento. Se la bozza indica `derivation_stale`, i totali della fattura finalizzata saranno diversi da quelli della bozza: guarda prima l'anteprima, oppure finalizza con `{"expected_total": "1042.00"}`: se il totale ricalcolato è diverso, non viene assegnato alcun numero e la risposta è `422` (`total_mismatch`, con il totale calcolato e il suo dettaglio).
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

`GET /v1/invoices/summary?year=2026` conta le fatture dell'anno per stato e somma quelle numerate, finalizzate e inviate (anche scartate: mantengono il numero) (`document_total` e `revenue_effect`, in cui una nota di credito conta in negativo). Una fattura riaperta conta come bozza finché non viene finalizzata di nuovo.

## Invio

`POST /v1/invoices/{id}/send` trasmette allo SdI una fattura finalizzata. La risposta è immediata e breve: l'ID della fattura, il suo stato (`submitting`) e il nuovo tentativo (`transmission: {"number": 1, "state": "queued"}`), nulla del contenuto della fattura, perché una chiave con il solo `invoices:send` non può leggere le fatture. Un worker invia il file poco dopo. Rileggi la fattura (`sdi.phase`, poi l'esito), o attendi i suoi eventi, per seguirla. `finalize: true` finalizza prima una bozza; Se il totale non è quello atteso, `expected_total` blocca l'invio (`422 validation_failed`, voce `total_mismatch`, con il dettaglio del totale calcolato se il tuo ruolo o la tua chiave può leggere le fatture). Con `finalize: true` il controllo avviene mentre la finalizzazione ricalcola la bozza alla data di oggi, così una bozza il cui totale è cambiato dall'ultimo salvataggio viene rifiutata prima di ricevere un numero.

Lo stato segue poi la risposta dello SdI:

| Stato | Cosa è successo | Emessa? |
| --- | --- | --- |
| `submitting` | In coda o affidata al provider, senza risposta (`sdi.phase`: `queued`, `in_flight`, `reconciling`). | in attesa |
| `submitted` | Lo SdI ha ricevuto il file (ha un `sdi.sdi_id`) e non ha ancora risposto. | in attesa |
| `delivered` | Ricevuta di consegna (RC): lo SdI l'ha recapitata al cliente. | sì |
| `not_delivered` | Ricevuta di impossibilità di recapito (MC): lo SdI non è riuscito a recapitarla e l'ha messa a disposizione del cliente nella sua area riservata del sito dell'Agenzia delle Entrate. La fattura è comunque emessa: avvisa il cliente che la trova lì (a un cliente privato consegna anche una copia, via e-mail o su carta). | sì |
| `rejected` | Notifica di scarto (NS): lo SdI ha scartato il file. `sdi.errors` elenca i codici dello SdI con la sua descrizione e cosa fare. La fattura non è emessa: inviala di nuovo, con lo stesso numero e la stessa data. | no |
| `transmission_failed` | Il file non è arrivato allo SdI. Invialo di nuovo. | no |

`fiscal_issuance` dice lo stesso in una parola: `issued` dopo RC o MC, `pending` in attesa, altrimenti `not_issued`.

- Ogni invio è un nuovo **tentativo**, con il suo nome file. `GET /v1/invoices/{id}/transmissions` li elenca ("tentativo 2 di 2"), ciascuno con il file, l'identificativo SdI, le ricevute e tutti gli errori. Una fattura scartata, o la cui trasmissione non è riuscita, si può inviare di nuovo; una ancora in trasmissione risponde `409 transmission_in_progress`, una emessa `409 invoice_already_issued` (si corregge con una nota di credito). Una fattura inviata non si annulla mai (`409 invoice_sent`).
- Un file non viene mai inviato due volte per errore: il worker esegue ogni tentativo una volta sola e, se la risposta del provider va persa, OpenFatture verifica se il file è arrivato invece di inviarlo di nuovo.
- Prima che un file parta, OpenFatture lo rilegge e verifica che riporti la tua azienda (partita IVA, codice fiscale, regime fiscale), il numero e la data della fattura e la modalità giusta. Se qualcosa non torna, non invia nulla: la fattura è `transmission_failed` con `sdi.operator_alarm: true`, un operatore di OpenFatture viene avvisato e la fattura non si può reinviare né riaprire finché l'operatore non decide (`409 transmission_awaiting_operator`).
- Per correggere una fattura scartata, o la cui trasmissione non è riuscita, riaprila (`POST …/reopen`): torna bozza con lo stesso numero e la stessa data. Modificala (non la data: `422 numbering.date_held`), finalizzala e inviala di nuovo: il nuovo invio è il tentativo successivo. Una fattura in attesa di un operatore non si può riaprire.
- L'invio live non è ancora disponibile: in modalità live `send` risponde `409 live_transmission_unavailable` (e `403 live_mode_not_activated` prima dell'attivazione). La chiave API di un agente richiede l'approvazione di una persona per inviare (`403 approval_required`).

### In modalità test: la sandbox

In modalità test il provider è una sandbox che si comporta come lo SdI, con codici e ricevute reali, e non lo raggiunge mai. Controlla il file come lo SdI. Scegli l'esito con il codice destinatario del cliente:

| Codice destinatario | Esito |
| --- | --- |
| `RC00000` | consegnata |
| `MC00000` | impossibilità di recapito (nell'area riservata, emessa) |
| `TF00000` | trasmissione non riuscita |
| `SL00000` | resta `submitted` per 48 ore sull'orologio della sandbox, poi consegnata: simula una notifica per decidere prima |

Una NS simulata con un test helper fa dimenticare il file alla sandbox, perché lo SdI non conserva i file scartati: il reinvio non è un duplicato; una RC o MC su un file che la sandbox scarta viene ignorata.

Oppure invia con un `test_scenario`, per esempio `{"outcome": "NS", "errors": ["00423"]}`, eventualmente con un `delay` sull'orologio della sandbox (`"PT2H"`). Per una fattura `submitted`, `POST /v1/test_helpers/invoices/{id}/sdi_notifications` con `{"type": "RC"}`, `{"type": "MC"}` o `{"type": "NS", "errors": ["00423"]}` simula subito quella ricevuta (`202`; altrimenti `409 transmission_not_open`). I test helper rispondono `404` in modalità live.

In modalità test una fattura emessa si può inviare di nuovo con un `test_scenario`, per provare un reinvio: la sandbox ricorda la fattura e scarta la copia con `00404` (duplicato), come farebbe lo SdI. La fattura resta emessa.
