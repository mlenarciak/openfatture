---
title: Bozze di fatture ricorrenti
description: Controlla una fattura emessa, pianifica le bozze, sospendi o salta un ciclo e recupera la stessa bozza dopo un’interruzione.
sidebar:
  order: 4.14
---

Il piano appartiene a un’attività e a una modalità. Registra le condizioni della vendita e un calendario con un numero definito di cicli. Puoi richiedere le bozze una alla volta, tramite un’integrazione o con l’automazione di Openfatture. La sola creazione del piano non avvia un processo automatico. **Il piano non assegna numeri, non invia e non effettua addebiti.** Controlla ogni nuova bozza nel [normale percorso di fatturazione](/docs/it/api/invoices/).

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

## Consulta i piani nell’applicazione

Nell’attività selezionata apri **Fatture → Fatture ricorrenti**. Filtra i piani per stato, bozze da preparare oggi o date superate. Apri una riga per confrontare fattura di origine, cliente, importo, modello verificato, calendario e scadenze dei pagamenti. Ogni documento generato rimanda al ciclo di origine. Modificarlo o eliminarlo non libera la data. Se il piano automatico è sospeso, controlla il motivo sopra il calendario.

L’elenco usa `GET /v1/recurring_invoices`. Ogni riga riporta in `customer_name` il nome del cliente dal modello verificato. Il dettaglio include anche il modello completo e lo storico.

## Crea un piano da una fattura emessa

Apri una fattura emessa idonea e scegli **Pianifica bozze**. Se c’è già un piano attivo o sospeso, aprilo dal collegamento. Altrimenti scegli riferimento, prima data, frequenza, numero di cicli, regole per i mesi brevi e i fine settimana e modalità di creazione delle bozze. Scegli **Verifica piano**. Controlla la prima data effettiva, le scadenze dei pagamenti, il cliente, le descrizioni e i totali. Se modifichi le impostazioni devi ripetere la verifica.

Salva dopo aver confermato l’anteprima. Per consentire le richieste automatiche serve una seconda conferma esplicita. Le integrazioni abilitate potranno richiedere le bozze. Per l’esecuzione automatica da parte di Openfatture serve l’autorizzazione separata descritta sotto. Se la risposta si interrompe, riprova con gli stessi dati o riapri la fattura di origine e cerca il piano.

Per cercare il piano aperto, le integrazioni possono usare `?source=inv_…&status=active` e poi, se manca, `?source=inv_…&status=paused`. La prima pagina di ogni ricerca usa il collegamento diretto alla fattura di origine. Alla creazione viene comunque controllata l’unicità del piano.

## Gestisci un ciclo nell’applicazione

Da **Fatture → Fatture ricorrenti**, apri un piano. **Crea bozza** è disponibile nella data effettiva del ciclo, secondo il calendario di Roma. Verifica cliente, data e importo, seleziona la conferma e salva. **Controlla bozza** apre la fattura senza numero. Emissione e invio restano operazioni separate.

- **Sospendi** ferma le richieste di nuove bozze, comprese quelle automatiche. **Riprendi** mantiene le date originali. Se una data è passata, usa prima **Salta ciclo**. Il salto consuma il ciclo in via definitiva, anche per una data futura.
- **Termina piano** chiude i cicli rimanenti. Lo storico, le bozze e le fatture già create restano disponibili. Se perdi la risposta, aggiorna il calendario prima di ripetere l’azione. Il ciclo completato conserva il collegamento al documento.
- Nei piani che consentono le richieste automatiche, solo un titolare diretto dell’azienda può scegliere **Attiva bozze automatiche**. Controlla la disponibilità e le condizioni, poi conferma separatamente. Se la data prevista è oggi, il servizio può già preparare la bozza. **Revoca autorizzazione** ferma l’automazione di Openfatture. Le integrazioni abilitate possono ancora richiedere bozze se il piano è attivo. Sospendi il piano per fermarle. La ripresa richiede una nuova autorizzazione per riattivare il servizio.

Chi gestisce il piano può sospenderlo, riprenderlo, saltare un ciclo o terminarlo. Per creare una bozza servono anche la lettura dei clienti e la scrittura delle fatture. Il commercialista può consultare il calendario e aprire i documenti collegati.

## Autorizza le bozze automatiche

Se il servizio è configurato, un titolare dell’attività può autorizzare Openfatture a preparare bozze senza numero. Accedi con il tuo profilo di titolare e seleziona attività e modalità. Le chiavi API non possono autorizzare il servizio. In produzione il collegamento diretto allo SdI deve essere già attivo.

1. Apri un piano `draft_only` attivo e controlla modello e date. Leggi `GET /v1/recurring_invoices/{id}/automation`. Confronta attività, modalità, versione e `state_sha256` con il piano. Verifica `available` e `reason`. Se il servizio non è disponibile puoi ancora richiedere le singole bozze per i piani idonei.
2. Invia con POST allo stesso indirizzo i valori correnti `version`, `state_sha256` e `review_sha256` insieme a `enabled: true` e `confirmed: true`. Controlla che il piano restituito riporti `enabled` in `automation.status`. Finché il servizio è attivo prepara le bozze alle date previste. Disattivalo prima di richiedere una bozza a mano o saltare una data.
3. Segui `history` nel piano. Anche in caso di ritardi o nuovi tentativi conta il giorno corrente a Roma. Una data superata o una modifica ai permessi del titolare, all’attività, alle parti o alle condizioni fiscali può sospendere il piano con stato `held` in `automation.status`. Controlla `automation.reason` e la prossima data. Gestisci separatamente le vendite arretrate e salta le date già trascorse prima di riprendere.
4. Per revocare l’autorizzazione, ripeti il POST del punto 2 con i dati aggiornati e `enabled: false`. Anche la sospensione e l’interruzione revocano l’autorizzazione. Alla ripresa serve una nuova conferma per le bozze automatiche. La revoca lascia le bozze già create. Se la risposta si interrompe rileggi il piano per verificare cosa è già avvenuto.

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
