---
title: Riconciliare il mese con la banca
description: Affianca al prospetto mensile un file separato con abbinamenti, differenze tra mesi e movimenti ancora da verificare.
sidebar:
  order: 4.93
---

Il [prospetto mensile](/docs/it/api/period-exports/) registra crediti verso clienti e debiti verso fornitori. Il file di riconciliazione indica quali incassi e pagamenti hai abbinato ai [movimenti importati](/docs/it/api/statements/). Puoi condividere il prospetto mensile senza divulgare i movimenti bancari.

**Verifica la completezza con gli estratti conto originali.** OpenFatture vede solo i movimenti importati. Un residuo pari a zero può dipendere da un file mancante. Per ogni conto confronta intervallo, numero di righe e importi con la fonte. Annota eventuali conti esclusi, pagamenti in contanti e differenze. `bank_coverage_verified` resta sempre `false`.

## Controlla in OpenFatture

In **Scadenziario → Prospetti mensili** apri il prospetto dell’impresa, dell’ambiente e del mese corretti. In **Riconciliazione bancaria** scegli una versione salvata o conferma la creazione di un nuovo riepilogo. La sezione è riservata a titolari, amministratori e commercialisti con i permessi di lettura richiesti. Aprire il solo prospetto mensile non crea né carica la riconciliazione.

Confronta le colonne delle entrate e delle uscite separatamente. Apri le voci residue o escluse per vedere date, alias dei conti e identificativi dei pagamenti e dei movimenti. Esclusioni e annullamenti non aumentano il residuo. Verifica gli estratti conto originali per tutti i conti e tutti i giorni. Scarica entrambi i file JSON e conserva separatamente le impronte verificate. Se cambiano gli abbinamenti puoi ottenere una nuova versione per lo stesso prospetto mensile.

## Collega i due file

1. Salva il prospetto mensile con `id`, `sha256` e ultimo giorno incluso (`through`). Mantieni la stessa azienda e modalità. Servono insieme `exports:read`, `statements:read`, `collections:read`, `invoices:read` e `received_invoices:read` per tutte e tre le operazioni. Il commercialista può preparare i file anche senza permessi per registrare o abbinare pagamenti.
2. Invia ID e impronta esatti a `POST /v1/statement_exports`. Sostituisci i dati fittizi dell’esempio con i tuoi.
3. Salva il riepilogo ricevuto e scarica `GET /v1/statement_exports/{id}`. Controlla che `period_export` e `period_sha256` coincidano con il prospetto mensile. Verifica ogni `report` con la rispettiva impronta di fiducia usando JSON UTF-8 senza spazi e con chiavi ordinate ricorsivamente. Custodisci entrambi i file in modo sicuro e conserva a parte le due impronte.
4. Confronta le versioni con `GET /v1/statement_exports?period_export=pex_…`. Segui `next_cursor` anche dopo una pagina vuota. L’ordine è per ID decrescente. Controlla `created` e le modifiche effettive prima di scegliere una versione.

```json
{
  "period_export": "pex_01JF9B6Z3V8Q4W2N7R5T0YXKCB",
  "period_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

La prima risposta è `201`. A parità di contenuto ottieni `200` con l’ID esistente. Nuovi abbinamenti e correzioni possono produrre un file diverso per lo stesso prospetto. I file precedenti restano invariati e i registri restano aperti.

## Spiega una differenza

Un’uscita di dicembre di 40,50 € abbinata per 10 € a un pagamento di dicembre e per 30,50 € a uno di gennaio ha residuo zero. A dicembre trovi 10 € in `debit.within_month` e 30,50 € in `debit.other_payments`. A gennaio trovi quei 30,50 € in `debit.other_movements`. Considera ogni lato in base alla sua data.

- `credit` indica le entrate e `debit` le uscite. Un rimborso del fornitore è un’entrata. Per ogni verso, `movements` usa le date bancarie e `payments` le date dei pagamenti. I totali mensili vanno dal primo giorno fino a `through` nel fuso di Roma.
- Su entrambi i lati `amount = matched + remaining + set_aside`. Il residuo include abbinamenti parziali e voci senza abbinamenti. `set_aside` include movimenti esclusi ed entrambe le registrazioni di una rettifica per errore. Una restituzione effettiva è una registrazione di verso opposto e conserva i collegamenti originali.
- `within_month + other_payments` dà l’abbinato sui movimenti. `within_month + other_movements` dà l’abbinato sui pagamenti. Gli abbinamenti annullati valgono zero. `previous_movement_remaining` e `previous_payment_remaining` indicano i residui delle righe precedenti al mese, come risultano al momento della riconciliazione.
- Il file include le righe fino a `through` e quelle successive collegate da abbinamenti, annullamenti o storni, anche indiretti. `later_movements` e `later_payments` contano le righe successive che servono per ricostruire gli storici. Restano fuori quelle successive prive di collegamenti.
- Ogni decisione riporta versioni, autore e impronte. L’abbinamento e il suo annullamento fanno avanzare entrambi gli storici. Controlla entrambe le versioni prima di leggere i residui attuali.

## Verifica i due file senza rete

Scarica [statement-close.mjs](/docs/examples/statement-close.mjs), [statement-close.mts](/docs/examples/statement-close.mts) e [period-close.mjs](/docs/examples/period-close.mjs) in una cartella privata. Mantieni entrambi i file statement-close con le due estensioni diverse. Usa Node.js 22.24 o successivo. Non servono pacchetti, connessione o chiavi API.

Salva le due risposte complete in `monthly.json` e `statement.json`. Imposta `MONTHLY_SHA256` e `STATEMENT_SHA256` con le due impronte conservate a parte alla preparazione. Esegui il comando nella cartella.

```sh
node --experimental-strip-types statement-close.mjs monthly.json "$MONTHLY_SHA256" statement.json "$STATEMENT_SHA256"
```

Lo script controlla i calcoli mensili, il collegamento tra i file, i saldi storici e la presenza di ogni abbinamento e annullamento in entrambi gli storici. Stampa totali aggregati senza riferimenti a clienti o pagamenti. Il codice di uscita `0` conferma questi controlli. Il codice `1` indica che la verifica è fallita e `2` segnala argomenti incompleti o non validi. In caso di errore recupera una copia di fiducia. Ricalcolando l’impronta da un file dubbio perderesti il confronto indipendente.

## Recupera un’esportazione interrotta

Se cambiano i pagamenti con data entro `through` o l’impronta mensile è diversa, ricevi `409 period_changed`. L’API rifiuta anche un registro che cambia tra due letture coerenti. Verifica il file originale, aggiorna i dati e prepara un nuovo prospetto se sono cambiati i pagamenti. Gli altri importi mensili restano quelli del prospetto selezionato.

Ogni lettura può comprendere fino a 15.000 registrazioni e 32 MiB, inclusi indici e movimenti successivi. Il report canonico può raggiungere 3 MiB. `422 period_too_large` interrompe l’esportazione senza troncarla. Anche riducendo il periodo si può superare il limite sulle fonti. Le copie di lavoro scadono dopo 90 giorni in test e 400 in produzione. Una copia assente o danneggiata restituisce `410`. Ripetendo l’operazione puoi ripristinare i file se le stesse fonti sono ancora disponibili. Conserva gli originali e i prospetti.
