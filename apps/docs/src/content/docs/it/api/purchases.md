---
title: Controlla le fatture ricevute
description: Simula una consegna e registra un acquisto dopo il controllo, conservando l’originale e la cronologia delle decisioni.
sidebar:
  order: 4.7
---
Un file ricevuto (`rin_…`) può contenere più fatture. Controlla ciascun corpo separatamente. L’approvazione registra un solo acquisto interno (`pur_…`) per quel corpo. Anche se escludi il documento, la consegna dello SdI resta invariata. Nessuna decisione movimenta denaro o invia scritture al gestionale.

## Prova una fattura da 122 €

In modalità test scegli un’impresa con partita IVA. Apri le fatture ricevute e scegli **Prova una fattura di esempio**. Il documento usa la partita IVA del profilo di test e recapiti fittizi. Verifica originale e metadati, sospendi il controllo per chiedere chiarimenti, riaprilo e conferma l’importo. Anche il commercialista e chi ha accesso in lettura possono consultare le decisioni.

Per le API usa una chiave aziendale di test con `received_invoices:read` e `received_invoices:review`. Tienila sul server in `OF_TEST_KEY`. Questo esempio per Node.js 22 approva **solo** il documento generato in un nuovo ambiente di test. Alla seconda esecuzione trova lo stesso file e si ferma al controllo di idoneità.

```js
const key = process.env.OF_TEST_KEY
if (!key?.startsWith('of_test_')) throw Error('OF_TEST_KEY')
async function api(path, body) {
  const response = await fetch('https://api.openfatture.com/v1/' + path, {
    method: body ? 'POST' : 'GET', redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + key, 'OpenFatture-Mode': 'test',
      'OpenFatture-Version': '2026-12-01',
      ...(body && { 'Content-Type': 'application/json' })
    },
    body: JSON.stringify(body)
  })
  if (!response.ok) throw Error(String(response.status))
  return response.json()
}
const file = await api('test_helpers/received_invoices', {
  sdi_id: '18200', file_name: 'example.xml', sample: 'domestic'
})
const path = 'received_invoices/' + file.id
const review = await api(path)
const [body] = review.documents
if (review.livemode !== false || review.source !== 'simulation' ||
    review.sha256 !== file.sha256 || review.documents.length !== 1 ||
    !body.eligible || body.payable !== '122.00') throw Error('Check document')
const decision = await api(path + '/reviews', {
  action: 'approve', body_index: 1, sha256: review.sha256,
  version: body.version, expected_amount: '122.00'
})
console.log(decision.purchase, decision.sdi_changed)
```

Nel [simulatore](/docs/it/api/operations/simulate-received-invoice/) usa un nuovo `sdi_id` per ogni file. Per inviare dati sintetici fino a 4 MiB sostituisci `sample` con `content_base64`. Imposta `metadata` su `generate`, `missing` o `wrong_hash`. Ripetendo una consegna identica ottieni 200 con lo stesso file. Cambiare le prove di una consegna esistente genera un conflitto. L’elenco è in `GET /v1/test_helpers/received_invoices`. Entrambe le operazioni di prova restituiscono 404 in produzione.

## Trova e classifica un acquisto nell’app

1. In **Fatture ricevute** scegli **Cerca acquisti**. Inserisci il nome o la partita IVA del fornitore oppure il numero completo del documento. In **Date, documenti e origine** puoi indicare un intervallo di date del documento, estremi inclusi, cercare file senza riferimento ai metadati o inserire il numero SdI, l’ID del file, l’ID dell’acquisto o l’impronta SHA-256.
2. Prosegui anche se una pagina è vuota. I conteggi riguardano la singola pagina prima dei filtri sui documenti. Se mancano dati, togli i filtri sul documento o scegli di analizzare fino a due originali precedenti per pagina.
3. Scegli **Controlla il file**, esamina i documenti e verifica l’importo del corpo interessato. Dopo l’approvazione apri **Categoria di spesa**. Chi ha il permesso di controllo può assegnare la categoria, correggerla specificando il motivo o riaprire il controllo se manca un documento. Chi ha accesso in lettura può consultare la cronologia.
4. Se un collega ha salvato una modifica, consulta la cronologia prima di riprovare. Riaprire il controllo della categoria lascia invariati l’approvazione e l’eventuale debito. Per un pagamento contestato imposta una sospensione separata.

Per vedere la decisione originale dopo una correzione, apri il [prospetto mensile](/docs/it/api/period-exports/) già salvato ed espandi l’elenco dei documenti.

## Cerca tra le fatture ricevute

Usa la [ricerca](/docs/it/api/operations/search-purchase-inbox/) con `received_invoices:read`. La richiesta POST tiene i filtri su fornitori e fatture fuori dagli URL. L’operazione è in sola lettura. Prosegui l’esempio di prova.

```js
const criteria = { supplier: 'Fornitore', from: '2026-12-01',
  through: '2026-12-31', state: 'approved' }
const seen = new Set()
let cursor
let gaps = 0
do {
  const page = await api('purchase_inbox/search?limit=12' +
    (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), criteria)
  if (page.livemode !== false || page.has_more !== !!page.next_cursor)
    throw Error('Check scope or pagination')
  gaps += page.page.incomplete_files
  for (const file of page.data) for (const row of file.documents) {
    console.log(file.received_invoice, row.body_index, row.purchase)
  }
  cursor = page.next_cursor
  if (cursor && seen.has(cursor)) throw Error('Repeated cursor')
  if (cursor) seen.add(cursor)
} while (cursor)
if (gaps) console.warn('Check incomplete files', gaps)
```

Con `{}` consulti tutti i file. Usa lo stesso corpo della richiesta a ogni pagina. L’ordine è per ID del file ricevuto, poi per indice del corpo XML. Cerca il fornitore con una parte del nome o la partita IVA esatta, con o senza prefisso del paese. `number` comprende il suffisso completo. Le date del documento sono incluse agli estremi. Per risalire all’origine usa `sdi_id`, `received_invoice`, `sha256` o `purchase`. Puoi combinare i filtri. Usa `category: "unclassified"` per le spese da classificare e `category: "reopened"` per le questioni aperte sugli acquisti approvati.

Una pagina esamina fino a 20 file, di norma 12. I corpi di un file restano insieme. I conteggi riguardano i file esaminati prima dei filtri per fornitore, documento e decisione. Controlla `incomplete_files` anche se la pagina è vuota. Possono mancare campi ricercabili o esserci più dei primi 50 corpi. Togli i filtri sul documento per trovare questi file. L’indice zero indica un controllo sull’intero file. `missing_metadata` riguarda solo il riferimento. Verifica gli originali prima di approvare.

La ricerca ordinaria usa i dati salvati del fornitore e dei corpi, le decisioni correnti e gli acquisti approvati. Per leggere un vecchio file senza campi salvati, ripeti la ricerca dalla prima pagina con `inspect_unindexed: true`. Il servizio di analisi isolato può leggere fino a due di questi originali per richiesta. Non salva documenti, indici o decisioni. Un file può rimanere incompleto. Nuovi arrivi e decisioni possono cambiare i risultati durante la consultazione. Aggiorna la ricerca prima di chiudere il mese.

## Controlla i documenti

1. In produzione parti dai [file recapitati](/docs/it/api/sdicoop/). Simulazioni e [importazioni](/docs/it/api/history/) restano separate dalle consegne verificate. Tieni conto del ritardo di indicizzazione quando scorri le pagine.
2. [Apri il file](/docs/it/api/operations/retrieve-received-invoice/). Controlla `issues`, acquirente, fornitore e ogni elemento di `documents`, inclusi `issues` e `possible_duplicate`. In `GET /v1/received_invoices/{id}/files/{kind}` scegli `original` o `metadata`. Decodifica `content_base64`, verifica dimensione e SHA-256, conserva i file in uno spazio privato e lascia gli allegati incorporati nell’originale. Per un originale in produzione oltre 4 MiB usa il collegamento privato all’XML.
3. [Registra una decisione](/docs/it/api/operations/review-received-invoice/) con `sha256` del file e `version` del corpo, inizialmente 0. `body_index` parte da 1. Lo zero è riservato ai file senza corpi leggibili. Usa `hold` o `exclude` con un motivo `reason` come `missing_evidence`. Per riaprire un controllo sospeso o escluso usa `reopen` senza motivo. In caso di conflitto aggiorna il file e verifica la cronologia prima di decidere.
4. L’approvazione è definitiva. Controlla `eligible` e confronta `expected_amount` con l’importo verificato in modo indipendente. Puoi approvare una fattura nazionale FPR12 TD01 in euro, senza firma, con prove complete, totali coerenti e al massimo un pagamento semplice. A parità di partita IVA del fornitore, anno e numero del documento puoi registrare un solo acquisto per ambiente aziendale.
5. In `GET /v1/received_invoices/{id}/reviews` trovi autore, stato e versione, in `GET /v1/purchases/{id}` l’acquisto. Segui `next_cursor` su `GET /v1/purchases`. Per decidere servono entrambi i permessi. Le chiavi per agenti e quelle precedenti senza ambiti espliciti non possono decidere.

Buste firmate, ZIP, documenti non supportati e prove mancanti o discordanti richiedono un controllo manuale. Le simulazioni mantengono i byte inviati. I file di produzione che non possono essere attribuiti con certezza restano nel flusso riservato agli operatori del canale, fuori dalla posta dell’impresa. Se manca un file, comunica il riferimento della consegna all’assistenza tramite un canale sicuro. Evita allegati via email ordinaria. La posta ricevuta non sostituisce la conservazione a norma.

Con `events:read` e `received_invoices:read` puoi seguire `received_invoice.created`, `received_invoice.reviewed` e `purchase.created`. Le ultime due notifiche includono `body_index`. Usa l’ID per rileggere il file o l’acquisto. Nei webhook richiedi esplicitamente gli eventi che ti servono.

Dopo l’approvazione puoi [registrare un pagamento al fornitore](/docs/it/api/collections/) con l’ID dell’acquisto.

## Correggi una categoria di spesa

Usa le [categorie di spesa](/docs/it/api/operations/classify-purchase/) per raggruppare gli acquisti approvati nei prospetti interni. Prosegui l’esempio di prova con gli stessi due permessi. La categoria riguarda un singolo corpo approvato. Non determina IVA, deducibilità o pagamento.

```js
const purchase = await api('purchases/' + decision.purchase)
const categories = 'purchases/' + purchase.id + '/classifications'
const current = (await api(categories + '?limit=1')).data[0]
if (!current && purchase.livemode === false && purchase.review === decision.id) {
  const entry = await api(categories, {
    source_sha256: purchase.sha256, body_index: purchase.body_index,
    review: purchase.review, version: 0, previous_sha256: null,
    action: 'assign', category: 'services', reason: 'initial'
  })
  console.log(entry.version, entry.record_sha256)
}
```

Consulta la [cronologia](/docs/it/api/operations/list-purchase-classifications/) con `received_invoices:read`. La prima voce della prima pagina indica la situazione attuale. Per la modifica successiva usa `version` e `record_sha256` della voce come `version` e `previous_sha256`. Mantieni i riferimenti all’originale, al corpo e all’approvazione.

- Per correggere un errore o cambiare l’attribuzione interna, assegna una categoria diversa con `correction` o `reallocation`.
- Per riaprire un controllo dopo l’esportazione, invia `action: "reopen"` con `category: null` e `missing_evidence` o `needs_review`. Il nuovo [prospetto mensile](/docs/it/api/period-exports/) segnala l’acquisto. Usa `assign` con `reviewed` per concludere il controllo. I prospetti precedenti conservano la categoria di allora.
- Se perdi la risposta, ripeti la richiesta identica con lo stesso utente o la stessa chiave. Ricevi 200 con la versione registrata anche se esistono voci successive. Con 409 rileggi l’acquisto e la voce corrente. Prima di sostituire la decisione altrui falla ricontrollare.
- L’evento `purchase.classified` riporta ID dell’acquisto, indice del corpo e versione della classificazione. Consulta l’API per i dettagli. La riapertura lascia invariato il debito. Per un pagamento contestato imposta separatamente una [sospensione](/docs/it/api/collections/).
