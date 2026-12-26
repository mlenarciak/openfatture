---
title: Movimenti da estratto conto
description: Importa i movimenti contabilizzati in euro senza caricare l’estratto conto, duplicare le righe già presenti o registrare un altro pagamento.
sidebar:
  order: 4.82
---

Il movimento descrive una voce del conto bancario. Un [incasso o pagamento](/docs/it/api/collections/) collega il denaro a una fattura o a un acquisto. L’importazione lascia invariati i saldi delle partite, le note di credito e i solleciti. Queste operazioni non si collegano alla banca e non trasferiscono denaro.

Per conservare gli abbinamenti insieme al prospetto mensile [salva entrambi i file e verifica le impronte](/docs/it/api/statement-exports/).

Se un’applicazione a monte legge i dati bancari, [simula la scadenza del consenso in locale](/docs/it/api/testing/#simula-la-scadenza-del-consenso-bancario) prima di importare i movimenti. Usa solo i file di fantasia forniti.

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

## Importa dallo spazio di lavoro

Vai a **Scadenziario → Movimenti bancari**. Inserisci il codice breve, scegli il CSV riservato e confronta azienda, modalità, numero di righe e i due totali con l’estratto. **Controlla impronta e righe** mostra l’impronta del file e l’inizio dell’impronta di ciascun riferimento. Se cambi codice o file la conferma si azzera. In test puoi provare prima il CSV fittizio.

Conferma solo dopo il controllo. Se interrompi o esci dalla pagina, le righe confermate restano registrate. Quella in corso potrebbe già essere arrivata al server. Verifica lo storico, poi ripeti l’importazione con lo stesso file e codice. In caso di conflitto viene indicata la riga da esaminare. Il riepilogo distingue le voci già presenti e quelle con prova da un file precedente.

In **Storico movimenti** filtra per conto, mese contabile, verso e stato dell’abbinamento. Apri **Fonte** per vedere ID, impronte e autore dell’importazione. Il commercialista può consultare lo storico senza comandi di importazione.

## Controlla un CSV senza connessione

Scarica [il programma di importazione](/docs/examples/statement-import.mts), [il modulo di lettura](/docs/examples/statement-file.mts) e un [CSV fittizio](/docs/examples/statement-example.csv) nella stessa cartella privata. Usa Node 22.24 o una versione con supporto integrato alla rimozione dei tipi TypeScript. Sostituisci prima l’identificativo dell’azienda. L’anteprima funziona senza chiave e senza rete.

```sh
export OF_COMPANY='cmp_REPLACE_ME'
export OF_MODE='test'
node --experimental-strip-types statement-import.mts preview main statement-example.csv
```

Il risultato atteso è di **tre movimenti, 74,00 € in entrata e 40,50 € in uscita**. Verifica azienda, modalità, codice del conto e impronta del file. I totali comprendono anche le eventuali righe già importate. Copia l’impronta `confirmation` in una variabile della shell chiamata `CONFIRMATION`. La conferma lega i byte del file e i movimenti letti alla destinazione scelta. Anche una variazione dei fine riga richiede una nuova verifica.

Per importare, imposta `OF_API_KEY` in modo riservato con una chiave aziendale che abbia i quattro permessi per l’importazione. Imposta `OF_ORIGIN` su `https://api.openfatture.com` oppure non definire la variabile. Un indirizzo HTTP locale su `127.0.0.1` è ammesso solo in test. Usa i dati di esempio solo in test.

```sh
node --experimental-strip-types statement-import.mts import main statement-example.csv "$CONFIRMATION"
```

Per ogni riga verificata il programma indica numero di riga, ID salvato e se la voce è nuova. Il riepilogo distingue le righe nuove, quelle già presenti e quelle con prova da un file precedente. Il programma si ferma in caso di conflitto o risposta non verificabile. Controlla quella riga e, risolta la discrepanza, ripeti lo stesso file. Se il file cambia serve una nuova anteprima. Le righe precedenti restano registrate.

### Prepara il tuo file

Usa un file riservato in UTF-8 con l’intestazione esatta `reference,date,direction,amount,currency`. Separa i campi con la virgola o usa sempre il punto e virgola. Nel secondo caso puoi usare la virgola decimale. Indica date ISO, `credit` o `debit`, importi positivi con due decimali ed `EUR`. Evita righe vuote, virgolette, separatori delle migliaia, totali, causali e colonne aggiuntive. Inserisci ciascun ID una sola volta, senza spazi, iniziando con una lettera o cifra. Sono ammessi fino a 96 caratteri tra lettere ASCII, cifre e `._:/-`. Il limite è di 500 movimenti e 512 KiB per file.

Se converti un estratto della banca, conserva entrambi i file in modo riservato. L’impronta identifica esattamente il CSV che hai verificato. La conversione non dimostra l’autenticità o completezza dell’estratto. Il modulo calcola l’impronta del riferimento in locale e invia solo codice del conto, data, verso, importo, valuta e impronte.

## Verifica un abbinamento nello spazio di lavoro

Da **Scadenziario → Movimenti bancari**, apri **Controlla abbinamenti** su una riga. **Cerca un pagamento** mostra le registrazioni dello stesso verso con importi disponibili. Un rimborso del fornitore può comparire tra le entrate. Filtra per mese del pagamento e tipo. Passa alla pagina seguente anche se i filtri lasciano vuota quella corrente.

Con **Verifica documento** confronta riferimento, controparte, numero, date e importo con la fonte. Inserisci un importo parziale o scegli il massimo disponibile su entrambi i lati. Controlla i due residui e conferma. Per esempio, se abbini 10 € di un’uscita di 40,50 € a una registrazione di 25 €, restano 30,50 € sul movimento e 15 € sul pagamento. Il dovuto in fattura resta invariato.

Lo **Storico abbinamenti** riporta ogni decisione e i riscontri. Per correggere un abbinamento annullalo per intero. Puoi escludere un movimento senza abbinamenti indicando il motivo e riaprirlo in seguito. Se manca la risposta o cambiano i dati, aggiorna e controlla lo storico prima di riprovare. Il commercialista può consultare lo storico senza modificarlo.

### Risali dal pagamento alla fonte

Nello storico dei pagamenti del documento apri **Abbinamenti bancari**. Controlla importi abbinati, residui, annullamenti e restituzioni. **Verifica movimento bancario** confronta la modifica sul pagamento con la stessa versione e impronta nello storico del movimento. Se richiesto continua con le pagine precedenti. Gli importi della fonte descrivono il movimento attuale. I valori di ciascuna decisione si riferiscono al momento del salvataggio.

Per correggere una registrazione errata annulla prima gli abbinamenti attivi. Se il denaro è effettivamente tornato indietro, indica il motivo di restituzione e abbina a parte la voce di verso opposto. Con i soli permessi sui pagamenti, chiedi il controllo a chi segue la riconciliazione.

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

### Cerca le registrazioni senza copiare un ID

[Elenca i residui](/docs/it/api/operations/list-payment-reconciliations/) con `GET /v1/payment_reconciliations?period=2026-12&direction=credit`. Usa i quattro permessi di lettura dei movimenti. Il filtro predefinito `state=available` include le registrazioni abbinabili con un residuo. Puoi scegliere anche `unmatched`, `partial`, `matched`, `cancelled` o `all`. Filtra per `side=receivable` o `side=payable` e, se serve, per `document=inv_…` o `document=pur_…`.

Il mese segue la **data dell’incasso o del pagamento**. La banca può contabilizzare in un altro mese. Un pagamento restituito da un fornitore è un’entrata sul lato acquisti. Le due registrazioni di una correzione contabile compaiono tra le voci `cancelled`. Ogni pagina esamina fino a dieci voci in ordine decrescente di ID. Segui `next_cursor` anche dopo le pagine vuote. Scelta la voce, verifica il documento con `GET /v1/open_items/{id}` e rileggi lo storico degli abbinamenti prima di confermare. L’elenco non abbina nulla in automatico.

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
