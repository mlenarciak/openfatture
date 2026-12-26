---
title: Dal preventivo alla bozza
description: Salva le condizioni verificate, registra la risposta del cliente e recupera la conversione in caso di risposta persa.
sidebar:
  order: 4.12
---

Il preventivo ha un riferimento commerciale e una data di validità. Non assegna numeri di fattura, non genera incassi o crediti e non invia email né file allo SdI. La conversione crea una sola bozza modificabile, senza numero. Il preventivo resta nella stessa attività e modalità.

## Nell’app

1. Scegli l’attività e apri **Preventivi → Nuovo preventivo**. Compila i dati del cliente e le righe. Puoi inserire il destinatario solo per questa offerta. Controlla le imposte indicate nell’anteprima.
2. Verifica l’anteprima, scegli un riferimento univoco e una scadenza, poi conferma. Scarica il PDF originale per condividerlo di persona. Controlla lo stato prima di usare una copia precedente.
3. In **Registra l’esito**, scegli esito, provenienza e data. Seleziona il file di prova (fino a 32 MiB). Il browser trasmette solo l’impronta SHA-256. Verifica l’esito e i poteri di chi ha risposto. Conserva tu l’originale. La conferma è definitiva.
4. Filtra i preventivi accettati, apri quello che ti interessa e conferma una sola volta **Crea bozza di fattura**. Se perdi la risposta, riapri il preventivo. Scegli **Apri fattura** per controllare la bozza, le condizioni e il rimando al preventivo. Un avviso segnala modifiche successive. Se elimini la bozza, la conversione rimane registrata.

## Dividi i compiti

| Attività | Permessi aziendali necessari |
| --- | --- |
| [Elenco](/docs/it/api/operations/list-quotes/) e [dettaglio](/docs/it/api/operations/retrieve-quote/) | `quotes:read`. Anche gli altri due permessi sui preventivi includono la lettura. |
| [Preparazione](/docs/it/api/operations/create-quote/) | `quotes:write` e `invoices:read` per anteprima e creazione |
| [Registrazione dell’esito](/docs/it/api/operations/record-quote-decision/) | `quotes:decide` |
| [Conversione in bozza](/docs/it/api/operations/convert-quote/) | `quotes:write` e `invoices:write` |

Con un cliente in rubrica serve anche `customers:read` per anteprima, creazione e conversione. `invoices:write` include `invoices:read`. La lettura mostra anche indirizzi, dati fiscali, istruzioni di pagamento e impronte delle prove. Abilita solo persone e applicazioni autorizzate a consultarli.

Titolari, amministratori e approvatori possono svolgere tutte le operazioni. Il commercialista può leggere. Un collaboratore senza restrizioni sulle fatture può preparare e convertire i preventivi. Per attestare un esito serve una delega esplicita al collaboratore. Con i permessi personalizzati occorrono tutte le autorizzazioni indicate. Sono esclusi utenti in sola visualizzazione, agenti, chiavi di account e vecchie chiavi senza limiti.

## Prova in sandbox

1. Scegli una [S.r.l. di prova](/docs/it/api/first-sale/) e una chiave aziendale di test dedicata con i permessi necessari. Usa un cliente fittizio. Prepara la vendita con [POST /v1/invoices/preview](/docs/it/api/operations/preview-invoice/). Ometti `date` per usare la data odierna di Roma. Scegli una vendita positiva TD01 in RF01 o RF19. Sono esclusi regimi aggiuntivi, PA e prestazioni sanitarie fuori dallo SdI.
2. Controlla cliente, prezzi, imposte, eventuale bollo e condizioni di pagamento. Inserisci la **richiesta** originale in `offer`. Aggiungi `review_hash` dall’anteprima, un `reference` stabile come `OFF-2026-07` e una data `valid_until` pari o successiva a oggi. Maiuscole e minuscole contano. Invia i quattro campi a `POST /v1/quotes`. La prima risposta restituisce 201 e un ID `qte_…`. Conserva `quote_sha256` insieme alle condizioni salvate.
3. Registra l’esito su `POST /v1/quotes/{id}/decisions`. Sostituisci le due impronte e la data di questo esempio. Calcola lo SHA-256 della comunicazione che conservi in privato. Non caricare qui l’originale.

```json
{
  "action": "accept",
  "channel": "email",
  "occurred_on": "2026-12-07",
  "quote_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "evidence_sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "evidence_checked": true
}
```

Chi registra l’esito dichiara un’accettazione, un rifiuto (`decline`) o un ritiro (`withdraw`). OpenFatture non identifica il cliente e non convalida la firma. Verifica separatamente i poteri di chi ha risposto e conserva la prova. La data della decisione deve essere compresa fra quella del preventivo e oggi. Registra l’esito entro la fine di `valid_until` secondo l’ora di Roma. Il primo esito è definitivo. Senza risposta il preventivo passa a `expired`. Un’accettazione registrata in tempo può essere convertita più avanti.

4. Verifica di nuovo le condizioni accettate. Invia a `POST /v1/quotes/{id}/draft` il valore `decision.decision_sha256`, la data della fattura compresa fra l’accettazione e oggi e l’importo esatto `offer.totals.document_total`.

```json
{
  "decision_sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  "date": "2026-12-08",
  "expected_total": "122.00",
  "terms_checked": true
}
```

Leggi a parte `GET /v1/invoices/{conversion.invoice}`. Verifica `origin_quote.id` e confronta `origin_quote.draft_review_hash` con `review_hash` della fattura attuale. Se differiscono il documento è cambiato dopo la conversione. Conferma le modifiche con il cliente prima di procedere con [emissione e invio](/docs/it/api/first-sale/).

## Scarica l’offerta originale

[GET /v1/quotes/{id}/pdf](/docs/it/api/operations/retrieve-quote-pdf/) richiede `quotes:read`. Imposta `Accept-Language` su `it` o `en`. Il PDF conserva le parti, la validità e le condizioni originali anche dopo scadenza, ritiro o conversione. Leggi lo stato attuale prima di condividerlo. Sono esclusi l’IBAN di pagamento, il campo email del cliente, i metadati interni e le prove dell’esito. Le note e le descrizioni delle righe vengono stampate. Ogni pagina di prova è contrassegnata.

Con l’archivio online aggiungi `?redirect=false` e scarica il file dall’URL temporaneo entro cinque minuti, senza credenziali. Verifica i byte tramite `sha256` nella risposta. L’impronta `quote_sha256` stampata identifica le condizioni ed è uguale nelle due lingue. In locale ricevi direttamente `application/pdf`. Il download non invia l’offerta al destinatario.

## Recupera una risposta persa

Ripeti la stessa richiesta con lo stesso soggetto, attività e modalità. La creazione ripetuta restituisce 200 con lo stato aggiornato. Ripetendo una decisione o una conversione ottieni la stessa prova o lo stesso collegamento. Un altro soggetto autorizzato può consultare il preventivo. Se riusi un riferimento con dati diversi o tenti di cambiare l’esito o la conversione ricevi `409 quote_conflict`. Controlla prima il preventivo salvato.

- Se cambiano il profilo, il cliente salvato o le condizioni ricalcolate, la conversione si blocca. Leggi eventuali errori di validazione. Se necessario prepara una nuova offerta con un riferimento diverso.
- Un `client_reference_id` già usato su un’altra fattura blocca la conversione con `duplicate_client_reference`. Non viene salvata alcuna bozza né alcun collegamento.
- Modificare o eliminare la bozza non permette di convertire di nuovo il preventivo. La fattura eliminata restituisce 404. Concorda il seguito con il cliente prima di preparare una sostituzione.
- Usa `GET /v1/quotes?status=accepted` per trovare i preventivi da convertire. Segui `next_cursor` anche nelle pagine vuote fino a `has_more` falso. Aggiorna per vedere gli ultimi esiti. La creazione della bozza genera l’evento ordinario `invoice.created` senza le prove del preventivo.
