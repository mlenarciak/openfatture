---
title: Fatturare con una S.r.l.
description: Prova un acconto con due aliquote, una pratica di viaggio e un premio esente. Verifica totali e sezionali prima di cambiare gestore.
sidebar:
  order: 4
fiscal: true
last_reviewed: 2026-12-20
sources:
  - https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf
  - https://www1.agenziaentrate.gov.it/web_app_entrate/bollo_fatture.html
  - https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/KnowledgeBases2/FattElettr_UIKIT/attach/DatiFatture/CIRCOLARE_N_1_DEL_7_FEBBRAIO_2017.pdf
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Specifiche_tecniche_del_formato_FatturaPA_V1.5.pdf
---
Una prenotazione può generare due documenti, per esempio il pacchetto di viaggio e una copertura separata. In questa prova ciascun documento ha un riferimento esterno distinto e un totale da verificare. Usa solo dati sintetici e modalità **Test**.

## Prepara la società

Con una sessione o una chiave di test dell’account invia questo corpo a [POST /v1/companies](/docs/it/api/records/). Conserva l’ID restituito. Per le chiamate successive imposta `OpenFatture-Company` con quell’ID e `OpenFatture-Mode: test`.

```json
{"sandbox_only":true,"preset":"srl"}
```

Il modello crea un profilo RF01 fittizio. In una S.r.l. reale verifica denominazione, partita IVA, codice fiscale, sede, dati REA, capitale, soci, stato di liquidazione, PEC e coordinate di pagamento. Distingui sempre la società che emette la fattura dal titolare del canale di trasmissione.

Per le vendite ordinarie basta RF01. Per provare anche i due casi speciali, leggi il profilo e invia questa modifica a [PATCH /v1/company/profile?mode=test](/docs/it/api/operations/update-fiscal-profile/) con `If-Match` uguale all’ultimo `ETag`. L’elenco sostituisce il precedente.

```json
{"ordinario":{"additional_tax_regimes":["RF11","RF18"]}}
```

L’opzione è disponibile per S.r.l. e S.r.l.s. con attività d’impresa. Per ogni documento scegli `operation_regime` solo se necessario. Il valore in risposta `tax_regime` è il regime effettivo del documento. Nell’XML controlla `RegimeFiscale`. Il sezionale e il Paese del cliente non stabiliscono il regime.

## Verifica tre importi

[Crea un cliente di prova](/docs/it/api/records/) e sostituisci `cus_…`. Per ogni esempio invia lo stesso corpo prima a `POST /v1/invoices/preview` e poi a [POST /v1/invoices](/docs/it/api/invoices/). L’anteprima non consuma numeri. Se `expected_total` non coincide con il calcolo, controlla il dettaglio dell’errore prima di correggere la bozza.

### Acconto ordinario

100,00 € al 10% e 50,00 € al 22% producono due riepiloghi IVA, 21,00 € di imposta e un totale di **171,00 €**. Usa TD02 solo per un acconto ordinario confermato.

```json
{
  "customer": "cus_…",
  "client_reference_id": "test-invoice-1",
  "document_type": "TD02",
  "lines": [
    {"description":"Acconto A","unit_price":"100.00","vat":{"rate":"10.00"}},
    {"description":"Acconto B","unit_price":"50.00","vat":{"rate":"22.00"}}
  ],
  "expected_total": "171.00"
}
```

### Pacchetto di viaggio

L’esempio presuppone che il commercialista abbia confermato il regime del margine e il riferimento normativo. La riga N5 porta a **600,50 €** senza esposizione separata dell’IVA. La liquidazione del margine rimane in contabilità.

```json
{
  "customer": "cus_…",
  "client_reference_id": "test-invoice-2",
  "operation_regime": "RF11",
  "lines": [
    {"description":"Pacchetto di prova","unit_price":"600.50","vat":{"rate":"0.00","nature":"N5","legal_reference":"Art. 74-ter DPR 633/1972"}}
  ],
  "expected_total": "600.50"
}
```

Il flusso RF11 accetta N5 con eventuali rettifiche N2.2 oppure N3.6 con eventuali righe N1. Occorre un riferimento normativo per ogni riga. In presenza di N2.2 o N3.6 indica esplicitamente `overrides.stamp_duty.applies`. Se il bollo è dovuto, indica anche se addebitarlo al cliente con `charge_customer`. Escludi dalle righe importate ogni addebito di bollo già ricostruito dal calcolo. L’esclusione di RF11 dai controlli automatici dell’elenco B non determina da sola il trattamento.

### Premio esente

RF18 significa “Altro”. Il flusso supportato richiede N4. Usa NB1 esclusivamente se l’imposta di bollo sul documento assicurativo è assorbita nell’imposta sulle assicurazioni, come descritto nella [guida dell’Agenzia delle Entrate](https://www1.agenziaentrate.gov.it/web_app_entrate/bollo_fatture.html). In questo caso il totale rimane **120,00 €**.

```json
{
  "customer": "cus_…",
  "client_reference_id": "test-invoice-3",
  "operation_regime": "RF18",
  "lines": [
    {"description":"Premio di prova","unit_price":"120.00","vat":{"rate":"0.00","nature":"N4","legal_reference":"Art. 10 c. 1 n. 2 DPR 633/1972"}}
  ],
  "altri_dati_gestionali": [{"type":"NB1"}],
  "expected_total": "120.00"
}
```

## Verifica le consegne per la fattura differita

Per cessioni di beni allo stesso cliente nello stesso mese, verifica prima con il commercialista il tipo di operazione e la data della fattura. Consulta la [guida dell’Agenzia per TD24](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf#page=26). Per una TD24 di tre righe del 7 dicembre 2026, sostituisci `cus_…` con il cliente di prova e usa questi dati nell’[anteprima](/docs/it/api/operations/preview-invoice/).

```json
{
  "customer": "cus_…",
  "document_type": "TD24",
  "date": "2026-12-07",
  "lines": [
    { "description": "Quaderno", "quantity": "10", "unit_price": "1.50", "vat": { "rate": "22.00" } },
    { "description": "Penna", "quantity": "10", "unit_price": "0.50", "vat": { "rate": "22.00" } },
    { "description": "Album", "quantity": "10", "unit_price": "2.00", "vat": { "rate": "22.00" } }
  ],
  "references": {
    "delivery_notes": [
      { "number": "A/101", "date": "2026-12-01", "lines": [1, 2] },
      { "number": "A/102", "date": "2026-12-07", "lines": [3] }
    ]
  }
}
```

Abbina ogni riga della fattura una sola volta. Per ciascun DDT indica i numeri delle righe in ordine crescente, a partire da uno. Il controllo ammette fino a 20 DDT distinti dello stesso mese, con data non successiva a quella della fattura, senza righe aggiunte automaticamente. Se un solo DDT copre tutta la fattura, indica comunque tutte le righe nel JSON. Il file XML omette l’elenco ridondante come indicato da [FatturaPA, sezione 2.1.8](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.3/Rappresentazione-tabellare-fattura-ordinaria.pdf#page=4).

L’anteprima e i controlli XML non impegnano le quantità. Se inserisci il blocco direttamente nella creazione o modifica di una bozza ricevi `422`. Il campo libero `fatturapa_overrides.DatiDDT` resta disabilitato. I servizi documentati senza DDT sono un caso distinto.

## Prima del passaggio

1. Fai confermare al commercialista la classificazione, le date, il bollo e i [tipi documento](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf#page=6). Le combinazioni ammesse dal software sono limitate. Tieni separati i casi non coperti, incluse le autofatture con ruoli invertiti.
2. Riconcilia registro, invii, notifiche e archivio. Per ogni [sezionale annuale](/docs/it/api/invoices/) conferma il primo numero libero. Disattiva anche gli invii manuali del vecchio gestore per le nuove fatture. Mantieni la consultazione delle notifiche precedenti.
3. Prova gli invii in **Test**. Per l’operatività reale verifica la [delega, l’attivazione e le ricevute SdI](/docs/it/api/sdicoop/). Registra il recapito per gli acquisti solo dopo aver verificato la ricezione. Prima di usare la produzione, [verifica la conservazione per ogni partita IVA](/docs/it/guides/conservazione/). La guida spiega come aderire al servizio gratuito dell’Agenzia delle Entrate e controllare il pregresso.

## Emetti con l’azienda abilitata

Il titolare di una S.r.l. o S.r.l.s. con delega verificata e canale diretto attivo può aprire l’azienda nell’area di lavoro. La procedura di verifica personale RF19 non abilita le società. Il gestore verifica prima l’azienda e i poteri di emissione e ricezione. All’accesso l’app controlla l’azienda, il profilo di produzione e il riscontro dell’attivazione. La [registrazione del recapito](/docs/it/api/sdicoop/) per i fornitori si verifica a parte.

1. Controlla la partita IVA accanto a **Invio SdI attivo**. In **Profilo fiscale** verifica dati REA, conto, attività, anno, date e prossimo numero per ciascun sezionale. Per un registro esistente usa la [verifica del passaggio](/docs/it/api/invoices/) dopo aver fermato il sistema precedente. L’apertura di un altro sezionale è definitiva. I sezionali di prova restano separati.
2. Crea la bozza per un’operazione effettiva. Seleziona TD01 o, per un acconto ordinario, TD02. Verifica recapito del cliente, IVA, bollo, sezionale e totale. RF11 e RF18 sono disponibili solo se attivati nel profilo di produzione. L’editor non consente di emettere una TD24 o di inviare alla pubblica amministrazione.
3. Con **Finalizza…** controlla il numero esatto. **Assegna il numero** verifica il profilo, la versione corrente, il documento, la data, il totale e il numero atteso. Se un altro utente ha già utilizzato il numero, chiudi la finestra e controlla quello nuovo. **Controlla e invia…** richiede una decisione distinta sul documento definitivo. Se perdi la risposta, controlla prima i tentativi in **Fatture**.
4. Per rettificare una vendita confermata aprila e scegli **Rettifica questa fattura** per preparare una TD04 o TD05 collegata. Per le vendite precedenti riconcilia prima l’originale in [Storico](/docs/it/api/history/). Conferma riferimento, importi e motivo di ogni rettifica.

### Dividi i compiti

Dopo l’attivazione [invita il team](/docs/it/guides/team-e-studio/) e assegna a ciascuno i soli permessi necessari. Il collaboratore sceglie **Apri in produzione** per l’attività e vede le sezioni autorizzate. Prima di finalizzare controlla la bozza salvata, l’emittente, il numero e l’importo. Prima dell’invio riapri la fattura numerata e verifica il recapito. Mantieni separati i due passaggi quando se ne occupano persone diverse.

## Consulta i dati reali dopo il passaggio

Se hai accesso alla consultazione, scegli l’azienda nella pagina iniziale, apri **Consulta SdI in produzione** e controlla l’ID azienda. La consultazione è esclusa per le sandbox. L’area di lavoro resta in Test. I dati reali vengono richiesti solo al tuo comando.

- In **Fatture attive** inserisci il `client_reference_id` esatto assegnato dal gestionale e scegli **Verifica stato in produzione**. Usa un codice privo di dati personali o credenziali. Verifica separatamente numero, totale, stato ed emissione fiscale. Se manca il documento, l’esito è in sospeso o serve una verifica, confronta i dati con il gestionale prima di valutare un altro invio. Le approvazioni restano nel sistema di origine.
- In **File dei fornitori** scegli **Carica file ricevuti** per visualizzare fino a dieci file verificati alla volta, dai più recenti. Confronta gli identificativi SdI e gli orari di ricezione (ora di Roma) con il registro. Un file può contenere più fatture. Per cambiare pagina usa **Avanti** o **Indietro**.

La finestra mostra solo i riepiloghi. Non consente di approvare, inviare, ripetere l’invio o scaricare XML. Per aggiornare l’esito ripeti la ricerca. Se chiudi la finestra o cambi vista, il risultato viene rimosso. Vedi i [permessi del team](/docs/it/guides/team-e-studio/) per abilitare ciascuna vista separatamente.
