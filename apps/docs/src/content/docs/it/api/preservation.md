---
title: Verificare le prove di conservazione
description: Registra l’accordo e gli esiti per ciascun originale, confronta un file recuperato ed esporta il registro delle verifiche.
sidebar:
  order: 4.95
fiscal: true
last_reviewed: 2026-12-30
sources:
  - https://agenziaentrate.gov.it/portale/documents/d/guest/guida_fattura_elettronica_dicembre_2025
  - https://www.agid.gov.it/sites/agid/files/2024-06/Linee_guida_sul_documento_informatico.pdf
  - https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/knowledgebases2/FattElettr_UIKIT/attach/ConservaFattura/ManualeConservazionev2.2.pdf
---

Prima di usare la produzione, [verifica la conservazione per ogni partita IVA](/docs/it/guides/conservazione/). La guida spiega come aderire al servizio gratuito dell’Agenzia delle Entrate e controllare il pregresso.

Per un conservatore esterno, [Collegare un conservatore via API](/docs/it/api/preservation-integrations/) spiega come preparare gli originali con una chiave di sola lettura.

:::caution[Custodia dei documenti]
OpenFatture registra le tue osservazioni. L’app **non** attiva un servizio di conservazione, non versa documenti, non autentica la firma del conservatore, non certifica la conformità e non custodisce il pacchetto del servizio. Gli oggetti relativi alle prove riportano sempre `preservation_verified: false`. Conserva separatamente l’accordo, i file e i rapporti. Una ricevuta di consegna dello SdI riguarda la trasmissione della fattura.
:::

Concorda responsabilità, formati, ambito, recupero del pregresso, costi, consegna dei pacchetti di distribuzione e modalità di uscita con il responsabile della conservazione e con il fornitore. Consulta le [linee guida AgID, capitolo 4](https://www.agid.gov.it/sites/agid/files/2024-06/Linee_guida_sul_documento_informatico.pdf#page=31) per pacchetti, controlli e rapporti. Se usi il servizio dell’Agenzia delle Entrate, verifica l’accordo in vigore e il [manuale del servizio](https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/knowledgebases2/FattElettr_UIKIT/attach/ConservaFattura/ManualeConservazionev2.2.pdf) per la partita IVA interessata.

## Controllare i file nell’app

Apri **Profilo → Registro di conservazione** o **Scadenziario → Registro di conservazione**. Il titolare può registrare l’accordo. Apri **Prove di conservazione** sul documento emesso con esito confermato, nel controllo della fattura ricevuta o accanto a un’importazione riconciliata. Ricontrolla partita IVA e ambiente. Seleziona un file fino a 32 MiB per calcolare l’impronta in locale. Per un recupero servono il pacchetto e l’originale estratto. La conferma si attiva solo se l’originale coincide.

Il commercialista può consultare il registro ed esportarlo nello stesso formato dello strumento qui sotto. **Verifica ed esporta JSON** controlla impronte e sequenza e interrompe il download se il registro cambia durante la lettura. Per registri oltre 24 MiB usa lo strumento o l’API.

## Dichiarare la copertura

Leggi la [copertura corrente e l’ultima impronta del registro](/docs/it/api/operations/retrieve-preservation/). Il titolare può [registrare un accordo](/docs/it/api/operations/record-preservation-policy/) da una sessione diretta. Specifica `OpenFatture-Company` e `OpenFatture-Mode`. Verifica prima l’azienda, l’ambiente e i dati fiscali. Usa un codice interno privo di dati personali e l’impronta SHA-256 dell’accordo che custodisci. Non inviare password del servizio, documenti originali o nominativi nei riferimenti.

Scegli `agenzia_entrate`, `external` o `in_house`. Indica se sono comprese le fatture emesse, quelle ricevute o entrambe. Specifica la data iniziale ed eventualmente quella finale, estremi inclusi. Se la copertura comprende il pregresso, indica in `backfill_from` una data anteriore a quella iniziale. Altrimenti usa `null`. Le date aiutano a identificare i documenti da verificare. L’accettazione va controllata per ciascun file. Per ogni azienda e ambiente è attiva una sola dichiarazione. Ogni sostituzione conserva le versioni precedenti. Se usi fornitori diversi per ciclo attivo e passivo, controlla separatamente entrambi gli accordi prima di sostituire la dichiarazione.

Per AdE registra separatamente le due date confermate. Per esempio, per un’adesione il 31 dicembre 2026 con recupero dal 1° luglio 2026 usa `coverage_from: "2027-01-01"` e `backfill_from: "2026-07-01"`. Il recupero comprende i transiti SdI fino al 31 dicembre incluso. Senza recupero usa `backfill_from: null`. Il calcolo nel browser è facoltativo. La data di adesione non è un campo dell’API. Il registro non invia la richiesta all’Agenzia.

## Seguire un originale

[Consulta la scheda dell’originale](/docs/it/api/operations/retrieve-preservation-item/) con l’ID `inv_`, `rin_` o `imp_`. L’API considera l’ultimo file inviato con esito confermato per una fattura emessa o una nota, l’originale in ingresso prima della decisione contabile o l’ultima importazione riconciliata con un solo documento. Sono escluse bozze, invii contestati, originali modificati dalla firma del fornitore e importazioni con anomalie aperte. Per fatture emesse e importazioni vale la data del documento. Per le fatture ricevute vale la data di ricezione nel fuso di Roma. Conferma il criterio con il fornitore. Verifica separatamente metadati, allegati e notifiche secondo l’accordo.

Un titolare o amministratore con accesso diretto può [registrare un’osservazione](/docs/it/api/operations/record-preservation-observation/). Riporta `item_token` e `original_sha256` della scheda controllata. Usa la data effettiva del riscontro, un riferimento stabile al versamento privo di dati personali e l’impronta di ogni nuova prova. Imposta `evidence_reviewed` dopo una verifica indipendente. L’operazione registra soltanto l’esito di attività svolte all’esterno.

| Osservazione | Prova e verifica successiva |
| --- | --- |
| `submitted` | Prova dell’invio al servizio. Verifica a parte l’esito del versamento. |
| `rejected` | Prova del rifiuto. Risolvi la causa con il servizio e usa un nuovo riferimento per il versamento successivo. |
| `receipt` | Rapporto di versamento. Può essere la prima osservazione per un servizio automatico. Controlla contenuto e autenticità in modo indipendente. |
| `retrieval_failed` | Recupero fallito. Registra la prova e contatta il fornitore che ha preso in carico il documento. |
| `retrieved` | Indica l’impronta del pacchetto di distribuzione e in `retrieved_original_sha256` quella del file estratto. La seconda deve coincidere con quella dell’originale. Negli altri casi usa `null`. |
| `disputed` | Segnala un problema con una prova precedente. Chiariscilo con il fornitore prima di un nuovo riscontro. |

### Primo esito di esibizione AdE

Per un originale senza osservazioni, con accordo `agenzia_entrate` già iniziato e copertura `included` o `backfill`, controlla `allowed_actions`. Puoi registrare direttamente `retrieved` oppure `retrieval_failed`. Il rapporto di versamento non è un prerequisito del registro per questo percorso. Conserva comunque tutte le prove disponibili.

- In `deposit_reference` indica un codice interno stabile della pratica, senza dati personali. In `observed_on` indica la data effettiva del controllo, a partire dalla più recente tra `coverage_from` e `source_date`. Questo vale anche per il pregresso.
- Per `retrieved` usa in `evidence_sha256` l’impronta del pacchetto di distribuzione verificato e confronta l’originale estratto. Per `retrieval_failed` usa l’impronta della comunicazione di anomalia e imposta `retrieved_original_sha256` a `null`. Una richiesta in lavorazione non è un errore.
- La prova deve essere distinta dall’accordo e dall’originale. Non usare la ricevuta SdI. In caso di anomalia mantieni il codice per il successivo recupero. Se hai già registrato un esito, segui le azioni proposte dalla scheda.

Per i servizi esterni e la gestione interna, la sequenza continua a partire da `submitted` o `receipt`. Per verificare questo percorso con un’esportazione recente, usa l’[esempio aggiornato](/docs/examples/preservation.mjs).

### Rilettura e conflitti

La stessa richiesta dello stesso operatore restituisce la voce già registrata. Dopo `409 preservation_changed` rileggi la scheda e la copertura. Un versamento in corso resta legato all’accordo iniziale anche dopo un cambio di fornitore. I due ambienti sono separati. In prova usa documenti fittizi.

## Esportare e controllare

Possono leggere il [registro](/docs/it/api/operations/list-preservation-records/) il titolare, un amministratore, il commercialista o una chiave aziendale abilitata diversa da una chiave agente. Alla chiave servono `exports:read`, `invoices:read` e `received_invoices:read`. La chiave consente solo la lettura delle prove. Salva separatamente, in un luogo affidabile, il numero dell’ultima voce e `root_sha256`. Segui i cursori dalla voce più recente fino alla fine. Ricontrolla l’ultima impronta dopo l’esportazione.

Scarica [preservation.mjs](/docs/examples/preservation.mjs) per Node.js 22 o successivo. In una cartella privata imposta `OF_API_KEY` da un gestore di segreti, `OF_COMPANY` e `OF_MODE`. Solo `export` usa la rete. Il programma crea un nuovo file senza sovrascrivere quelli esistenti, con un limite di 64 MiB. Per registri più grandi usa direttamente l’API con paginazione.

```sh
node preservation.mjs export journal.json
node preservation.mjs verify journal.json "$JOURNAL_ROOT"
node preservation.mjs verify journal.json "$JOURNAL_ROOT" ./proof
node preservation.mjs reconcile journal.json "$JOURNAL_ROOT" report.json "$REPORT_SHA256"
```

Per il controllo locale facoltativo usa una cartella privata (permessi 0700). Inserisci accordi, prove di invio, rapporti, esiti di errore e pacchetti di distribuzione con il nome `<sha256>.bin`. Per ogni originale recuperato aggiungi `<numero-voce>.original`, per esempio `7.original`. Mantieni i file invariati. Per validare ed estrarre i pacchetti usa gli strumenti approvati dal fornitore. Il confronto delle impronte verifica solo la corrispondenza dei byte.

L’ultimo comando verifica una [chiusura mensile](/docs/it/api/period-exports/) e confronta gli originali emessi e ricevuti fino alla data di chiusura con il registro aggiornato. Conta riscontri assenti, versamenti in attesa, casi da rivedere, rapporti e recuperi. Lo [storico importato](/docs/it/api/history/) resta un inventario separato. Chiarisci ogni mancanza, formato escluso o contestazione e prova un recupero indipendente prima di dismettere il vecchio canale o cambiare fornitore.
