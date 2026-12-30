---
title: Collegare un conservatore via API
description: Prepara un originale senza ritrasmetterlo allo SdI, riconcilia gli esiti e verifica il recupero. Esempi per Openapi.com e servizi a pacchetti.
sidebar:
  order: 4.96
fiscal: true
last_reviewed: 2026-12-30
sources:
  - https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/knowledgebases2/FattElettr_UIKIT/attach/ConservaFattura/Accordo_servizio_Conservazione_2023.pdf
  - https://www.agid.gov.it/sites/agid/files/2024-06/Linee_guida_sul_documento_informatico.pdf
  - https://console.openapi.com/it/apis/sdi/documentation
  - https://www.infocert.it/pdf/conservazione/Allegato-Tecnico-LegalDoc.pdf
---

**Se usi il servizio gratuito dell’[Agenzia delle Entrate](/docs/it/guides/conservazione/), parti dal portale.** L’adesione e il controllo del transito SdI restano lì. Non occorre consegnare gli stessi file a un secondo servizio per usare il [registro di OpenFatture](/docs/it/api/preservation/).

Per un conservatore esterno, esegui il connettore nella tua infrastruttura. L’API restituisce una decisione di sola lettura. L’[esempio per Node.js 22+](/docs/examples/preservation-handoff.mjs) prepara un file locale. L’app e l’esempio si fermano prima di contattare il conservatore. Non modificano il recapito, non iscrivono l’azienda e non emettono fatture.

## Prova in cinque passaggi

1. In **Test** usa un’azienda con partita IVA fittizia. In **Profilo → Registro di conservazione**, come titolare, registra un accordo fittizio di tipo **Conservatore esterno** valido oggi, per entrambi i cicli. Scegli un file di prova e un codice interno, per esempio `demo-01`.
2. [Simula una fattura ricevuta](/docs/it/api/purchases/) con metadati generati. Usa il suo ID `rin_…`. Una vendita simulata non ha il file fiscale di un invio reale. Per provare il ciclo attivo puoi usare un [originale storico fittizio riconciliato](/docs/it/api/history/).
3. In **Sviluppatori** crea una [chiave aziendale di test](/docs/it/api/keys/) dedicata con `exports:read`, `invoices:read` e `received_invoices:read`. Servono tutti e tre e danno accesso a dati contabili. Tieni la chiave sul server. L’esempio non usa privilegi di invio, gestione o scrittura. Usa una credenziale diversa per creare dati di prova.
4. Scarica [preservation-handoff.mjs](/docs/examples/preservation-handoff.mjs). Imposta `OF_API_KEY` tramite il gestore dei segreti, `OF_MODE=test`, `OF_COMPANY`, `OF_PROVIDER_REFERENCE` e `OF_AGREEMENT_SHA256`. Per gli ultimi due usa il codice concordato e l’impronta SHA-256 esadecimale dell’accordo verificato in modo indipendente. In `SOURCE` indica l’ID del file.
5. Su un sistema POSIX crea una cartella privata. Per ogni originale scegli **un solo** formato.

```sh
mkdir -m 700 pratiche
node preservation-handoff.mjs inspect "$SOURCE"
node preservation-handoff.mjs prepare "$SOURCE" generic pratiche
```

Il comando `inspect` mostra l’azione proposta. `prepare` verifica azienda, ambiente, accordo, nome del file, dimensione e impronta, poi ripete la lettura prima di scrivere. Produce `pratiche/<deduplication_key>.json` con permessi `0600`, senza sovrascrivere. Il risultato `prepared: true` con `submitted: false` indica soltanto la preparazione locale. Proteggi la cartella come gli originali, escludila da Git e dai log, limita accessi e durata delle copie di lavoro.

## Leggere la decisione

[GET /v1/preservation/items/{id}/handoff](/docs/it/api/operations/retrieve-preservation-handoff/) accetta l’ID di un’emessa `inv_`, di una ricevuta `rin_` o di un’importazione `imp_` riconciliata e corrente con un solo documento. Invia `OpenFatture-Company`, `OpenFatture-Mode` e `OpenFatture-Version: 2026-12-01` insieme all’autenticazione. Le chiavi agente sono escluse.

| `next_action` | Cosa fare |
| --- | --- |
| `review_agreement` | Verifica l’accordo mancante o la partita IVA cambiata con il titolare. |
| `check_ade` | Consulta l’esito di conservazione sul portale AdE, anche quando la data locale è fuori copertura. |
| `manage_in_house` | Segui la procedura interna documentata. |
| `review_coverage` | Verifica ciclo, date, pregresso e validità attuale dell’accordo esterno. |
| `review_existing` | Esiste già un’osservazione sul file. Ricostruisci l’esito anche dopo un rifiuto, una contestazione o un cambio di fornitore. |
| `review_original` | Serve una verifica manuale del file. Può mancare la coppia invio e ricevuta confermata, il metadato o un originale XML gestito. |
| `prepare_external` | Puoi preparare il file per il controllo umano. Solo in questo caso `transfer` contiene dati. |

Il campo `coverage` usa la data del documento per emesse e importate e la data di ricezione a Roma per le ricevute. Controlla `date_basis` e la data effettiva richiesta dal contratto. Una bozza o un invio senza esito confermato può restituire `409 preservation_changed`. Rileggi lo stato prima di decidere. Per un originale indisponibile o scaduto, recupera i byte da una copia indipendente e confronta l’impronta.

## Recuperare i byte esatti

Il connettore prepara solo originali con estensione `.xml`. Per una busta firmata `.xml.p7m` o un formato non supportato, conserva il contenitore integro e concorda il percorso con il servizio. Non rinominare il file e non sostituirlo con una copia estratta. Se la data di transito SdI diverge dalla data del documento, mantieni i dati dell’accordo e riconcilia la differenza separatamente.

Prima di condividere il file, riscontra partita IVA del cedente o del cessionario, direzione, identificativo SdI e nome originale su prove indipendenti. Per lo storico, l’ID può provenire da chi ha importato il file. Il solo recapito di una fattura nella propria area non dimostra che l’accordo attuale la copra. In caso di differenze, fermati.

Usa `transfer.download_path` con una GET sullo stesso host API, verificando percorso e ID. `base64` identifica il campo `content_base64` del file ricevuto o dell’importazione all’indice zero. Per un’emessa reale il percorso identifica il tentativo e il suo `fiscal_original`. Evita l’XML di lavoro e la copia PDF.

Con `artifact_link` ricevi un collegamento temporaneo. Per scaricare senza interazione configura `OF_ARCHIVE_ORIGIN` con l’origine HTTPS esatta e verificata separatamente dell’archivio. Scarica senza credenziali API né reindirizzamenti. Tieni il collegamento fuori dai log. In alternativa passa il percorso di un originale privato già scaricato come ultimo argomento di `prepare`. L’esempio gestisce al massimo 32 MiB e mantiene intatti i byte. Un’impronta corrispondente non valida formato, firme, metadati o legittimità del versamento.

## Due modelli di integrazione

### Openapi.com SDI

Per preparare una richiesta di sola importazione, sostituisci `generic` con `openapi-com`. Il file locale include `request.url`, `request.content_type` e `request.body`. La [documentazione SDI del fornitore](https://console.openapi.com/it/apis/sdi/documentation) distingue i percorsi per i file già transitati.

| Ciclo | Percorso POST | Tipo del corpo |
| --- | --- | --- |
| Emesso | `/customer_invoice_imports_legal_storage` | `application/json` |
| Ricevuto | `/supplier_invoice_imports_legal_storage` | `application/ld+json` |

L’esempio usa `invoice` in base64 e la variante `invoice_file_name` e `sdi_id` senza allegare notifiche o metadati. Verifica prima se il contratto richiede `notifications` per l’attivo o `metadata` per il passivo. Non usare i percorsi di **emissione** per un file già inviato. Tieni separate le credenziali dei due servizi. Controlla attivazione, partita IVA, ambiente, costi e condizioni del fornitore. Una risposta `201` con UUID identifica l’importazione. Riconcilia ogni riferimento, inclusi eventuali corpi multipli, e recupera la prova dal servizio anche se ricevi la callback `legal-storage-receipt`.

### Servizi a pacchetti

Con `generic` il file contiene `file.content_base64`, nome e ID SdI. Prepara poi il pacchetto di versamento secondo il contratto. Per esempio, l’[allegato tecnico di LegalDoc](https://www.infocert.it/pdf/conservazione/Allegato-Tecnico-LegalDoc.pdf#page=8) descrive documenti, metadati, controlli e restituzione dell’indice. Concorda classe documentale, formati, canale, firme, gestione degli scarti, rapporto e pacchetto di distribuzione. Il JSON generico è un input per l’adattatore. Nessun servizio terzo è attivato o collaudato da questa guida.

## Prima di passare in produzione

Prova il tuo adattatore con dati fittizi nell’ambiente di prova del fornitore, se disponibile. Concorda come verificare le funzioni che il fornitore offre soltanto in produzione.

| Prova | Risultato da ottenere |
| --- | --- |
| Fattura emessa e fattura ricevuta | Due importazioni distinte nella partita IVA corretta, nessun invio allo SdI. |
| Risposta persa o evento ripetuto | Recuperi il riferimento già assegnato e impedisci un secondo versamento. |
| Rifiuto e successiva correzione | Mantieni il primo esito, tracci la correzione e distingui il nuovo tentativo. |
| Esibizione ed esportazione di fine contratto | Recuperi originali, prove e indici, verifichi le firme con gli strumenti previsti e confronti i byte degli originali. |

## Evitare duplicati e chiudere la verifica

- Usa gli [eventi](/docs/it/api/webhooks/) `invoice.delivered`, `invoice.not_delivered`, `received_invoice.created` o `invoice_import.created` per programmare un controllo. Verifica autenticità e contesto, poi rileggi la risorsa. Una consegna di evento può ripetersi.
- Confronta `item_token` e l’intera decisione subito prima dell’eventuale invio esterno. Conserva `deduplication_key` con vincolo di unicità nel tuo sistema. Resta stabile per azienda, ambiente, direzione e impronta anche se cambia l’accordo. La GET non prenota il lavoro. Verifica anche ID SdI, documenti già versati, revisioni e altri canali. Dopo un timeout cerca il riferimento presso il fornitore prima di riprovare.
- Verifica l’autenticità dei riscontri, conserva le prove e prova l’esibizione. Solo un titolare o amministratore con sessione diretta può [registrare le osservazioni](/docs/it/api/preservation/). `preservation_verified` resta `false`. Riconcilia con la [chiusura del periodo](/docs/it/api/period-exports/) e tieni separato lo storico importato.
