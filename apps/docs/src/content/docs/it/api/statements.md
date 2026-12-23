---
title: Movimenti da estratto conto
description: Importa i movimenti contabilizzati in euro senza caricare l’estratto conto, duplicare le righe già presenti o registrare un altro pagamento.
sidebar:
  order: 4.82
---

Il movimento descrive una voce del conto bancario. Un [incasso o pagamento](/docs/it/api/collections/) collega il denaro a una fattura o a un acquisto. L’importazione lascia invariati i saldi delle partite, le note di credito e i solleciti. Queste operazioni non si collegano alla banca e non trasferiscono denaro.

## Assegna i permessi

Lo storico comprende entrate e uscite. Servono tutti e quattro i permessi aziendali.

| Attività | Permesso sui movimenti | Altri permessi necessari |
| --- | --- | --- |
| Consultazione | `statements:read` | `collections:read`, `invoices:read`, `received_invoices:read` |
| Importazione | `statements:write` | `collections:read`, `invoices:read`, `received_invoices:read` |

La scrittura comprende la lettura della stessa risorsa. Titolari e amministratori possono importare. Il commercialista può consultare lo storico. Ai collaboratori serve un incarico con permessi espliciti, anche se prima avevano il ruolo di membro senza limitazioni. La sola approvazione delle fatture non dà accesso. Scegli una chiave operativa con permessi espliciti per una sola azienda. Le chiavi di account, quelle degli agenti e le vecchie chiavi senza limiti non possono usare questi percorsi.

## Prova un’importazione

Usa un’azienda di test con dati fittizi. Assegna un codice breve e stabile a ciascun conto, per esempio `main`. Mantienilo tra estratti e applicazioni. Se cambi codice, il movimento risulterà nuovo.

1. Scegli solo i **movimenti contabilizzati in euro**. Confronta data contabile, importo e verso con l’estratto conto. Usa `credit` per le entrate e `debit` per le uscite. Indica un importo positivo con due decimali. La data non può superare la giornata corrente a Roma.
2. Calcola `reference_sha256` sui byte UTF-8 dell’identificativo stabile e univoco della voce nella fonte. Rispetta maiuscole e zeri iniziali. Due movimenti identici per data e importo possono essere distinti. Se manca un identificativo stabile, chiarisci la corrispondenza prima di importare.
3. Calcola `evidence_sha256` sui byte del file originale. Conserva il file e la corrispondenza in un luogo riservato. Non inviare il file, l’identificativo in chiaro, le coordinate bancarie, i nomi o le causali. L’esempio usa impronte fittizie.
4. [Importa un movimento](/docs/it/api/operations/import-statement-movement/) con `POST /v1/statement_movements`.

```json
{
  "account": "main",
  "reference_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "evidence_sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "date": "2026-12-01",
  "direction": "credit",
  "amount": "40.00",
  "currency": "EUR"
}
```

Un nuovo movimento restituisce 201 e un identificativo `stm_…`. A parità di conto, riferimento, azienda e modalità, una ripetizione restituisce 200 anche se cambia il file. Restano la persona o la chiave che ha importato per prima, l’impronta iniziale e i dati contabili. La risposta mostra lo stato attuale. Se per lo stesso riferimento cambiano importo, verso o data contabile ricevi `409 statement_conflict`. Confronta i file prima di proseguire. Evita di creare un nuovo riferimento per aggirare il conflitto.

## Controlla il risultato

- [Leggi un movimento](/docs/it/api/operations/retrieve-statement-movement/) con `GET /v1/statement_movements/{id}`. Controlla azienda, modalità, codice del conto e riferimento. L’impronta di verifica copre il JSON canonico senza `review_sha256`.
- [Elenca il mese](/docs/it/api/operations/list-statement-movements/) con `GET /v1/statement_movements?period=2026-12&account=main&direction=credit&state=unmatched`. Il mese segue la data contabile. L’ordine è decrescente per ID di importazione. Mantieni i filtri e segui tutti i cursori anche dopo una pagina vuota.
- Una nuova voce parte da `matched: "0.00"` e ha l’intero importo in `remaining`. Confronta il numero di movimenti e i totali con la fonte, separando entrate e uscite. Un’importazione parziale non dimostra la completezza del conto. Se perdi una risposta, ripeti gli stessi movimenti.
