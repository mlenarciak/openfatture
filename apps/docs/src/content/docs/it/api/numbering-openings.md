---
title: Trasferire un sezionale annuale
description: Riconcilia il registro precedente, sospendi un sezionale inutilizzato, approva il primo numero e recupera una risposta persa.
sidebar:
  order: 4.4
---
Usa questa procedura per trasferire a OpenFatture un registro vendite **annuale** già usato con Aruba. Per un sezionale nuovo senza numeri assegnati altrove puoi usare la [creazione ordinaria](/docs/it/api/invoices/). Distingui sempre emittente, attività, modalità, sezionale e anno. Verifica registro e data di passaggio con chi tiene la contabilità.

:::caution[Un solo sistema di emissione]
Ferma tutti i percorsi che assegnano numeri o inviano documenti per il sezionale, compresi pulsanti manuali, attività pianificate e tentativi automatici. Riconcilia gli invii in attesa di ricevuta. Lascia disponibili i canali precedenti per ricezione ed esiti. OpenFatture non può arrestare un sistema esterno né accertare la completezza degli elenchi iniziali.
:::

## Prepara le prove in locale

Servono il progetto OpenFatture con le dipendenze Node.js 22, il file descritto in `docs/srl-migration.md` e gli XML originali invariati con l’impronta SHA-256 come nome. Inizia con dati fittizi in un’attività di test. Scegli un file **nuovo** in una cartella privata fuori dal progetto e limita gli accessi.

```bash
umask 077
set -o noclobber
node --import tsx scripts/migration/prepare-openings.ts \
  /private/handover/manifest.json /private/handover/xml \
  cmp_REPLACE_ME test > /private/handover/openings-test.json
```

Usa il risultato solo se il comando termina con successo. Lo strumento controlla i due inventari completi, identità dei documenti, conteggi, originali XML, esiti definitivi del gestore, numeri univoci, ordine cronologico e progressivi senza salti a partire da 1. Riconcilia separatamente gli importi. Sono previsti fino a 100 sezionali annuali per l’anno in corso a Roma. Numerazioni continue, progressivi con zeri iniziali, suffissi simili a un anno e prove ambigue o non supportate bloccano la procedura.

Per `1/01` il codice è la stringa `01`. Per includere numeri semplici come `1` nel sezionale predefinito `FV` aggiungi esplicitamente `--plain-fv`. Il numero letterale `1/FV` resta escluso. Non cambiare i numeri originali per superare la verifica.

Il file contiene ID attività, modalità, impronta dell’emittente, conteggi, sezionali e impronte del registro normalizzato e dei dati del rapporto. Conservalo in modo riservato insieme alle prove. L’impronta rileva modifiche accidentali. L’approvazione del titolare registra una decisione autenticata nell’applicazione. Nessuna delle due equivale a firma digitale indipendente o conservazione a norma.

## Controlla il passaggio dal profilo

Dal profilo fiscale apri **Passaggio di un sezionale da Aruba**. Controlla azienda, partita IVA e modalità. Seleziona il JSON privato del controllo locale (fino a 64 KiB). Il browser verifica il riepilogo sul dispositivo. Solo il comando di sospensione invia il rapporto. Scegli il sezionale, confronta l’ultima data e il primo numero e imposta la prima data consentita. Se è disponibile un altro titolare, puoi richiedere un’approvazione indipendente. Il vincolo resta anche se sostituisci la proposta.

Dopo il blocco, il titolare che approva seleziona di nuovo il rapporto, verifica le impronte dell’inventario e della proposta e scrive il numero completo, per esempio `213/01`. Conferma la riconciliazione, l’arresto del sistema precedente e l’assegnazione esclusiva dei numeri da parte di OpenFatture. Una decisione di prova riguarda solo i dati di prova. Consulta lo storico e scarica il JSON della decisione separatamente dai file originali. Se perdi la risposta, ricarica le decisioni. Se hai scelto il file sbagliato, rimuovi la selezione locale. Per correggere una proposta in attesa, sostituiscila esplicitamente mantenendo il blocco.

## Sospendi un sezionale

Le quattro operazioni richiedono la sessione di un titolare o amministratore diretto dell’attività e le intestazioni esplicite `OpenFatture-Company` e `OpenFatture-Mode`. Solo il titolare approva. Non affidare la sessione dell’utente a un’integrazione. Una chiave API non può decidere il passaggio.

1. [Proponi l’apertura](/docs/it/api/operations/propose-numbering-opening/) con il file completo in `report`, il codice `code`, la prima data ammessa `not_before` e `separate_reviewer`. La data deve essere nello stesso anno, uguale o successiva all’ultima data assegnata. Scegli `true` se approverà un titolare diverso dal proponente, per esempio quando prepara un amministratore e approva il titolare.
2. Attendi `201`, `status: pending`, `next_number` e `review_sha256`. Salva l’ID. Ripetendo gli stessi dati ottieni `200` e la decisione corrente. Un nuovo sezionale nasce sospeso. Un progressivo esistente deve essere inutilizzato e non può arretrare. Durante la sospensione `GET /v1/numbering_series` restituisce il prossimo numero nullo. Finalizzazione e invio di una bozza rispondono con `409 numbering_review_pending`.
3. [Elenca le proposte](/docs/it/api/operations/list-numbering-openings/) e [rileggi la decisione](/docs/it/api/operations/retrieve-numbering-opening/). Confronta attività, modalità, date, numero con suffisso, progressivo precedente, versione del profilo, impronta dello storico, requisiti di approvazione e impronte dei file. Il tempo trascorso non sblocca il sezionale.

## Conferma il primo numero

Dopo la verifica indipendente [approva come titolare](/docs/it/api/operations/approve-numbering-opening/). Invia `review_sha256` e `expected_next_number` esatti, imposta `register_reconciled` e `previous_writer_stopped` a `true` e indica `openfatture` come `exclusive_writer`. L’approvazione è definitiva per anno e sezionale. Non attiva l’attività, non numera documenti e non invia fatture.

- Se perdi la risposta, rileggi lo stesso ID. L’identica approvazione dello stesso titolare restituisce la decisione già presa, anche dopo altre numerazioni.
- Su `409 numbering_opening_conflict` controlla modifiche al profilo, proposta precedente, progressivo e storico. Una nuova proposta può indicare in `supersedes` l’ID in attesa. Il sezionale resta sospeso. Un secondo revisore richiesto non si può eliminare con una sostituzione. Un progressivo usato o approvato non si sostituisce.
- Su `409 numbering_history_conflict` riconcilia gli originali e il sistema precedente. La verifica legge fino a 15.000 voci storiche o 32 MiB, blocca gli emittenti illeggibili e controlla numeri e date del sezionale scelto. L’identità di una fattura emessa presente nello storico viene verificata anche alla numerazione e alla messa in coda. Un’importazione non richiama un invio già accodato.
- Verifica l’ora in Europe/Rome. Non puoi approvare una proposta di un anno già concluso. I sezionali annuali ripartono autonomamente da 1 l’anno successivo. La sospensione riguarda solo l’anno scelto. Controlla separatamente il nuovo anno e gli altri sistemi che possono emettere prima di utilizzarlo.

Per il primo invio autorizzato confronta `expected_number`, `expected_date`, `expected_total` e l’hash di revisione. Segui le [regole per i tentativi e le ricevute](/docs/it/api/invoices/). Verifica a parte la raccolta degli esiti, la conservazione e l’esportazione dello storico.
