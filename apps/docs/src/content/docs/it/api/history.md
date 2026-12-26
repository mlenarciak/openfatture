---
title: Migra lo storico delle fatture
description: Importa vendite e acquisti fuori dal flusso di emissione, ripristina gli originali mancanti e verifica l’esportazione in autonomia.
sidebar:
  order: 4.5
---
Mantieni l’accesso al vecchio gestore fino alla verifica di un mese chiuso con il commercialista. Confronta registro, esportazione del gestore ed elenco indipendente delle ricevute. Includi ogni tentativo, nota di credito, scarto, allegato, busta firmata, notifica e file di metadati. Conserva gli originali separatamente.

**Fatture → Storico** mostra anche le revisioni precedenti. Con **Importa da Aruba** puoi acquisire un XML e, facoltativamente, una notifica o i metadati. Per una singola vendita conclusa scegli l’esito RC o MC in **Confronto con il registro**. Riporta numero, data, totale e identificativo SdI dalle tue registrazioni e carica entrambi i file con i nomi originali. Se carichi solo i file può mancare il confronto con il registro o il tentativo. Per lotti, più tentativi e revisioni usa la procedura API completa.

La sola importazione non crea fatture da inviare, numeri, debiti da pagare, esiti SdI verificati o disponibilità per note di credito. Le copie di lavoro durano fino a 90 giorni in prova e 400 in produzione dalla creazione del file. Un nuovo riferimento non prolunga la durata di una copia condivisa. I metadati restano dopo la scadenza dei file. Organizza a parte la conservazione a norma.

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

## Riconciliare un mese chiuso senza connessione

Usa lo stesso client su una copia ripristinata dell’archivio, senza credenziali. Prepara i due file di controllo da fonti indipendenti. Se li ricavi dal giornale scaricato, rischi di nascondere eventuali omissioni.

1. Prepara `provider.ndjson` con gli originali, le notifiche e il registro degli invii del gestore precedente. Usa il formato di importazione sopra descritto, compresa l’impronta SHA-256 dell’originale. Inserisci una sola volta **l’ultima versione completa** per fonte, direzione e riferimento. Conserva l’ordine dei tentativi e dei file, inclusi gli scarti. Riporta le righe `expected` e l’eventuale puntatore `revises` dal registro dell’importazione. Elimina le ripetizioni identiche del caricamento.
2. Ricava `register.ndjson` dai registri verificati con il commercialista. Inizia con un’intestazione per una sola attività, modalità, fonte e un periodo non vuoto dello stesso anno solare. Gli estremi del periodo fanno riferimento alla data del documento e sono inclusi. Conta i file prima di eliminare i duplicati, inclusi gli originali e i riferimenti ripetuti. Usa conteggi indipendenti per voci, file, tentativi e corpi.
3. Aggiungi una riga per ciascun corpo del periodo. Conserva la posizione originale a partire da 1 anche se un altro corpo cade fuori dal periodo. Includi una sola volta il gruppo completo di file se almeno un corpo rientra nel periodo. Per `supplier_id` e `buyer_id` usa il formato `VAT:IT:01234567897` con paese e partita IVA effettivi. In assenza di partita IVA usa `CF:` seguito dal codice fiscale. Indica gli importi in valuta del documento come stringhe con due decimali. Adatta questi dati di esempio ai tuoi controlli.

```text
{"object":"history_register.v1","company":"cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB","livemode":false,"company_vat_number":"01234567897","source":"aruba","from_month":"2026-12","through_month":"2026-12","records":1,"bodies":1,"attempts":1,"files":2}
{"direction":"outbound","reference":"sale:1","body_index":1,"date":"2026-12-01","number":"FV-12/2026","supplier_id":"VAT:IT:01234567897","buyer_id":"VAT:IT:73635221994","document_type":"TD01","currency":"EUR","document_total":"1878.80","taxable":"1540.00","tax":"338.80"}
```

```sh
node history.mjs reconcile ./handover-01 "$PINNED_ROOT" provider.ndjson register.ndjson
```

Il comando verifica prima **l’intera catena** e tutti i file salvati. Confronta poi le prove correnti e le registrazioni una per una. I totali sono espressi in unità minime per direzione, mese, tipo e valuta. Le note di credito restano separate dalle vendite. `matched` conta le voci, i file, i tentativi e i corpi che coincidono. Controlla `status` anche se tutti i conteggi tornano.

| Codice di uscita | Come procedere |
| --- | --- |
| `0` | `matched` senza rilievi. Conserva il rapporto, le fonti originali e l’impronta indipendente per il commercialista. |
| `2` | `needs_review`. Controlla la riga indicata o il numero di sequenza nel giornale. Il rapporto mostra i primi 50 rilievi e indica in `omitted` quanti ne restano. Date mancanti, scarti precedenti, più corpi e note di credito possono richiedere un controllo anche a parità di file. |
| `1` | Dati non validi, archivio danneggiato, impronta errata o errore di lettura. Ripristina la fonte o correggila e ripeti il controllo. |

Proteggi il rapporto come dato contabile. `provider_sha256` e `register_sha256` coprono le rispettive righe UTF-8 con un carattere LF dopo ogni riga. Conserva i file originali separatamente per riprodurre le impronte. Il confronto non certifica l’esito dello SdI né la conservazione a norma e non autorizza invii o storni. Mantieni l’accesso al vecchio gestore fino alla risoluzione delle anomalie con il commercialista.

## Verificare uno storno su una vendita precedente

Conserva in privato il registro completo, gli originali, le ricevute e il riscontro indipendente. Verifica con il commercialista il presupposto e i termini della rettifica. Per gli estremi del documento collegato consulta la [guida dell’Agenzia sul TD04](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf#page=8).

1. Importa una fattura nazionale TD01 singola, FPR12 in euro, senza firma, per un’impresa italiana. Servono lo stesso cedente RF01, la registrazione corrispondente e un solo tentativo concluso. Per ogni file indica nome originale, SHA-256, identificativo SdI e ricevuta originale RC o MC collegata tramite `attempt`. Confronta la ricevuta con il gestore o il portale e accertane l’autenticità separatamente. OpenFatture controlla schema, tipo, nome, identificativo e impronta. Un file caricato può essere contraffatto. `external_evidence_verified` resta sempre falso.
2. Importa tutti i TD04 precedenti, ciascuno con un unico riferimento al numero e alla data della fattura e lo stesso cliente. Il [riepilogo](/docs/it/api/operations/retrieve-historical-credit-basis/) richiede sia `exports:read` sia `invoices:read`. Controlla tutte le importazioni correnti, i numeri già assegnati e fino a otto note collegate. Imponibile e IVA sono limitati separatamente per il 4%, 5%, 10% e 22%, con esigibilità immediata. Trattamenti speciali, arrotondamenti, ritenute, collegamenti ambigui, duplicati o prove incomplete richiedono un esame a parte. Ogni lettura del registro si ferma a 15.000 voci o 32 MiB. Se una copia di lavoro manca, ricevi 410. Reimporta lo stesso pacchetto per ripristinarla.
3. Ferma l’emissione sul vecchio sistema. Confronta l’intero registro delle note con `prior_credits` in ordine di registrazione, anche se vuoto. Una nota da 122 € al 22% riduce l’imponibile di 100 € e l’IVA di 22 €. Trovi il residuo dopo le importazioni in `available_after_imports`. In caso di blocco controlla `blocked_by` e, se presente, `related_import`. Risolvi la causa prima di procedere.
4. Con la sessione del titolare diretto e le intestazioni esplicite `OpenFatture-Company` e `OpenFatture-Mode`, [registra la verifica](/docs/it/api/operations/record-historical-credit-review/). Invia `review_token` e `original_sha256` correnti, l’impronta `evidence_sha256` del riscontro indipendente, gli ID delle importazioni in ordine in `expected_prior_credits`, `action: "approve"` e le tre conferme. Una nuova importazione o una modifica del profilo richiede una nuova verifica. In caso di 409 ricontrolla i dati. Una ripetizione identica restituisce la voce precedente anche dopo il ritiro. Rileggi sempre il riepilogo aggiornato.

Per ritirare la verifica invia `action: "withdraw"` e `record_sha256` dell’ultima approvazione allo stesso indirizzo con l’ID dell’importazione approvata. [Tutte le verifiche](/docs/it/api/operations/list-historical-credit-reviews/) seguono gli stessi byte anche dopo una revisione. L’approvazione da sola non assegna numeri, non crea bozze e non invia file. L’importazione mantiene `credit_allowed: false`.

### Verifica nell’area di lavoro

In un’attività di prova S.r.l. importa la vendita e le note di credito precedenti. Apri **Verifica per nota di credito** sulla vendita. Espandi ogni documento e confronta le impronte SHA-256 dell’originale e della ricevuta con quelle dei tuoi file. Il titolare seleziona un riscontro distinto del controllo completo del registro. Il browser invia solo l’impronta. Conferma ogni dichiarazione dopo aver verificato anche che il sistema precedente abbia smesso di emettere per quel registro.

Il titolare o un amministratore può scegliere **Prepara nota di credito**. Verifica il cliente, inserisci l’indirizzo e il recapito aggiornati, poi indica il motivo, la data e un imponibile positivo per ciascuna aliquota interessata. Controlla il totale con IVA. L’importo resta disponibile fino alla numerazione della nota. Puoi passare dall’originale alla nota e viceversa. Se perdi la risposta, controlla **Note collegate in OpenFatture** prima di riprovare. Il titolare può ritirare la verifica anche dopo la scadenza dei file. Il ritiro non annulla un’esportazione o un invio già avviato.

## Preparare la nota

Rileggi il riepilogo. Procedi solo con `status: "approved"`. Controlla `available_for_new_notes` e le note già presenti in `notes`. La [richiesta della nota su una vendita importata](/docs/it/api/operations/create-historical-credit-note/) usa `POST /v1/invoice_imports/{id}/credit_note`. Usa la sessione del titolare o dell’amministratore, oppure una chiave operativa aziendale con `exports:read`, `invoices:write` e `invoices:send`. La scrittura delle fatture include la lettura. Per ripetere la stessa richiesta riusa la stessa `Idempotency-Key`.

Per una vendita di **prova** corrispondente sostituisci `REVIEW_DIGEST` con `latest.record_sha256`. Inserisci il cliente dell’originale, incluso il codice fiscale se presente. Conferma separatamente indirizzo attuale, recapito, motivo, data e importi. Usa righe positive con aliquote esplicite. Sono esclusi sconti, ritenute, trattamenti IVA speciali e scadenze di pagamento.

```json
{
  "review_sha256": "REVIEW_DIGEST",
  "date": "2026-12-07",
  "customer": {
    "type": "it_business",
    "vat_number": "73635221994",
    "name": "Cliente Sandbox SRL",
    "address": {
      "street": "Via di Prova", "street_number": "7",
      "city": "Milano", "postal_code": "20121", "province": "MI"
    },
    "delivery": { "recipient_code": "SBX0000" }
  },
  "lines": [
    { "description": "Storno parziale", "unit_price": "100.00", "vat": { "rate": "22.00" } }
  ],
  "expected_total": "122.00",
  "buyer_and_reason_checked": true
}
```

La bozza riporta `origin_import` e `related_document`. XML originale, ricevuta e importazione restano invariati. Solo la [finalizzazione](/docs/it/api/invoices/) riserva gli importi insieme al numero. Due note su sezionali diversi utilizzano lo stesso residuo. Si possono collegare fino a 64 note per originale, incluse bozze e note annullate. Puoi eliminare una bozza senza numero. Lo scarto mantiene la riserva fino alla riapertura consentita. Ricontrolla il residuo dopo una riapertura, un annullamento, un’importazione o una rettifica.

Se il titolare ritira la verifica o cambia lo storico, si bloccano la numerazione, la messa in coda e la prima esportazione manuale del file in produzione prima dell’invio. Ripeti prima la riconciliazione. Un invio già in coda o un download eseguito non si possono richiamare da qui. L’impronta dell’approvazione iniziale rimane sulla bozza anche dopo il rinnovo sugli stessi byte. I controlli successivi usano sempre la decisione corrente. Il riepilogo del periodo conserva il collegamento `origin_import` e segnala lo storno in `unallocated_credit` per la riconciliazione con il credito esterno. Non registra movimenti di denaro.
