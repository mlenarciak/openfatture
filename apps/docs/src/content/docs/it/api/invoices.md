---
title: Dall’anteprima al file XML
description: Calcola, valida e numera una fattura, simula una notifica, leggi i tentativi e scarica il file.
sidebar:
  order: 4
---
Usa un [profilo di prova e un cliente](/docs/it/api/records/) e le [intestazioni della sessione](/docs/it/api/requests/). Per il percorso eseguibile dall’inizio alla fine apri la [guida Node.js e curl](/docs/it/api/quickstart/). Qui `{id}` è l’ID della fattura, mai il numero stampato.

Per una società con più attività [prova gli esempi per le S.r.l.](/docs/it/guides/srl/). Se il client usa elenchi chiusi, prima di abilitare questi flussi aggiungi `TD02` e i regimi `RF11` e `RF18` alle risposte gestite.

Per le aziende abilitate leggi [fatture e ricevute live via SdICoop](/docs/it/api/sdicoop/) prima di esportare il file.

## Recuperare una risposta persa

Prima di ogni `POST /v1/invoices`, `/v1/invoice_imports/{id}/credit_note`, `/{id}/credit_note`, `/{id}/debit_note`, `/{id}/finalize` o `/{id}/send`, genera una `Idempotency-Key` casuale (da 1 a 255 caratteri). Salvala insieme alla richiesta. L’intestazione è facoltativa. Usa una chiave diversa per ogni nuova operazione e un `client_reference_id` stabile per identificare il documento nel gestionale.

Se cade la connessione durante la numerazione e la messa in coda, ripeti la richiesta con la versione **originale**. Per l’esempio usa una chiave di test e una bozza della stessa azienda.

```sh
# Genera una sola volta e conserva il valore prima della chiamata.
action_id=$(node -p 'crypto.randomUUID()')
# In caso di timeout ripeti solo il comando curl.
curl -i -X POST "https://api.openfatture.com/v1/invoices/$INVOICE_ID/send" \
  -H "Authorization: Bearer $TEST_KEY" \
  -H "Idempotency-Key: $action_id" -H 'If-Match: "1"' \
  -H 'Content-Type: application/json' -d '{"finalize":true,"expected_total":"122.00"}'
```

Ripeti con lo stesso ID di chiave API o utente, azienda, modalità, fattura, operazione, JSON e `If-Match`. Il servizio ricontrolla i permessi. Per 72 ore dal completamento, una ripetizione restituisce `Idempotent-Replayed: true` e lo stato HTTP originale. Creazione e finalizzazione restituiscono il documento attuale e il relativo ETag. Una bozza eliminata restituisce `404`. L’invio restituisce la conferma originale di messa in coda anche a consegna conclusa. Per l’esito attuale consulta la fattura e i tentativi di trasmissione.

- Con `409 idempotency_request_in_progress` rispetta `Retry-After` e ripeti senza modifiche. Se l’elaborazione si interrompe, la prenotazione scade entro 60 secondi.
- Con `422 idempotency_key_reused` confronta il corpo e la versione salvati prima di proseguire. Una nuova chiave identifica una nuova operazione.
- Se il servizio ha già assegnato il numero, può mettere in coda solo quella versione. Dopo una riapertura o modifica serve una nuova verifica. Con `412` rileggi documento e tentativi.
- Dopo 72 ore o se hai perso la chiave, verifica riferimento, numero e tentativi di trasmissione prima di decidere come procedere. Sospendi gli invii con esito incerto.

## Un solo input per tre controlli

Sostituisci `cus_…` con l’ID del cliente e scegli un riferimento esterno libero. Un cliente incorporato nel corpo resta sul documento e non richiede un salvataggio in rubrica. Usa importi decimali e lascia al profilo le voci calcolate.

```json
{
  "customer": "cus_…",
  "lines": [
    {"description":"Consulenza","quantity":"1","unit_price":"1000.00"}
  ],
  "payment": {"method":"MP05"},
  "client_reference_id": "order-2"
}
```

1. [POST /v1/invoices/preview](/docs/it/api/operations/preview-invoice/) calcola senza salvare. Esamina `totals.document_total`, `totals.amount_payable`, `defaults_applied`, `warnings`, `delivery` e `sdi_blocked`. Con un blocco fermati. Conserva `rules_version` per capire come sono stati ottenuti i risultati.
2. [POST /v1/invoices/validate](/docs/it/api/operations/validate-invoice/) genera l’XML con un numero provvisorio ed esegue i controlli locali. Leggi `valid` anche con HTTP `200`. Se è falso, esamina `errors`. Con `errors_truncated` correggi i primi problemi e ripeti. Gestisci anche un eventuale [errore HTTP](/docs/it/api/errors/). Nessuno dei due passaggi assegna numeri.
3. [POST /v1/invoices](/docs/it/api/operations/create-invoice/) salva una bozza e risponde `201`. Memorizza `id`, `version` e `ETag`. Aspettati `status: "draft"` e `number: null`. Se hai perso la risposta, cerca `?client_reference_id=order-2` prima di ripetere la creazione.

**Calcolo inverso.** Aggiungi `"target_total":"1042.00"` solo alla richiesta di anteprima di una singola riga. Mantieni `unit_price` nell’input. Leggi il prezzo risolto da `target_total.unit_price`, copialo nella riga e rimuovi `target_total` prima della validazione e del salvataggio. Se i centesimi non sono raggiungibili, controlla il dettaglio di `target_total_unreachable`.

## Modifica e finalizza

Leggi [GET /v1/invoices/{id}](/docs/it/api/operations/retrieve-invoice/) e invia l’ultimo `ETag` in `If-Match` per le modifiche, compresi i cambi di stato. Usa [PATCH](/docs/it/api/operations/update-invoice/) solo in bozza. `lines` sostituisce tutte le righe. Se cambiano cliente o profilo, ricalcola l’anteprima e approva di nuovo il totale. Evita di reinserire a mano le righe automatiche.

Con [POST /v1/invoices/{id}/finalize](/docs/it/api/operations/finalize-invoice/) invia per esempio `{"expected_total":"1042.00"}` solo se è il totale documento già verificato. Il server ricalcola, fissa la data, assegna il numero e salva l’XML canonico. Un `422` con `total_mismatch` lascia la bozza senza un nuovo numero. `expected_total` protegge il totale, mentre `If-Match` protegge la versione. Un importo uguale non garantisce che l’indirizzo sia rimasto lo stesso.

La serie iniziale è `FV`. In assenza di una data fissa, alla finalizzazione si usa la data corrente in Italia. Gestisci l’avviso `numbering.date_order` e gli errori `date.in_future`, `numbering.date_other_year` e `numbering.year_not_open` prima di continuare.

## Conferma il calcolo verificato

Il bollo a carico dell’emittente può cambiare senza modificare il totale da pagare. Conserva il valore `review_hash` restituito dall’anteprima o dalla bozza verificata. Confrontalo con quello della bozza salvata. Sia alla finalizzazione sia all’invio passalo come `expected_review_hash`, insieme a `If-Match` e ai valori attesi per numero, data e totale. Dopo ogni modifica usa il nuovo `ETag`.

Il controllo riguarda il documento calcolato, inclusi data effettiva, sezionale, cliente, IVA, bollo, recapito e riferimento. Contano anche la modalità e il contesto di calcolo. Il numero viene assegnato separatamente. L’XML ha un suo SHA-256. Usa il valore restituito dal servizio per l’azienda selezionata senza ricalcolarlo. Non conferisce permessi.

Chi modifica una bozza senza `customers:read` può usare i dati di `customer_details` come oggetto `customer` nell’anteprima. Ometti `customer` dalla PATCH della bozza per mantenere il collegamento alla rubrica. Il controllo usa il destinatario effettivo, quindi le due rappresentazioni coincidono a parità di dati. Se cambiano il destinatario o il recapito occorre una nuova verifica.

Se `derivation_stale` è `true`, chiedi a chi prepara la bozza di verificarla e salvarla di nuovo. Chi ha il solo permesso di emissione può quindi ricaricare e verificare la nuova versione prima di numerarla. Una data automatica può cambiare alla mezzanotte di Roma.

Una differenza produce `422` con `invoice.review_changed` prima di numerare o accodare il documento. Rileggi la fattura, controlla la nuova anteprima e chiarisci la differenza con chi autorizza l’operazione. Sostituire automaticamente il valore atteso eliminerebbe il controllo.

## Proseguire la numerazione di un sezionale

Per un sezionale annuale già gestito da Aruba usa il [passaggio con approvazione del titolare](/docs/it/api/numbering-openings/). Il progressivo resta sospeso durante il controllo delle prove.

Riconcilia ogni numero assegnato nel sistema precedente, compresi gli invii manuali, i file in attesa di esito e gli scarti. Blocca tutte le procedure che numerano documenti nel vecchio sezionale. Distingui il **prossimo progressivo libero** dal contatore dei file trasmessi.

Il titolare, un amministratore o una chiave con `company:write` apre il sezionale una sola volta con [POST /v1/numbering_series](/docs/it/api/operations/create-numbering-series/). In questo esempio l’ultimo numero è `212/01` del 3 dicembre e il passaggio avviene il giorno seguente.

```json
{"code":"01","year":2026,"next_invoice_number":213,"last_date":"2026-12-03","not_before":"2026-12-04"}
```

Scegli l’anno in corso in Italia o quello successivo. Mantieni il codice come testo. Indica `"series":"01"` nelle bozze di questo sezionale. Il formato predefinito produce `213/01`, mentre `"{seq:4}/{code}"` produce `0213/01`. Ogni anno solare successivo riparte da 1. Per la numerazione continua tra esercizi serve un piano di passaggio specifico.

Con [GET /v1/numbering_series](/docs/it/api/operations/list-numbering-series/) usa `invoices:read` o `invoices:write` e, se serve, il parametro `year`. I contatori di test e produzione sono indipendenti. Il valore `next_number` è indicativo. Se perdi la risposta o ricevi `409 numbering_series_exists`, verifica il sezionale esistente prima di proseguire. Codice, formato e condizioni di apertura non si possono sovrascrivere.

### Scegli chi assegna il numero

Ogni sezionale ha un solo responsabile della numerazione (`numbering_authority`), anche negli anni successivi. I sezionali esistenti e tutti quelli in produzione usano `openfatture`. Usa un sezionale ordinario quando OpenFatture assegna il numero. Se il gestionale propone il numero successivo, invia `expected_number`, `expected_date` e `expected_total` alla finalizzazione e all’invio. Per esempio, `{"expected_number":"213/01","expected_date":"2026-12-04","expected_total":"122.00"}` richiede che tutti e tre i valori coincidano. Una differenza produce `422` prima di assegnare un nuovo numero o accodare un invio. Prima di riprovare, verifica quale sistema sta numerando i documenti.

Se il gestionale assegna già i numeri, usa un sezionale separato. In modalità test il titolare può aprirlo da **Profilo → Sezionali di prova**. Scegli **Il mio gestionale** e conferma il codice. Con la sessione del titolare invia a `POST /v1/numbering_series` l’anno corrente a Roma e un codice libero, per esempio `{"code":"ERP","year":2026,"next_invoice_number":1,"numbering_authority":"erp","confirm_external_writer":true}`. Un amministratore o una chiave non può scegliere questa opzione. La scelta resta fissa per il sezionale.

Per questi sezionali `next_number` indica il numero atteso nel file esterno. Non puoi usarli per le normali bozze, per finalizzare una fattura o per trasferire la numerazione a OpenFatture. Il [confronto XML](#confronta-un-file-numerato-dal-gestionale) mostra chi numera, include la scelta nell’impronta di verifica e lascia libero il numero. Per i file effettivi del gestionale continua con il fornitore attuale fino alla riconciliazione e all’approvazione del passaggio.

## Simula e osserva

Invia [POST /v1/invoices/{id}/send](/docs/it/api/operations/send-invoice/) con l’ultima versione. Per un documento già finalizzato basta `{"test_scenario":{"outcome":"RC"}}`. Per partire da una bozza e dare tempo al simulatore di ricevere una notifica manuale usa invece questo corpo con il totale verificato.

```json
{
  "finalize": true,
  "expected_total": "1042.00",
  "test_scenario": {"outcome":"RC","delay":"PT2H"}
}
```

La risposta `200` indica l’accodamento con `status: "submitting"` e `transmission.number`. Interroga **GET** sulla fattura con intervalli crescenti e una scadenza. Se scade il tempo, conserva l’ID e riprendi la lettura. Non ripetere l’invio per conoscere lo stato. Se perdi la risposta a un invio con finalizzazione, verifica anche se la numerazione è già avvenuta.

| Scenario | Stato atteso nel simulatore | Variante senza `test_scenario` |
| --- | --- | --- |
| `RC` | `delivered` | Destinatario `RC00000` |
| `MC` | `not_delivered` | Destinatario `MC00000` |
| `NS` con `errors`, per esempio `["00305"]` | `rejected` | Destinatario `NS00305` per lo stesso esito |
| `TF` | `transmission_failed` | Destinatario `TF00000` |

`delay` usa una durata ISO 8601 fino a `P30D` sull’orologio del simulatore, escluso `TF`. Anche `SL00000` permette di attendere in `submitted`. Con il tentativo ancora aperto usa [POST /v1/test_helpers/invoices/{id}/sdi_notifications](/docs/it/api/operations/fire-sdi-notification/) per anticipare l’esito. Scegli `{"type":"NS","errors":["00305"]}`, `{"type":"RC"}` o `{"type":"MC"}`. Dopo `202` rileggi la fattura. Un esito positivo non supera uno scarto interno del simulatore. Se arriva `409 transmission_not_open`, verifica lo stato corrente.

Leggi [GET /v1/invoices/{id}/transmissions](/docs/it/api/operations/list-invoice-transmissions/) per distinguere i singoli tentativi. Usa `sdi.errors`, `sdi.operator_alarm` e `fiscal_issuance` per decidere il passo successivo. Vedi [riapertura, correzione e annullamento](/docs/it/guides/invoice-lifecycle/). Nessuna di queste prove comunica con lo SdI di produzione.

Consulta le [prove con il simulatore](/docs/it/api/sandbox/) e la [guida agli scarti SdI](/docs/it/reference/scarti/) per riprodurre lo stesso codice.

Se il cliente in rubrica o il profilo cambiano durante la generazione dell’XML, la finalizzazione ripete il calcolo e controlla di nuovo i dati approvati prima di assegnare un numero. Una fattura riaperta mantiene il sezionale originario anche con `series: null`. Il salvataggio rifiuta un altro sezionale. Con `finalize: true`, una modifica concorrente dopo la numerazione può dare `412`. Rileggi la fattura prima di proseguire. Potrebbe avere già un numero.

## Rettifica una fattura emessa

Per una vendita importata segui la [verifica dello storico](/docs/it/api/history/) e usa l’operazione dedicata alla bozza. L’originale non ha un ID fattura di OpenFatture.

Leggi l’originale e conserva il suo `ETag`. Scegli [credit_note](/docs/it/api/operations/create-credit-note/) per ridurre l’importo o [debit_note](/docs/it/api/operations/create-debit-note/) per aumentarlo. Per entrambe le operazioni una chiave aziendale deve avere `invoices:write` e `invoices:send`. Per finalizzare occorre il permesso di emissione. Correggi uno scarto (NS) sulla stessa fattura.

Per stornare parzialmente una vendita con almeno 25,00 € residui al 22%, invia questo corpo a `POST /v1/invoices/{id}/credit_note` indicando la versione originale in `If-Match`. Usa un riferimento esterno nuovo per ciascuna rettifica.

```json
{
  "client_reference_id": "adjustment-21",
  "lines": [
    {"description":"Rettifica concordata","unit_price":"25.00","vat":{"rate":"22.00"}}
  ],
  "expected_total": "30.50"
}
```

La risposta `201` è una nuova bozza. `origin_invoice` identifica la fattura originale. I dati del cliente sono quelli al momento dell’emissione. `related_document` contiene il numero e la data di origine. Verifica data, trattamento fiscale, bollo, righe e sezionale. Ometti `lines` per ricopiare le righe originali. Per cambiare sezionale imposta `series`. Condizioni di pagamento, metadati e riferimento esterno restano esclusi. La nota riceve un nuovo numero alla finalizzazione e segue la procedura di invio abituale.

Gli identificativi fiscali effettivi del cliente e l’eventuale dichiarazione NB1 devono corrispondere all’originale. Se sostituisci `lines` alla creazione, invia nuove scelte in `overrides`, compresa la decisione sul bollo RF11 dove richiesta. Un successivo `PATCH` conserva le scelte salvate finché non le modifichi. Prima di finalizzare verifica il nuovo importo e chi sostiene il bollo. Prima di mettere in coda l’invio, il sistema ricontrolla l’identità dell’emittente e il regime abilitato.

Indica importi positivi. Nella nota di debito il saldo dell’imponibile e quello dell’imposta devono essere non negativi per ogni aliquota o natura. Gestisci separatamente eventuali storni su altre categorie. La nota di credito riduce `revenue_effect` del totale lordo. Alla finalizzazione il controllo considera il lordo residuo e l’imponibile e l’IVA per ciascuna aliquota o natura su tutti i sezionali. Lo storno numerato impegna il residuo finché la nota viene riaperta o annullata validamente. Se cambia la categoria IVA o un arrotondamento supera il residuo, la risposta `422` segnala `adjustment.credit_limit`. Le note di debito non aumentano il limite.

L’originale deve avere esito RC o MC confermato, lo stesso emittente registrato alla finalizzazione e nessun invio da chiarire. Una bozza, il solo file esportato o una fattura del gestore precedente non bastano per questa azione. Con `409 invoice_not_adjustable` riconcilia la documentazione. Non riemettere una vendita storica per ottenere un ID.

## Scarica una copia in PDF

Per la copia di cortesia usa [GET /v1/invoices/{id}/pdf](/docs/it/api/operations/retrieve-invoice-pdf/) su un documento numerato, anche in attesa di esito. Riporta i dati originali delle parti e lo stato SdI al momento del download. L’originale fiscale resta il file XML. Per una bozza salvata usa [GET /v1/invoices/{id}/proforma.pdf](/docs/it/api/operations/retrieve-invoice-proforma/). La pro forma non riporta il numero, anche se la bozza è stata riaperta.

Entrambe le letture richiedono `invoices:read`. Non assegnano numeri, non segnano l’XML come esportato e non inviano nulla al cliente o allo SdI. I PDF di prova riportano la dicitura TEST in ogni pagina. Specifica `Accept-Language: it` per l’italiano e `If-Match: "2"` per scaricare solo la versione 2.

1. Richiedi `?redirect=false` con le normali intestazioni dell’API. Il servizio ospitato risponde con `application/json` e un oggetto `artifact_link` di tipo `pdf` o `proforma`. In locale, senza archivio oggetti, ricevi direttamente `application/pdf`.
2. Scarica subito `url` con una nuova GET senza credenziali, cookie o altre intestazioni di OpenFatture. Il link è privato, dura cinque minuti e non va scritto nei log. Senza `redirect=false` il servizio ospitato restituisce il link nell’intestazione `Location` della risposta `302`.
3. Salva i byte con il nome `file_name` e verifica `sha256` quando ricevi un link. Per scaricare la copia dopo un cambio di stato, richiedi un nuovo PDF.

La funzione `readArtifact` qui sotto gestisce anche i PDF. Dal browser apri il link con una navigazione separata. Se ricevi `412`, rileggi la fattura. Con `422` e `draft_stale`, verifica e salva di nuovo la bozza. Un documento annullato non ha un PDF. Se l’XML originale non è più disponibile al termine del periodo di conservazione della copia di lavoro, il servizio risponde con `410 artifact_unavailable`.

## Scarica il file XML

Richiedi [GET /v1/invoices/{id}/xml?redirect=false](/docs/it/api/operations/retrieve-invoice-xml/) con le normali intestazioni dell’API. `OpenFatture-Artifact: canonical` indica il file generato alla finalizzazione. Leggi il tipo di contenuto prima di scegliere come trattarlo.

<a href="/docs/examples/http.mjs" download="http.mjs">Scarica le funzioni JavaScript</a> e passa a `readArtifact` la risposta della tua istanza di fiducia.

```js
async function readArtifact(response) {
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type === 'application/json') {
    const link = await response.json();
    const url = new URL(link.url);
    if (link.object !== 'artifact_link' || url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('Unexpected artifact link');
    }
    return { url: link.url, expiresAt: link.expires_at };
  }
  if (type === 'application/pdf' || type === 'application/xml' || type === 'text/xml') {
    return { file: await response.blob() };
  }
  throw new Error('Unexpected content type');
}
```

- **In locale** ricevi il file XML direttamente anche con `redirect=false`. Salva il blob. Nel file di prova cerca `DOCUMENTO DI PROVA`.
- **Con archivio a oggetti** ricevi `ArtifactLink` in JSON. Apri l’URL temporaneo restituito dall’API fidata con una navigazione separata, senza inoltrare token o intestazioni. Il link scade dopo cinque minuti. Non registrarlo nei log. Senza `redirect=false` la risposta ospitata è un reindirizzamento `302`.
- Per una bozza o una fattura annullata il file XML non è disponibile. Una copia scaduta può restituire `410 artifact_unavailable`. Questo servizio non sostituisce la conservazione a norma. Il primo download dell’XML di un documento live vincola il numero. Limita la prova alla modalità test.

## Controlla un file indipendente

[POST /v1/fatturapa/validate](/docs/it/api/operations/validate-fatturapa/) accetta JSON con `xml` per il testo UTF-8 o `xml_base64` per i byte originali. Puoi indicare `file_name` per controllare anche il nome. Il file ha un limite di 5 MiB, il corpo di 5.767.168 byte. Base64 occupa più spazio. ZIP e P7M non vengono aperti. [POST /v1/fatturapa/render](/docs/it/api/operations/render-fatturapa/) richiede `issuer` e `invoice` e produce un file di prova. Entrambe le operazioni richiedono autenticazione, senza selezione dell’attività, e non salvano fatture né assegnano numeri.

Il validatore restituisce `format: "FPA12"` per gli XML destinati alla pubblica amministrazione. Verifica che il client accetti questo valore nella risposta. `FPR12` e `FPA12` usano lo stesso schema ordinario. La generazione produce file `FPR12` di prova. Il controllo dell’XML non verifica la firma e non trasmette la fattura.

Per il [cambio di gennaio 2027](/docs/it/api/sdicoop/) leggi `schemas[]` per conoscere le verifiche effettive di ciascun file. Il campo `xsd_version` indica sempre lo schema ordinario. Per `FSM10` lo schema semplificato passa dalla versione 1.0.2 alla 1.0.3. Per `00200`, `source_url` rimanda allo schema che ha rilevato l’errore. I controlli di contenuto seguono le regole della prima data di ricezione possibile.

In [GET /v1/meta/codes/{list}](/docs/it/api/operations/retrieve-code-list/) parti da `xsd_documentation` e applica l’ultima voce di `xsd_updates` con `effective_from` non successivo alla ricezione. Per scegliere un codice controlla a parte `available_from` e `restricted_to`.

## Confronta elenco e riepilogo

[GET /v1/invoices](/docs/it/api/operations/list-invoices/) elenca i documenti senza le righe. Usa `status`, `type`, `series`, `customer` e le date inclusive `date_from` e `date_to`. La ricerca per `client_reference_id` esclude `customer` e `cursor`.

[GET /v1/invoices/summary?year=2026](/docs/it/api/operations/summarize-invoices/) espone `by_status`, `document_total` e `revenue_effect`. Il secondo totale tiene conto del segno delle note di credito. Gli importi includono le fatture numerate anche dopo uno scarto o un tentativo fallito ed escludono bozze e annullate. Non misurano i pagamenti. Se `complete` è falso, il calcolo ha raggiunto il limite di tempo o di pagine e copre solo i documenti più recenti. Per una riconciliazione completa scorri tutte le pagine e tieni conto del ritardo di aggiornamento dell’indice.

## Confronta un file numerato dal gestionale

In **Fatture → Confronta XML** scegli il file e, se serve, il sezionale. **Verifica file** carica il documento per un solo confronto. Il sistema scarta l’originale, senza riservare numeri o creare invii. L’[operazione di confronto](/docs/it/api/operations/preview-invoice-submission/) richiede sia `invoices:read` sia `invoice_submissions:read`. Se usi una sessione seleziona attività e ambiente corretti. Nei test usa solo documenti fittizi.

Usa un FPR12 nazionale senza firma, con un corpo TD01 in euro. Invia uno solo tra `xml` (UTF-8) e `xml_base64` (byte originali in base64 standard con padding, su una riga). Il limite del JSON è 5,5 MiB. Mantieni i file entro 4 MiB. Nel [pilota locale](/docs/it/api/quickstart/) imposta `COMPANY_ID` e usa un XML fittizio con i dati indipendenti del suo registro. Se non hai verificato l’invio vedrai `filing_unverified` in entrambe le risposte.

```js
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const xml = await readFile('./invoice.xml')
const url = 'http://127.0.0.1:3001/v1/invoice_submissions/preview'
async function compare(expected) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer demo', 'OpenFatture-Mode': 'test',
      'OpenFatture-Company': process.env.COMPANY_ID,
      'OpenFatture-Version': '2026-12-01', 'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      xml_base64: xml.toString('base64'), series: 'FV',
      filing_status: 'unverified', expected,
    }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}
const snapshot = {
  source_sha256: createHash('sha256').update(xml).digest('hex'),
  number: '1', date: '2026-12-01', document_total: '1878.80',
}
const first = await compare(snapshot)
const again = await compare({ ...snapshot, review_sha256: first.review_sha256 })
console.log(again.matches, again.findings, again.issue_codes)
```

- HTTP 200 indica che il rapporto è pronto. `valid` riguarda la validazione. `matches` richiede anche il superamento del confronto. Leggi `findings` e `issue_codes`. Il file rimane invariato. `number_reserved` e `dispatch_allowed` sono sempre falsi.
- Verifica `number_taken`, `number_mismatch`, `year_not_open`, `series_not_found` e `date_rollback` nel registro di riferimento. Mantieni gli zeri iniziali di `number`. Confronta cedente, regime, cliente, riepiloghi e totale. Con `expected.buyer_vat_number` puoi indicare la partita IVA attesa del cliente. Servono verifiche a parte per ruoli di emissione non supportati, clienti esteri, firme, archivi, più corpi o totali da riconciliare.
- Conserva entrambe le impronte SHA-256 nel gestionale con accesso riservato. `source_changed` rileva byte diversi. `review_changed` può anche derivare da variazioni di profilo, data, schema, dichiarazione di invio o registro. Ripeti il controllo con i dati aggiornati. Un altro operatore può ancora occupare il numero.
- Controlla l’invio con il gestore precedente. Indica `submitted` se c’è già stato un invio e `not_submitted` solo dopo averlo escluso. Il confronto non autorizza l’invio. Durante il passaggio usa un solo sistema di numerazione. Evita di ricreare un documento già emesso.

Prima di scegliere un’operazione [controlla tipo documento, regime, ruolo e ambiente](/docs/it/api/invoice-support/).

## Prova un file numerato dal gestionale

Usa un’azienda di **test**, un sezionale dedicato `erp` e una TD01 italiana di fantasia in euro con un solo corpo e un cliente con partita IVA italiana. Inserisci `DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI` nella prima `Causale`. Non trasmettere mai il file. La prova aggiorna solo il sezionale di test. Non crea fatture, pagamenti, registrazioni contabili, invii in coda o ricevute effettive dello SdI.

1. Confronta l’originale con `POST /v1/invoice_submissions/preview`. Invia sezionale e XML originale. Indica `not_submitted` in `filing_status` solo dopo aver escluso qualsiasi invio effettivo. Controlla `matches`, `test_marker` e `numbering_authority`.
2. [Simula l’esito](/docs/it/api/operations/simulate-invoice-submission/) con gli stessi byte e la stessa dichiarazione, un `client_reference_id` stabile e un `outcome` tra `RC`, `MC` e `NS`. In `expected` inserisci le due impronte SHA-256 del confronto e i valori del gestionale per numero esatto, data, totale documento e partita IVA del cliente. Usa una sessione autorizzata oppure una chiave aziendale di prova non assegnata a un agente, con `invoices:read` e `invoice_submissions:read` per leggere e anche `invoices:issue` per la simulazione.
3. Conserva l’ID `ers_`. Se perdi la risposta, ripeti **la stessa richiesta con la stessa identità**. Una richiesta già registrata restituisce `200` e l’esito originale. Un nuovo tentativo restituisce `201`. Due richieste simultanee non possono occupare lo stesso numero. Con `409` verifica se sono cambiati lo storico, il profilo, il giorno o il sezionale.
4. Per correggere uno scarto simulato `NS` modifica l’XML e ripeti entrambe le chiamate indicando in `corrects` l’ID dell’ultimo tentativo scartato. Mantieni azienda, fornitore, cliente, data, numero e riferimento. Una sola correzione può riprendere il numero anche dopo altre fatture. Gli esiti `RC` e `MC` chiudono la prova.

[Cerca i tentativi](/docs/it/api/operations/list-invoice-submission-simulations/) per riferimento privo di dati personali o per sezionale. Segui `next_cursor` anche dopo una pagina vuota. [Leggi un tentativo](/docs/it/api/operations/retrieve-invoice-submission-simulation/) e [scarica il file](/docs/it/api/operations/download-invoice-submission-simulation/). Decodifica `content_base64`, controlla `bytes` e confronta l’impronta SHA-256 con `source_sha256` e `simulated_file_sha256`. I byte sono identici e una sola copia rappresenta sia l’originale sia il file simulato. Le copie di lavoro in modalità test scadono dopo 90 giorni. Conserva un originale separato. Se il file manca, la risposta è `410`.

### Lavora dal browser

In **Fatture → Confronta XML** scegli un file di fantasia e il sezionale del gestionale. Controlla gli invii precedenti ed esegui il confronto. Con il permesso di emissione puoi simulare l’esito di un documento di prova conforme. Inserisci numero esatto e totale dal gestionale, oltre a un riferimento stabile senza dati del cliente. Verifica data e cliente prima di registrare l’esito.

Da **Storico prove del gestionale** recuperi un file precedente senza caricarlo di nuovo. Il browser verifica il tentativo e l’XML prima dello scaricamento. Per correggere l’ultimo scarto scegli **Correggi file di prova** e confronta il nuovo XML. Sezionale e riferimento rimangono fissi. In produzione il confronto non mostra i comandi di simulazione.

### Esegui l’esempio per Node

[Scarica erp-submission.mjs](/docs/examples/erp-submission.mjs) e usa Node 22 o successivo, senza pacchetti aggiuntivi. Imposta `OF_ORIGIN` con l’origine dell’API, `OF_COMPANY` con l’ID dell’azienda di prova e `OF_API_KEY` tramite il gestore locale dei segreti. Lo script accetta l’origine del servizio e HTTP su `127.0.0.1`. Scrivi i dati verificati separatamente in un file privato `review.json`. Sostituisci l’ID dell’azienda e i valori di esempio con quelli del tuo caso di fantasia.

```json
{
  "company": "cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD",
  "synthetic": true,
  "not_submitted": true,
  "series": "ERP",
  "client_reference_id": "sample-7",
  "number": "7/ERP",
  "date": "2026-12-01",
  "buyer_vat_number": "73635221994",
  "document_total": "1878.80",
  "outcome": "NS"
}
```

```sh
node erp-submission.mjs compare invoice.xml review.json
# Controlla il risultato e usa il valore di confirmation.
node erp-submission.mjs rehearse invoice.xml review.json "$CONFIRMATION"
```

La conferma locale lega il file, l’azienda, il confronto e l’esito scelto. Dopo la simulazione lo script scarica e confronta i byte salvati. Riusa la stessa conferma per ripetere una richiesta. Per provare una correzione aggiungi `corrects` al JSON, aggiorna il file e l’esito e ottieni una nuova conferma.
