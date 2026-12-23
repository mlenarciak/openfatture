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

## Abbina incassi e pagamenti già registrati

L’abbinamento spiega una registrazione esistente senza crearne una nuova. Per ogni rettifica servono insieme `statements:write`, `collections:write`, `invoices:read` e `received_invoices:read`. La chiave che può solo importare non può decidere gli abbinamenti.

1. Cerca il `pay_…` in `GET /v1/invoices/{id}/payments` o `GET /v1/purchases/{id}/payments`. Controlla data, riferimento, importo e documento. Se il pagamento manca, segui prima la [procedura di registrazione](/docs/it/api/collections/).
2. [Leggi la registrazione](/docs/it/api/operations/retrieve-payment-reconciliation/) con `GET /v1/payments/{id}/reconciliation`. Verifica `eligible`, `direction`, `remaining` ed eventuali storni. Per gli incassi serve un’entrata, per i pagamenti ai fornitori un’uscita. Un rimborso effettivo ha verso opposto.
3. [Leggi il movimento](/docs/it/api/operations/list-statement-adjustments/) con `GET /v1/statement_movements/{id}/adjustments`. Confronta `movement` con l’estratto conservato. L’importo da solo non basta a stabilire la corrispondenza.
4. [Registra una quota](/docs/it/api/operations/adjust-statement-movement/) con `POST /v1/statement_movements/{id}/adjustments`. Copia versione e impronta del movimento, poi l’impronta distinta della registrazione. Sostituisci i valori illustrativi qui sotto. La quota deve rientrare in entrambi i residui.

```json
{
  "action": "allocate",
  "version": 0,
  "review_sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  "payment": "pay_01JF9B6Z3V8Q4W2N7R5T0YXKCB",
  "payment_review_sha256": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
  "amount": "30.01"
}
```

Un’entrata di 54 € può coprire 30,01 € di un incasso e 23,99 € di un altro. Se il primo incasso è di 50,01 €, un secondo movimento può coprire i 20,00 € residui. Rileggi entrambe le situazioni prima di assegnare ogni quota. L’API aggiorna i due storici in un’unica transazione. La stessa richiesta ripetuta dallo stesso utente o chiave restituisce 200 con la rettifica originale anche dopo un’altra modifica. Una nuova rettifica restituisce 201. Dopo un conflitto aggiorna entrambi i saldi e rivaluta la scelta.

### Correggi un abbinamento

Per ogni azione usa la stessa POST con `version` e `review_sha256` aggiornati del movimento.

| Azione | Altri campi | Effetto |
| --- | --- | --- |
| `release` | `payment` originale, `payment_review_sha256` aggiornato, `releases` con la versione del movimento al momento dell’abbinamento e `reason` tra `wrong_payment`, `duplicate` e `correction` | Annulla l’intera quota una sola volta. Per modificarla abbina di nuovo l’importo corretto. |
| `exclude` | `reason` tra `outside_books`, `duplicate` e `bad_import` | Esclude una voce priva di abbinamenti. Rimangono visibili il residuo integrale e la prova. |
| `reopen` | `reason` pari a `review` | Riporta una voce esclusa tra quelle da abbinare. |

Prima di stornare un errore di registrazione annulla tutti gli abbinamenti della voce errata. Dopo la correzione entrambe le registrazioni sono escluse dagli abbinamenti. Usa `returned` solo in caso di rimborso effettivo. Il pagamento originale conserva i suoi abbinamenti e il rimborso ha una registrazione distinta. Per lo storno usa sempre il percorso dei pagamenti.

### Verifica entrambi gli storici

Le due letture restituiscono fino a 20 rettifiche per pagina. Segui tutti i cursori senza cambiare filtri. Se lo storico cambia, riparti dalla prima pagina. Ogni voce contiene `record_sha256` calcolato sul JSON canonico senza quel campo. Segui `previous_sha256` per `version` decrescente nel movimento e `payment_previous_sha256` per `payment_version` decrescente nella registrazione. Questi contatori sono indipendenti dalla versione del saldo della fattura. La prima voce di ogni storico ha l’impronta precedente nulla.
