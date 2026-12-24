---
title: Bozze di fatture ricorrenti
description: Controlla una fattura emessa, pianifica le bozze, sospendi o salta un ciclo e recupera la stessa bozza dopo un’interruzione.
sidebar:
  order: 4.14
---

Il piano appartiene a un’attività e a una modalità. Registra le condizioni della vendita e un calendario con un numero definito di cicli. Ogni bozza richiede una richiesta tua o di un’integrazione autorizzata. La sola creazione del piano non avvia un processo automatico. **Il piano non assegna numeri, non invia e non effettua addebiti.** Controlla ogni nuova bozza nel [normale percorso di fatturazione](/docs/it/api/invoices/).

## Scegli permessi e conferme

- Per leggere servono `recurring_invoices:read` e `invoices:read`. L’anteprima richiede anche `customers:read`. La scrittura include la lettura corrispondente.
- Per creare un piano o generare una bozza servono `recurring_invoices:write`, `invoices:write` e `customers:read`. Per sospendere, saltare, riprendere o interrompere servono scrittura dei piani e lettura delle fatture. Possono gestire i piani titolari, amministratori, approvatori, collaboratori con permessi espliciti e chiavi dedicate a un’attività. Il commercialista può leggere. Sono escluse le chiavi di account, quelle per agenti e le vecchie chiavi senza permessi espliciti.
- Con `review_each` ogni nuova bozza richiede il controllo esplicito `draft_checked: true`. Con `draft_only` anche una chiave dell’attività può richiedere le bozze del giorno con `execution: "runner"`. In questo caso ometti `draft_checked`. Configura l’eventuale esecuzione periodica nell’integrazione. Non assegnare alla chiave i permessi di emissione o invio.

## Verifica modello e calendario

Leggi `GET /v1/invoices/{id}`. Scegli una TD01 emessa con esito RC o MC, un cliente italiano salvato, RF01 o RF19 e totale positivo. Sono esclusi PA, prestazioni sanitarie escluse dallo SdI, regimi speciali, righe con periodo, riferimenti ad altri documenti, personalizzazioni dell’XML, rettifiche collegate e fatture generate da un altro piano.

Invia `POST /v1/recurring_invoices/preview`. Sostituisci identificativo, versione, impronta e date di esempio con i valori correnti. La prima data effettiva deve essere successiva alla vendita di origine e non precedente a oggi, secondo l’ora di Roma.

```json
{
  "reference": "RIN-2026-01",
  "source": {
    "id": "inv_01JF9B6Z3V8Q4W2N7R5T0YXKCB",
    "version": 5,
    "review_hash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "release_policy": "review_each",
  "cadence": {
    "start_date": "2026-12-08",
    "interval": "monthly",
    "cycles": 12,
    "short_month": "last_day",
    "weekend": "next_monday"
  }
}
```

Controlla `template`, un calcolo con data odierna per la verifica, e `calendar` per le date effettive di bozza e pagamento. Le descrizioni vengono copiate. Controlla eventuali mesi o numeri d’ordine rimasti nel testo. Note libere, riferimento esterno, metadati e numero della fattura originale non vengono riportati. L’intervallo di pagamento iniziale di 0–366 giorni di calendario si applica alla data effettiva di ogni bozza. In assenza di una scadenza, il piano non ne aggiunge una.

- Scegli `monthly`, `quarterly` o `yearly` per 1–120 cicli mensili, trimestrali o annuali. Il giorno di partenza resta il riferimento per tutti i cicli.
- Se il giorno manca, `last_day` usa la fine del mese. Con `skip` il calendario registra `missing_day` e consuma il ciclo. Nei mesi successivi resta valido il giorno di partenza.
- `keep` mantiene la data. `next_monday` o `previous_friday` spostano sabato e domenica al lunedì successivo o al venerdì precedente, anche a cavallo del mese o dell’anno. Il calendario non considera le festività. Le date delle bozze sono promemoria operativi. Prima di assegnare il numero controlla la data dell’operazione e i termini applicabili.

Dopo il controllo invia gli **stessi campi** a `POST /v1/recurring_invoices` aggiungendo `review_sha256` dell’anteprima e `terms_checked: true`. Un nuovo piano restituisce 201. La stessa richiesta con lo stesso autore, riferimento e contenuto restituisce 200 con lo stato aggiornato. Per ogni fattura di origine può esistere un solo piano attivo o sospeso.

## Genera una bozza

Consulta `GET /v1/recurring_invoices?due=today` e `?due=overdue`. Segui `next_cursor` anche nelle pagine filtrate vuote. Leggi `GET /v1/recurring_invoices/{id}` e controlla attività, modalità, stato, calendario e condizioni approvate. Il giorno `next.draft_on`, secondo l’ora di Roma, invia `POST /v1/recurring_invoices/{id}/drafts`. Sostituisci versione corrente, impronta dello stato, `next.occurrence_key` e totale.

```json
{
  "version": 1,
  "state_sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "occurrence_key": "rcr_01JF9B6Z3V8Q4W2N7R5T0YXKCB/001",
  "expected_total": "122.00",
  "execution": "reviewed",
  "draft_checked": true
}
```

Cerca la chiave in `history`. Apri la fattura indicata da `history[].invoice` per verificarne lo stato. `origin_recurrence` conserva origine, ciclo e impronta della prima bozza. Le modifiche possono cambiare l’impronta corrente. Se perdi la risposta, ripeti la stessa richiesta con lo stesso autore. Dopo l’eliminazione della bozza resta il collegamento storico e il ciclo rimane consumato. Un secondo piano non può generare una bozza per la stessa origine e la stessa data.

## Gestisci le eccezioni

Invia `version`, `state_sha256`, `confirmed: true` e `action` con POST a `/v1/recurring_invoices/{id}/actions`. Usa `pause`, `resume`, `skip` o `cancel`. Solo `skip` richiede anche `occurrence_key` del prossimo ciclo. La sospensione mantiene le date. Prima di riprendere, verifica e salta esplicitamente le date trascorse. Non vengono create bozze retrodatate o recuperi automatici. Gestisci separatamente eventuali operazioni da fatturare.

Un errore 409 richiede una nuova lettura. Controlla autore, stato, modello, cliente, cedente, regole fiscali, data e documenti già generati. Per cambiare condizioni o frequenza, sospendi e controlla quanto già fatturato, interrompi il vecchio piano e verifica quello sostitutivo con un nuovo riferimento. L’interruzione è definitiva e lascia intatte le bozze e le fatture precedenti. Se il cambio del cliente o del trattamento fiscale rende inutilizzabile l’originale, verifica una nuova vendita separatamente.
