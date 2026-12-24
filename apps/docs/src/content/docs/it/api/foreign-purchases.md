---
title: Acquisti esteri e autofatture
description: Verifica l’originale, registra un acquisto e controlla la bozza separata TD17, TD18 o TD19.
sidebar:
  order: 4.15
fiscal: true
last_reviewed: 2026-12-24
sources:
  - https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf
  - https://agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10
  - https://www.normattiva.it/atto/caricaDettaglioAtto?atto.codiceRedazionale=15G00143&atto.dataPubblicazioneGazzetta=2015-08-18&tipoDettaglio=vigente
  - https://def.finanze.it/DocTribFrontend/executePrintArticolo.do?articolo=Articolo+77&codiceOrdinamento=0000000000000770000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000&id=%7B404D429C-0000-C31B-ADB1-E44ECC2A8348%7D
---

Parti dalla fattura del fornitore. Ogni richiesta riguarda una singola operazione con importo positivo in euro. L’originale rimane presso l’acquirente. **La procedura non assegna numeri fiscali, non invia allo SdI e non registra pagamenti.** Continua a usare il canale autorizzato per gli adempimenti. La bozza resta separata da vendite e ricavi.

## Apri il registro

Seleziona **Acquisti esteri** nell’azienda. L’elenco mostra importo del fornitore, riferimento dell’originale e tipo di documento proposto, se previsto. Filtra per operazione. Se la pagina filtrata è vuota, controlla se sono disponibili altre pagine. Aggiornando l’elenco torni alla prima pagina.

Apri una riga per confrontare fornitore, acquirente, date, voci e IVA. In **Prove e verifiche** trovi l’impronta dell’originale, quella della verifica, le regole e la bozza collegata. Se la bozza prevista manca o non corrisponde, il dettaglio resta bloccato. Ricontrolla l’originale prima di riprovare. Il commercialista può consultare il registro. Per i dipendenti, il solo accesso alle fatture ricevute non è sufficiente. Produzione e prova hanno registri separati.

## Registra un acquisto dal sito

1. Scegli **Registra un acquisto**. Usa una fattura del fornitore per una singola operazione positiva in euro. Verifica tipo di acquisto, paese del fornitore, identificativo senza ripetere il prefisso IVA UE e regime del fornitore. Un importo basso da solo non giustifica il fuori campo per territorialità.
2. Inserisci numero dell’originale, data della fattura, data di ricezione e data dell’operazione. Seleziona il file originale, fino a 32 MiB. Il browser invia l’impronta del file insieme ai dati inseriti. Conserva l’originale nel tuo archivio.
3. Indica per ogni voce la descrizione, l’importo netto in euro e l’aliquota IVA italiana applicabile. Verifica come è stato interpretato il separatore decimale. Passando da o verso il fuori campo per territorialità, dovrai riselezionare le aliquote.
4. Scegli **Verifica acquisto**. Confronta soggetti, riepiloghi IVA, data proposta e impronta dell’originale. Verifica gli altri canali di comunicazione. Dopo una modifica, ricontrolla il risultato e conferma di nuovo entrambe le verifiche.
5. La conferma salva l’acquisto non modificabile e l’eventuale bozza collegata. Se perdi la risposta, riprova senza modificare la verifica o controlla prima il registro. La registrazione non sostituisce comunicazione, contabilità, conservazione o versamento IVA.

## Verifica un servizio

Inizia con un’azienda di prova e dati di esempio. Usa una chiave aziendale con `self_invoices:write` e `company:read`. La lettura è inclusa. Per la sola verifica usa `self_invoices:read` e `company:read`. Titolari, amministratori e approvatori possono registrare. I commercialisti possono consultare. Assegna i permessi ai collaboratori in modo esplicito. Le chiavi per agenti, le vecchie chiavi senza limiti e quelle a livello di account non hanno accesso. Per la verifica in produzione serve la fatturazione diretta attiva per l’azienda.

Invia questo corpo a `POST /v1/foreign_purchases/preview`. L’impronta di esempio corrisponde ai byte UTF-8 di `Demo S-487` con un carattere LF finale. Per un acquisto effettivo calcola l’impronta locale del file originale senza modificarlo e conservalo. Indica il numero fiscale estero senza ripetere il prefisso IVA UE. Controlla l’identificativo e, se necessario, il VIES. RF18 è una scelta esplicita dell’esempio. Verifica regime del fornitore, aliquote e imponibilità con il commercialista.

```json
{
  "purchase": {
    "origin": "foreign_supplier_invoice",
    "currency": "EUR",
    "kind": "services",
    "supplier": {
      "name": "Fornitore Esempio",
      "tax_id": "1234567AA",
      "tax_regime": "RF18",
      "address": {
        "country": "IE",
        "street": "Example Road",
        "street_number": "3",
        "city": "Dublin"
      }
    },
    "original": {
      "number": "S-487",
      "date": "2026-11-30",
      "received_on": "2026-12-03",
      "sha256": "607aae8228cdf2922ccc9d8f8fae0bef3de341aa9e84430704b6b3608888e405"
    },
    "operation_on": "2026-11-29",
    "lines": [
      { "description": "Software", "amount": "49.00", "vat_rate": "22.00" }
    ]
  }
}
```

Per questo servizio irlandese verifica TD17, acquirente italiano, ricezione il 3 dicembre e data indicativa del 15 gennaio. L’IVA al 22% su 49,00 € è 10,78 €. Il totale del facsimile di 59,78 € non aumenta l’importo del fornitore. `example.sha256` identifica l’XML di prova controllato dal validatore isolato. `original.sha256` identifica il file del fornitore. `review_sha256` collega acquisto, acquirente, azienda, ambiente, giorno, verifica e facsimile.

## Registra dopo il controllo

L’esempio usa le funzioni della tua applicazione per le richieste JSON autenticate. Leggi la prima risposta prima di procedere. Dai entrambe le conferme solo dopo aver verificato classificazione, originale conservato e altri canali di trasmissione.

```js
const preview = await post("/v1/foreign_purchases/preview", input);
const saved = await post("/v1/foreign_purchases", {
  purchase: preview.purchase,
  review_sha256: preview.review_sha256,
  classification_checked: true,
  prior_filing_checked: true
});
if (saved.self_invoice) {
  const draft = await get("/v1/self_invoices/" + saved.self_invoice);
  console.log(draft.document_type, draft.supplier_amount, draft.tax);
}
```

La prima registrazione restituisce `201` e `Location`. Se perdi la risposta, ripeti la richiesta con lo stesso corpo e la stessa identità. Il recupero restituisce `200` e gli identificativi iniziali. In caso di conflitto sul file, sul riferimento del fornitore o sulla verifica ricevi `409 foreign_purchase_conflict`. Controlla il registro prima di ripetere la verifica. Il confronto usa paese, identificativo fiscale del fornitore, anno e numero dell’originale. Cambiare tipo non crea una seconda bozza per lo stesso documento.

- `GET /v1/foreign_purchases?kind=services` elenca gli originali, anche senza bozza. Usa `GET /v1/foreign_purchases/{id}` per ricontrollare l’impronta.
- `GET /v1/self_invoices?document_type=TD17&date_from=2026-12-01&date_to=2026-12-31` elenca le bozze per data del documento. L’indice può aggiornarsi con ritardo. Per la lettura immediata usa l’identificativo ricevuto.
- Segui `next_cursor` mantenendo gli stessi filtri anche se una pagina è vuota. Mantieni azienda e ambiente.

## Simula uno scarto in modalità test

Apri un acquisto di prova con una bozza. In **Simula un esito dello SdI** scegli un esito ed esegui la prova. Lo storico mostra per primo l’ultimo tentativo. Consulta l’impronta SHA-256 o scarica l’XML di prova. Il browser verifica il file e lo confronta con l’anteprima iniziale. Possono cambiare soltanto il numero di prova e il progressivo di invio. Chi ha accesso in lettura può scaricare le prove precedenti. Il pannello è assente in produzione e negli acquisti senza bozza.

Usa un acquisto **fittizio** con una bozza collegata, in un’azienda di prova. Per il primo tentativo carica il JSON seguente come `scenario`. La funzione autenticata `bytes` deve restituire i byte originali della risposta in un ArrayBuffer. In produzione queste operazioni restituiscono 404.

```json
{
  "attempt": 1,
  "simulation_only": true,
  "outcome": "NS"
}
```

```js
const url = "/v1/test_helpers/self_invoices/" + saved.self_invoice + "/simulations";
const state = await get(url);
if (state.next_attempt !== scenario.attempt) throw new Error("Check history");
const command = { ...scenario, review_sha256: saved.review_sha256 };
const trial = await post(url, command);
const file = await bytes(url + "/" + trial.attempt + "/xml");
const sha = await crypto.subtle.digest("SHA-256", file);
const hex = Array.from(new Uint8Array(sha), n => n.toString(16).padStart(2, "0")).join("");
if (file.byteLength !== trial.xml.bytes || hex !== trial.xml.sha256) throw new Error("Check XML");
```

La simulazione salva insieme l’XML contrassegnato come prova e l’esito scelto. Il numero `TEST-AF/1` appartiene all’azienda di prova e all’anno del documento. Non inviare il file. La bozza resta senza numero. Non viene richiesta alcuna ricevuta allo SdI. `NS` simula uno scarto, `RC` la consegna e `MC` la mancata consegna. Sono prove indipendenti. Non prevedono come lo SdI tratterà il documento.

Se perdi la risposta, ripeti **la stessa POST** con identità, tentativo ed esito invariati. Ricevi `200` al posto di `201`. Se modifichi una prova già registrata o usi una verifica superata, ricevi `409 self_invoice_simulation_conflict`. Per una prova diversa, consulta lo storico prima di scegliere `next_attempt`. Dopo 20 prove vale `null`. Puoi ancora scaricare i file XML dei tentativi precedenti.

## Classifica l’operazione

| Valore | Ambito e date |
| --- | --- |
| `services` | TD17. Per i servizi UE ordinari usa la ricezione, per i servizi extra UE gestiti usa la data dell’operazione |
| `intra_eu_goods` | TD18 per un acquisto intracomunitario di beni verificato. Usa la ricezione |
| `goods_in_italy` | TD19 per beni già in Italia acquistati da un soggetto non stabilito. Usa la ricezione per i fornitori UE e la data dell’operazione per quelli extra UE gestiti |
| `services_outside_italy` o `goods_outside_italy` | Solo dopo aver confermato la non rilevanza territoriale IVA in Italia. Usa `0.00`. Fino a 5.000 € inclusi per singola operazione, la registrazione ha esito `outside_reporting` senza bozza. Oltre il limite verifica TD17 o TD19 con N2.2 |

Un importo ridotto da solo non dà diritto all’esclusione. Consulta [l’articolo 1, comma 3-bis](https://www.normattiva.it/atto/caricaDettaglioAtto?atto.codiceRedazionale=15G00143&atto.dataPubblicazioneGazzetta=2015-08-18&tipoDettaglio=vigente) e [l’articolo 77, comma 4 per le regole 2027](https://def.finanze.it/DocTribFrontend/executePrintArticolo.do?articolo=Articolo+77&codiceOrdinamento=0000000000000770000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000&id=%7B404D429C-0000-C31B-ADB1-E44ECC2A8348%7D). La data indicativa non considera proroghe. Verifica separatamente scadenze effettive, versamento IVA e F24. Consulta la [guida dell’Agenzia, pagine 11–16](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf#page=11) e le [specifiche operative, sezione 3.2](https://agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10#page=108).

La procedura copre i territori IVA ordinari dell’UE e AE, AU, BR, CA, CH, CN, GB, HK, IL, IN, IS, JP, KR, MX, NO, NZ, SG, TR e US. Per territori speciali, operazioni doganali, altre valute, fatture già comunicate, rettifiche e altri casi rivolgiti al commercialista. In RF19 verifica il trattamento prima di scegliere i beni intracomunitari. Le commissioni di viaggio nazionali emesse dal cliente richiedono un mandato e prove dedicate. Il solo valore `CC` nell’XML non determina il tipo di documento.
