---
title: Dall’anteprima al file XML
description: Calcola, valida e numera una fattura, simula una notifica, leggi i tentativi e scarica il file.
sidebar:
  order: 4
---
Usa un [profilo di prova e un cliente](/docs/it/api/records/) e le [intestazioni della sessione](/docs/it/api/requests/). Per il percorso eseguibile dall’inizio alla fine apri la [guida Node.js e curl](/docs/it/api/quickstart/). Qui `{id}` è l’ID della fattura, mai il numero stampato.

Per le aziende abilitate leggi [fatture e ricevute live via SdICoop](/docs/it/api/sdicoop/) prima di esportare il file.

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
