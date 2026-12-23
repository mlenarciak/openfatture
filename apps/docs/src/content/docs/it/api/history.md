---
title: Migra lo storico delle fatture
description: Importa vendite e acquisti fuori dal flusso di emissione, ripristina gli originali mancanti e verifica l’esportazione in autonomia.
sidebar:
  order: 4.5
---
Mantieni l’accesso al vecchio gestore fino alla verifica di un mese chiuso con il commercialista. Confronta registro, esportazione del gestore ed elenco indipendente delle ricevute. Includi ogni tentativo, nota di credito, scarto, allegato, busta firmata, notifica e file di metadati. Conserva gli originali separatamente.

**Fatture → Storico** mostra anche le revisioni precedenti. Con **Importa da Aruba** puoi acquisire un XML e, facoltativamente, una notifica o i metadati. Questa procedura semplificata può segnalare l’assenza del confronto con il registro o dei tentativi. Per i caricamenti massivi usa la procedura API completa.

Lo storico non crea fatture da inviare, numeri, debiti da pagare, esiti SdI verificati o disponibilità per note di credito. Le copie di lavoro durano fino a 90 giorni in prova e 400 in produzione dalla creazione del file. Un nuovo riferimento non prolunga la durata di una copia condivisa. I metadati restano dopo la scadenza dei file. Organizza a parte la conservazione a norma.

## Scegli i permessi

Titolari e amministratori possono importare. I commercialisti possono consultare i file ed esportare. Una [chiave operativa](/docs/it/api/keys/) aziendale richiede `exports:read` per leggere **vendite e acquisti** con i rispettivi file. Aggiungi `invoice_imports:write` per le importazioni. Limita la concessione di questi permessi. Sono escluse le chiavi di account, di gestione, per agenti e quelle precedenti senza ambiti espliciti.

## Prepara un gruppo di file per ogni voce del gestore

In prova usa dati fittizi e la partita IVA dell’attività di prova. Salva l’esempio come `prepare.mjs`, imposta `SAMPLE_VAT` sulla partita IVA del cedente e adatta i valori a un esempio verificato separatamente. L’impronta generata identifica i byte copiati. Confrontala con la fonte indipendente prima di importare.

```js
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const xml = await readFile('./sale.xml')
const sha256 = createHash('sha256').update(xml).digest('hex')
const notice = await readFile('./notice.xml')
const row = {
  source: 'aruba', reference: 'sale:1', direction: 'outbound',
  company_vat_number: process.env.SAMPLE_VAT, sdi_id: '18200',
  file_name: 'sale.xml', content_base64: xml.toString('base64'), sha256,
  attempts: [{
    reference: 'a1', sdi_id: '18200', file_sha256: sha256, status: 'delivered'
  }],
  evidence: [{
    kind: 'notice', attempt: 'a1', file_name: 'notice.xml',
    content_base64: notice.toString('base64')
  }],
  expected: [{
    body_index: 1, number: 'FV-12/2026', date: '2026-12-01',
    document_total: '1878.80', currency: 'EUR', document_type: 'TD01'
  }]
}
console.log(JSON.stringify(row))
```

- Usa un riferimento `reference` stabile per fonte e direzione. In `expected` mantieni il numero stampato, inclusi zeri e barre, per ogni corpo a partire da 1. Invia gli importi come stringhe decimali.
- Usa i byte esatti in base64 standard con padding su una riga. Il limite complessivo è 4 MiB dopo la decodifica e 5,5 MiB per il JSON. Sono ammessi 16 tentativi e 15 file aggiuntivi. Tieni i gruppi più grandi nell’archivio separato per la verifica manuale.
- Usa `inbound` per gli acquisti, la partita IVA del cliente corrispondente all’attività e i file `metadata`. Per le vendite elenca i tentativi dal più vecchio e collega ogni notifica al relativo riferimento. Includi gli originali precedenti come `attempt_original` con la rispettiva impronta. Le dichiarazioni del gestore restano da verificare anche in assenza di segnalazioni.
- P7M e ZIP rimangono integri. Controlla l’appartenenza prima di impostare `allow_unreadable: true`. Puoi aggiungere un solo `extracted_xml` per esaminare una busta. Il legame con l’originale resta da verificare. Una partita IVA leggibile e diversa viene rifiutata. I controlli XML usano il validatore attuale e non attestano l’accettazione storica.
- Esamina `findings` e `issue_codes`. Verifica a parte numeri ripetuti dello stesso fornitore, totali da chiarire, tentativi scartati e note di credito. Tieni separate le note. Non dedurre il credito residuo dalla sola importazione.

## Carica un lotto e verifica l’archivio

Scarica il [client autonomo per Node.js](/docs/examples/history.mjs). Usa Node.js 22 o successivo e una cartella privata. Imposta `OF_API_KEY` tramite un gestore di segreti, `OF_COMPANY` con l’ID attività, `OF_MODE=test` e `OF_ORIGIN` con l’origine locale di prova, per esempio `http://127.0.0.1:3001`. L’origine del servizio è `https://api.openfatture.com`. Il client verifica attività e ambiente della chiave prima di trasferire i documenti.

Esegui i primi tre comandi. Salva `pinned_root` in un luogo affidabile separato. Imposta `PINNED_ROOT` da quel valore indipendente ed esegui il quarto comando su una copia ripristinata, offline senza credenziali.

```sh
umask 077
node prepare.mjs > sales.ndjson
node history.mjs import sales.ndjson
node history.mjs export ./handover-01
node history.mjs verify ./handover-01 "$PINNED_ROOT"
```

`import` legge un oggetto JSON completo per riga. [POST /v1/invoice_imports](/docs/it/api/operations/create-invoice-import/) restituisce 201 per una nuova voce immutabile e 200 per una ripetizione identica. Puoi ripetere il file dopo un’interruzione. Verifica eventuali conflitti 409 prima di proseguire. Per aggiungere prove usa `revises` con l’ultimo ID di importazione, la stessa fonte, riferimento, direzione e originale. Mantieni i file e i riferimenti dei tentativi precedenti nello stesso ordine. Il rapporto conteggia solo l’ultima revisione.

[POST /v1/exports](/docs/it/api/operations/create-history-export/) con `{"kind":"invoice_imports"}` fissa l’ultima sequenza e l’impronta finale. [Leggi le pagine](/docs/it/api/operations/retrieve-history-export/) passando `next_after` come `after`. `unavailable` indica le copie attualmente mancanti. Il [file di indice 0](/docs/it/api/operations/retrieve-invoice-import-file/) è l’originale. Dal sito scarichi il riepilogo dell’esportazione e le pagine del manifesto. Il client salva anche il giornale e i byte esatti in una nuova cartella, usa le impronte come nomi e segnala i file mancanti o danneggiati.

Verifica la catena partendo da 64 zeri tramite `previous_sha256`. Per ogni voce ometti `record_sha256` e calcola SHA-256 del JSON compatto UTF-8 con chiavi ordinate ricorsivamente e array nell’ordine originale. Confronta l’ultima impronta con quella indipendente. Il rapporto somma gli importi originali senza compensazioni, in centesimi per gli euro, per direzione, mese, tipo di documento e valuta. Controlla campi mancanti, eccezioni, duplicati e lacune con i dati esterni. La verifica riguarda solo i dati importati. Se una copia di lavoro è scaduta, ripeti il caricamento identico e poi l’esportazione in una nuova cartella.
