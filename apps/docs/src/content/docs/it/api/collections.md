---
title: Scadenziario, incassi e pagamenti
description: Registra pagamenti parziali, controlla il residuo e correggi gli errori senza cancellare i movimenti.
sidebar:
  order: 4.8
---
Una fattura emessa può essere ancora da saldare. In **Scadenziario** scegli **Incassi** o **Pagamenti ai fornitori** e apri i dettagli del documento. Controlla importo originario, note di credito, movimenti e residuo. Ogni registrazione è in euro. Non sposta denaro, non invia email e non modifica la fattura, l’esito dello SdI o l’acquisto approvato.

Per preparare una copia o un promemoria vedi [Copie e promemoria](/docs/it/api/communications/).

Per controllare le registrazioni usa i [movimenti da estratto conto](/docs/it/api/statements/).

## Prova in un’azienda di test

Usa una chiave aziendale con `collections:read` e `invoices:read` per gli incassi o `received_invoices:read` per i pagamenti ai fornitori. `collections:write` comprende la lettura delle partite e consente di registrare, stornare e sospendere. Assegna i permessi esplicitamente. Il commercialista può consultare lo storico.

1. Approva l’[acquisto di esempio da 122 €](/docs/it/api/purchases/). Usa il suo ID `pur_…`. Per una vendita serve l’ID `inv_…` di una fattura o nota di debito con esito confermato.
2. Leggi `GET /v1/open_items?side=payable&state=all`. Senza filtri trovi gli incassi aperti. Segui `next_cursor` anche dopo pagine vuote, con gli stessi filtri. Usa `overdue`, `review` o `settled` per restringere la ricerca.
3. Leggi `GET /v1/open_items/{id}` subito prima dell’operazione. Conserva `balance_token` e verifica controparte, importo in euro, sospensioni e note di credito.
4. Per registrare un pagamento di 40,50 € dell’esempio usa `POST /v1/purchases/{id}/payments`. Per un incasso usa `POST /v1/invoices/{id}/payments`. Sostituisci il token. La data deve essere compresa fra quella del documento e la data di oggi a Roma.

```json
{
  "action": "record",
  "date": "2026-12-03",
  "amount": "40.50",
  "method": "transfer",
  "reference": "purchase-18200-part-01",
  "balance_token": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

Rileggi il saldo. L’esempio dà `paid: "40.50"` e `remaining: "81.50"`. Conserva l’ID `pay_…` del movimento. Usa un riferimento interno distinto per ogni rata, univoco per azienda e modalità. Escludi IBAN, nomi e segreti. Se perdi la risposta, ripeti la richiesta **identica** con stessa credenziale, riferimento e token originale. Il primo inserimento restituisce 201, la ripetizione restituisce lo stesso movimento con 200. Dopo un 409 controlla lo storico prima di agire. Non generare un altro riferimento per aggirare il conflitto.

## Storna o sospendi

Con `GET` sullo stesso percorso trovi i movimenti dal più recente. Per correggere un errore invia `action: "reverse"` con `reverses` uguale all’ID del movimento, un `reason` come `wrong_document`, un nuovo `reference`, un nuovo `balance_token` e una `date` uguale o successiva al pagamento. Ometti importo e metodo. Lo storno copre l’intero importo una sola volta. Sottrai il valore positivo degli storni quando calcoli il netto. L’originale riporta `reversed_by`. Registra a parte l’importo corretto.

In caso di contestazione usa `POST /v1/open_items/{id}/holds` con il token e `reason: "dispute"`. Riprendi con un token aggiornato e `reason: null`. La sospensione blocca nuovi pagamenti e solleciti, ma permette lo storno. `reminder_eligible` richiede una vendita consegnata, scaduta, con residuo positivo e senza sospensioni o note in verifica. Ricontrolla il valore prima di contattare il cliente. Qui non parte alcun sollecito.

Se ci sono [abbinamenti bancari](/docs/it/api/statements/), annullali prima di stornare un errore di registrazione. Un rimborso effettivo mantiene gli abbinamenti originali. Abbina lo storno a un movimento di verso opposto.

## Applica una nota di credito una volta sola

Per una vendita importata segui la [verifica dello storico](/docs/it/api/history/) e usa l’operazione dedicata alla bozza. L’originale non ha un ID fattura di OpenFatture. Il riepilogo del periodo riporta lo storno in `unallocated_credit` per la riconciliazione separata del credito originario.

Per uno storno parziale specifica in `origin_lines` il numero della riga originaria, a partire da 1, per ogni riga sostitutiva nello stesso ordine. Il trattamento IVA deve corrispondere. Copiando tutte le righe o con una corrispondenza IVA univoca, i collegamenti possono essere automatici. Nei casi ambigui, omettendo i collegamenti restano i controlli per riepilogo IVA e totale. Con riferimenti espliciti viene verificata anche la capienza della singola riga. La numerazione riserva gli importi in un’unica transazione. Solo le note emesse con esito confermato riducono il dovuto. Le prenotazioni in attesa o prive di collegamento richiedono verifica (`credit_review`). Oltre 64 collegamenti contemporanei la partita si blocca.

Una nota successiva al pagamento può generare un’eccedenza (`excess`). Verificala prima di registrare il rimborso. Segui i [webhook firmati](/docs/it/api/webhooks/) `receivable.updated` e `payable.updated` per pagamenti e sospensioni. Per le note controlla anche gli esiti delle fatture. Rileggi sempre la partita aggiornata per ID.

Per ricostruire gli importi di un mese [prepara e verifica il prospetto mensile](/docs/it/api/period-exports/).
