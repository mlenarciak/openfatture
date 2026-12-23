---
title: Fatture e ricevute live via SdICoop
description: Verifica le condizioni di attivazione, riconcilia gli invii, scarica le ricevute firmate e leggi gli XML ricevuti per azienda.
sidebar:
  order: 6
fiscal: true
last_reviewed: 2026-12-23
sources:
  - https://agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10
  - https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html
  - https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.4.pdf
  - https://www.fatturapa.gov.it/it/news/Fatturazione-elettronica-pubblicate-le-nuove-specifiche/
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Specifiche_tecniche_del_formato_FatturaPA_V1.5.pdf
  - https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.5.pdf
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_
---

:::caution[In modalità live puoi trasmettere una fattura reale]
Per le prove usa il [simulatore](/docs/it/api/sandbox/) e le chiavi di test. Questa guida descrive l’API ospitata quando il canale diretto è operativo e il gestore ha attivato la tua azienda. Creare un’azienda, scegliere la modalità live o generare una chiave non basta per attivare il servizio. L’esempio in fondo alla pagina esegue solo letture.
:::

## Verifica della partita IVA personale

Seleziona la tua attività in regime forfettario (RF19) e scegli **Verifica per l’invio reale** nella barra della modalità test. Controlla il profilo reale prima di proseguire. Dove il caricamento non è abilitato puoi salvare un riferimento privato. Quel file identifica il profilo e non vale come richiesta o prova di titolarità.

1. Carica separatamente il fronte e il retro del documento d’identità. Sono ammessi file JPEG, PNG e PDF fino a 5 MB ciascuno.
2. Allega il certificato di attribuzione della partita IVA oppure scegli **Inserisci il numero** e digita le 11 cifre. Il numero deve coincidere con il profilo. Il gestore verificherà la titolarità con una fonte indipendente. Puoi ottenere il certificato nell’[area riservata dell’Agenzia delle Entrate](https://agenziaentrate.gov.it/portale/web/guest/area-riservata) seguendo la [guida ai certificati](https://www1.agenziaentrate.gov.it/web_app_entrate/fisco_a_portata_di_click.html).
3. Leggi l’informativa, conferma la titolarità e scegli **Invia per la verifica**. Puoi ritirare la richiesta in attesa. Se il caricamento si interrompe, scegli **Controlla di nuovo** prima di ricominciare.

La verifica riguarda la titolarità. Per attivare l’invio e la ricezione occorre anche il mandato per il canale diretto. Non inviare immagini o codici in chat o per email.

### Stato e API riservata

Solo la sessione del titolare può usare questi endpoint con attività selezionata e modalità live. Le chiavi API sono escluse. [Leggi lo stato](/docs/it/api/operations/get-vat-review/), [prepara i moduli](/docs/it/api/operations/prepare-vat-review-uploads/) e [invia o ritira la richiesta](/docs/it/api/operations/update-vat-review/). Con `enabled: false` il caricamento è disattivato. I moduli durano dieci minuti e il gestore ha 24 ore dall’inizio del caricamento per esaminare la richiesta. Dopo un errore `409 review_changed` rileggi il profilo e lo stato. Non salvare i moduli o i dati dei documenti nei log.

| Azione | Richiesta | Risultato |
| --- | --- | --- |
| Leggi | `GET /v1/company/vat_review` | `enabled`, versione attuale del profilo, stato e scadenza |
| Prepara | `POST /v1/company/vat_review/uploads` | Moduli vincolati a `front`, `back` e, con `proof=certificate`, `certificate` |
| Invia | `POST /v1/company/vat_review` con l’`id` ricevuto e `action=submit` | `pending` dopo la ricezione di tutti i file |
| Ritira | Stesso endpoint con `action=withdraw` e l’`id` attuale | Annulla la verifica e richiede la cancellazione |

Invia a OpenFatture solo i descrittori dei file. Per ciascuno indica il lato o certificato, il tipo MIME, la dimensione in byte e l’impronta SHA-256 esadecimale in minuscolo. Indica la versione attuale del profilo in `profile_version` e usa `acknowledge: true` solo dopo aver letto l’informativa. Con `proof=manual`, includi `vat_number` come stringa di 11 cifre senza togliere gli zeri iniziali. Ogni attività può avviare sei richieste al giorno, secondo l’ora UTC. Se ricevi HTTP 429, rispetta `Retry-After`.

Per ogni modulo firmato controlla che l’origine coincida con quella configurata. Usa POST multipart senza modificare i campi e aggiungi il file per ultimo con un nome generico. Escludi cookie, credenziali e intestazioni di OpenFatture. Rifiuta i reindirizzamenti. Quando `can_withdraw` è vero, puoi scartare i file anche dopo una modifica del profilo. Se il caricamento si interrompe, rileggi lo stato e ritira la richiesta incompleta prima di ricominciare. Se la richiesta è scaduta, è stata respinta o i dati sono cambiati, ripresenta i documenti. Dopo l’approvazione occorre attivare il canale separatamente.

## Dalla modalità test alla prima fattura reale

Il titolare può procedere quando il gestore ha attivato il canale diretto per la partita IVA. Qui trovi i passaggi per l’attività personale RF19. Per una S.r.l. o S.r.l.s. abilitata consulta la [guida alle società](/docs/it/guides/srl/) per sezionali, acconti, regimi aggiuntivi e rettifiche.

1. Se gestisci più attività, seleziona quella da cui fatturare. Dopo l’attivazione, **Inizio** mostra il riepilogo dell’anno e le ultime fatture. Nella barra **Invio SdI attivo** controlla intestatario e partita IVA. A ogni accesso l’app ricontrolla le autorizzazioni.
2. Verifica anno, serie e prossimo numero rispetto all’ultima fattura emessa, anche se usavi un altro servizio. Se ci sono dubbi fermati prima della numerazione. Crea il cliente e la bozza reale per un’operazione effettiva. Clienti, numeri e documenti di prova rimangono separati.
3. Per una fattura ordinaria `TD01` controlla anteprima, importi e recapito del cliente. Scegli **Finalizza…**, poi **Assegna il numero** dopo la verifica. Il numero è reale. Il documento è ancora da trasmettere.
4. Scegli **Controlla e invia…**. Ricontrolla emittente, cliente, recapito, numero, data e importo. Solo **Invia allo SdI** avvia la trasmissione. Quando compare **In invio**, puoi scegliere **Vai all’elenco fatture** o chiudere il browser. OpenFatture prosegue l’invio e riceve le notifiche in background.

## L’attività dopo l’attivazione

Ritrovi l’attività con **Invio SdI attivo** anche al prossimo accesso. I dati di prova restano separati. **Profilo** permette di aggiornare le impostazioni delle nuove fatture. I dati identificativi verificati restano bloccati. **Catalogo** raccoglie le voci da riutilizzare e **Clienti** i destinatari. Puoi gestire gli accessi in **Persone** e le chiavi in **Sviluppatori**. **Studio** mostra i riepiloghi delle attività abilitate a cui hai accesso.

## Seguire l’esito di un invio

**In attesa di esito** indica che lo SdI ha ricevuto il file. La consegna al cliente è ancora da confermare. L’elenco **Fatture** si aggiorna mentre ci sono invii in corso nella pagina visibile e ricontrolla lo stato quando torni. Puoi anche scegliere **Aggiorna** oppure **Filtra fatture** per cercare per data o stato. Apri la fattura per consultare i tentativi e l’eventuale notifica di consegna, mancata consegna o scarto.

Se il profilo cambia, torna alla verifica. Se manca la risposta, riapri la stessa fattura e fai controllare l’esito prima di riprovare. Evita un secondo invio o un caricamento manuale dello stesso XML.

## Verificare un invio fermo o con esito incerto

In **Fatture → Da verificare** controlla il file, l’identificativo SdI, il tentativo e il tempo trascorso. La coda include scarti, rifiuti del canale, dati in conflitto ed esiti incerti. Un invio in sospeso compare dopo 30 minuti dall’orario programmato o dall’inizio della fase corrente. Per un file preso in carico dallo SdI la soglia è di cinque giorni in attesa dell’esito. Sono promemoria operativi. Il ritardo da solo non dimostra un errore.

1. Con il permesso di lettura delle fatture consulta `GET /v1/transmission_exceptions`. Filtra per `invoice=inv_…` o `reason=unknown_outcome`. Segui `next_cursor` anche se la pagina è vuota. La ricerca comprende anche le fatture precedenti all’introduzione della coda.
2. Apri `GET /v1/transmission_exceptions/{id}` e confronta `attempt_state` con `invoice_status` e `fiscal_issuance`. Consulta lo storico degli invii della fattura per i tentativi precedenti o i dati in conflitto. Per un tentativo diretto con `receipt_link_available: true` puoi richiedere la ricevuta con autenticazione su `/v1/invoices/{invoice}/transmissions/{attempt}/files/receipt`.
3. Scegli **Prendi in carico** oppure invia `POST /v1/transmission_exceptions/{id}/acknowledge` con entrambe le versioni appena lette, per esempio `{"invoice_version":4,"attempt_version":2}`. Servono `transmissions:write` e la lettura delle fatture. Lo stesso soggetto può ripetere la richiesta a dati invariati. In caso di `409` rileggi i dati prima di procedere.
4. Un caso in carico rimane nella coda. La presa in carico lascia invariati il tentativo, gli avvisi e lo stato fiscale. Una ricevuta tardiva può chiudere il caso o richiedere una nuova verifica. Il collegamento precedente mostra ancora il tentativo e l’ultima presa in carico. Nei [webhook](/docs/it/api/webhooks/) seleziona `transmission_exception.acknowledged` e i singoli eventi di esito `invoice.*`.

In caso di trasmissione incerta, verifica l’identificativo originale e la ricevuta prima di procedere. Né la presa in carico né la riconsegna del webhook inviano di nuovo la fattura.

## Avvisa il cliente dopo una mancata consegna

Con una notifica MC la fattura emessa è disponibile nell’area riservata del cliente. Avvisalo tempestivamente con un canale diverso dallo SdI. Puoi accompagnare l’avviso con una copia della fattura. Consulta le [istruzioni dell’Agenzia delle Entrate per il mancato recapito](https://agenziaentrate.gov.it/portale/documents/20143/4838631/Schema-provvedimento-FE_testo%2Bcoordinato-def.pdf/f4d6c274-8719-aaa2-64b9-75b324f0111a#page=4). Conserva la prova dell’avviso. Evita un nuovo invio della fattura allo SdI.

Nell’elenco delle anomalie di invio, `customer_notice` indica un avviso ancora da documentare. La presa in carico assegna il lavoro. Preparare una [copia di cortesia](/docs/it/api/communications/) lascia il caso aperto. Dopo aver avvisato il cliente, registra l’avviso sul tentativo corretto.

Nella fattura apri **Avviso al cliente dopo la mancata consegna**. Controlla il tentativo e l’identificativo SdI, scegli il canale e la data, poi seleziona la prova conservata da te. Il browser calcola l’impronta SHA‑256 sul dispositivo e invia solo l’impronta insieme alla dichiarazione. Conferma l’avviso dopo averlo dato. Per correggere una registrazione errata, scegli il motivo e ritira la dichiarazione. Lo storico conserva entrambe le voci e il caso si riapre. In caso di interruzione, ricarica lo storico prima di riprovare.

1. Con `invoices:read` e `communications:read`, [leggi la cronologia](/docs/it/api/operations/list-customer-notices/) con `GET /v1/invoices/{id}/transmissions/{attempt}/customer_notices`. Usa il numero del tentativo. Verifica `sdi_id`, data di messa a disposizione, azienda, fattura e modalità. Le voci più recenti compaiono per prime. Segui tutti i cursori.
2. Con `invoices:read`, `communications:write` e `transmissions:write`, [invia una POST allo stesso percorso](/docs/it/api/operations/record-customer-notice/) solo se `status` vale `needed`. Copia `version`, `previous_sha256` e `review_sha256` dall’intestazione aggiornata. Usa una data compresa tra la messa a disposizione e oggi, nell’ora di Roma. Sostituisci entrambe le impronte di esempio. L’impronta della prova riguarda l’avviso conservato privatamente. La fattura e la notifica dello SdI da sole non dimostrano che il cliente sia stato avvisato.

```json
{
  "action": "record",
  "method": "pec",
  "notified_on": "2026-12-07",
  "availability_explained": true,
  "evidence_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "version": 0,
  "previous_sha256": null,
  "review_sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "reason": null
}
```

3. La prima registrazione restituisce 201. La ripetizione identica dello stesso autore nella stessa posizione restituisce 200. In caso di 409 rileggi la cronologia prima di decidere. La registrazione chiude il controllo dell’avviso e lascia invariato `not_delivered` sulla fattura e nel prospetto mensile. `reported` è una dichiarazione di chi ha registrato il contatto. OpenFatture non spedisce messaggi e non verifica il recapito.
4. Per correggere un errore, rileggi l’intestazione aggiornata. Imposta `action` a `withdraw`, `method`, `notified_on` ed `evidence_sha256` a `null`, `availability_explained` a `false` e `reason` a `wrong_recipient`, `not_reached` o `incorrect_record`. Il controllo si riapre e la dichiarazione precedente resta nella cronologia. Se `status` vale `unavailable`, verifica la ricevuta con il gestore prima di procedere. Una notifica in conflitto ha sempre la precedenza.

## Prima del primo invio

Chiedi al gestore di verificare azienda, partita IVA, codice fiscale e mandato. Controlla l’ID `cmp_…` e il profilo live selezionati. Il gestore del canale figura come trasmittente. La tua azienda resta il cedente o prestatore. Sulle fatture attive usa i dati di recapito **del cliente**. L’[indirizzo per ricevere](/docs/it/guides/self-hosting-and-sdi/) le fatture della tua azienda ha una funzione distinta.

Usa una [chiave aziendale](/docs/it/api/keys/) per ogni attività. La chiave indica già azienda e modalità. Per una sessione interattiva specifica `OpenFatture-Company` e `OpenFatture-Mode: live`. Gli esercizi nella dashboard si svolgono in modalità test.

| Attività | Permesso minimo per la chiave aziendale |
| --- | --- |
| Preparare una bozza | `invoices:write` |
| Numerare una bozza | `invoices:issue` |
| Trasmettere una fattura già approvata e finalizzata | `invoices:send` |
| Leggere un tentativo e scaricare il file trasmesso o la ricevuta | `invoices:read` |
| Leggere i file ricevuti | `received_invoices:read` |

Una chiave di solo invio non può leggere le fatture. Una chiave agente non può autorizzare autonomamente l’invio live. I profili di sola lettura predefiniti escludono le fatture passive. Prima dell’attivazione controlla i permessi di dipendenti e integrazioni.

## Quale schema si applica dall’11 gennaio 2027?

L’[aggiornamento del 20 novembre](https://www.fatturapa.gov.it/it/news/Fatturazione-elettronica-pubblicate-le-nuove-specifiche/) mantiene la compatibilità con i file precedenti. Conserva `versione="FPR12"` per i file ordinari B2B e `versione="FPA12"` per quelli destinati alla PA. Entrambi mantengono lo spazio dei nomi `/fatture/v1.2`. Per scegliere le regole conta il **giorno di ricezione dello SdI nel fuso Europe/Rome**. Una fattura di dicembre inviata l’11 gennaio segue i controlli di gennaio.

| Ricezione SdI | Regole del formato | SdI | Controlli | XML ordinario | XML semplificato |
| --- | --- | --- | --- | --- | --- |
| Fino al 10 gennaio 2027 | 1.4 | 1.8.4 | 2.0 | 1.2.3 | 1.0.2 |
| Dall’11 gennaio 2027 | [1.5](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Specifiche_tecniche_del_formato_FatturaPA_V1.5.pdf) | [1.8.5](https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.5.pdf) | [2.1](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf) | 1.2.4 | 1.0.3 |

Le persone fisiche in regime forfettario continuano a usare **RF19**. Il nuovo codice **RF21** è riservato agli enti del Terzo settore che applicano il regime previsto dall’articolo 86 del D.Lgs. 117/2017. OpenFatture può validare questi XML. Il profilo RF19 mantiene il proprio codice. La [tabella dei regimi fiscali](/docs/it/reference/codes/regime-fiscale/) mostra i nuovi riferimenti di RF13 e RF19.

Per provare un file senza inviarlo, chiama [POST /v1/fatturapa/validate](/docs/it/api/operations/validate-fatturapa/) con lo stesso `xml`, `adapter: "sdi-direct"` e prima `send_date: "2027-01-10"`, poi `send_date: "2027-01-11"`. Confronta `rule_set`, `schemas[]` e `issues[]`. Un XML RF19 valido può superare entrambe le prove. RF21 non supera il primo schema e restituisce `00200`. Se la finestra di consegna comprende il cambio di versione, il file deve superare tutti gli schemi applicabili.

Il canale live tratta XML ordinari B2B. Per gli XML destinati alla PA (`FPA12`) e quelli semplificati (`FSM10`) è disponibile la validazione del file. Il sistema registra l’istante di arrivo delle fatture passive e mantiene la stessa data di verifica anche se le rielabora più avanti. Per il processo B2B e il controllo `00460` consulta le [specifiche dell’Agenzia delle Entrate](https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_).

## Trasmettere e seguire una fattura

1. [Valida e finalizza](/docs/it/api/invoices/) dopo aver verificato versione, importo e azienda. Scegli l’invio diretto **prima** di scaricare l’XML canonico live. L’esportazione manuale impedisce di accodare lo stesso file dall’API.
2. Solo dopo l’autorizzazione dell’azienda, chiama [POST /v1/invoices/{id}/send](/docs/it/api/operations/send-invoice/) con `{}` per una fattura finalizzata. Se conosci la versione includi `If-Match`. Usa `expected_total` per controllare l’importo. Su una bozza `finalize: true` richiede anche `invoices:issue`. In modalità live ometti sempre `test_scenario`.
3. Conserva ID della fattura, numero del tentativo e `Request-Id`. Una risposta `200` con `submitting` indica che la richiesta è in coda. Interroga [GET /v1/invoices/{id}/transmissions](/docs/it/api/operations/list-invoice-transmissions/) a intervalli crescenti. Conserva `sdi_id` come stringa.
4. Se la risposta tarda, rileggi fattura e tentativi. Usa un riferimento gestionale univoco. La chiave di idempotenza non rende equivalenti due fatture create separatamente. Non inviare lo stesso file su un secondo canale per risolvere un dubbio.

| Stato osservato | Azione |
| --- | --- |
| `queued`, `submitting` o `submitted` | Attendi l’esito. L’identificativo restituito subito dallo SdI non conferma la consegna. |
| `reconciling` o `sdi.operator_alarm: true` | Sospendi i tentativi automatici. Lo SdI potrebbe avere ricevuto il file. Una ricevuta autenticata può risolvere il caso anche se la risposta HTTP si è persa. Segnala al gestore gli ID della richiesta, della fattura e del tentativo. |
| `delivered` · RC | Salva il file originale e la ricevuta di consegna firmata. |
| `not_delivered` · MC | Annota la data di messa a disposizione, informa il cliente ed evita un secondo invio. |
| `rejected` · NS | Leggi tutti gli errori. [Correggi la stessa fattura](/docs/it/guides/invoice-lifecycle/) e controllala prima di un nuovo tentativo. |
| `transmission_failed` | Controlla `issues`, `provider_state` e l’eventuale allarme. Risolvi la causa e verifica se puoi riprovare. |

Consulta la [guida dell’Agenzia delle Entrate sui controlli e sul recapito](https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html). I file scaricabili da OpenFatture non sostituiscono la conservazione a norma.

## Scaricare il file effettivamente inviato o la ricevuta

Apri **Tempi e prove del tentativo** per l’invio interessato. Se il primo XML è stato scartato, scarica separatamente **Scarica XML rifiutato** per quel tentativo e **Scarica XML trasmesso** per la versione successiva con RC o MC. Ogni notifica resta accanto al proprio file. Questi collegamenti leggono l’archivio e non eseguono l’esportazione canonica che può vincolare un numero.

La risposta di `GET /v1/invoices/{id}/transmissions` include `evidence` per tentativo. Distingue l’avvio della trasmissione (`dispatch_started_at`), la presa in carico da parte di un fornitore (`provider_accepted_at`), l’osservazione della conferma SdI (`sdi_acknowledged_at`) e la ricezione dell’esito (`outcome_observed_at`). Un valore `null` indica un orario non osservato o non registrato. Succede anche per tentativi precedenti o quando l’esito arriva prima della risposta sincrona. Per la consegna o la messa a disposizione leggi separatamente `delivered_at` o `available_at`.

`evidence.files` descrive la coppia disponibile per il controllo in produzione. Per ogni file confronta nome, tipo, numero di byte e impronta SHA-256. Se la coppia è assente o i dati non coincidono, verifica il tentativo prima di usare i file. Il servizio controlla la disponibilità dell’oggetto al momento della richiesta del link.

Dopo una RC, MC o NS verificata usa [GET /v1/invoices/{id}/transmissions/{attempt}/files/{kind}](/docs/it/api/operations/download-transmission-file/). Indica il numero del tentativo. Scegli `invoice` per il file trasmesso o `receipt` per l’esito firmato. Il campo `artifact` vale `rejected` per una fattura scartata. L’XML preparato per lo SdI può differire dall’esportazione canonica nei dati del trasmittente.

La risposta contiene un `url` privato valido cinque minuti e l’impronta `sha256`. Scarica con una GET separata senza credenziali. Evita di salvare nei log il link o il contenuto. A scadenza chiedi un nuovo link. Prima dell’importazione verifica l’impronta. In attesa dell’esito verificato la richiesta può restituire `404`.

## Fatture ricevute e notifiche nell’app

Con **Invio SdI attivo** scegli **Fatture ricevute**. L’elenco mostra i file recapitati alla tua partita IVA dal più recente, con l’ID SdI e l’ora italiana di ricezione. **Aggiorna** torna ai file più recenti. Apri **Impronta SHA-256** per confrontarla con quella del file salvato. **Scarica XML** recupera il file originale del fornitore. Se l’elenco è vuoto, controlla anche se risulta ancora registrato il recapito precedente.

Per una notifica relativa a una fattura inviata, apri **Fatture**, scegli il documento e individua il tentativo di trasmissione. **Scarica notifica SdI** compare dopo una consegna, una mancata consegna o uno scarto con notifica firmata corrispondente. Scarica la notifica di quel tentativo senza emettere o inviare di nuovo la fattura.

Prima di ogni download l’app verifica il titolare e l’attività selezionata. Se cambiano le autorizzazioni, ricontrolla l’attività e accedi di nuovo. Custodisci i file scaricati in un luogo riservato.

## Controllare dove arrivano le fatture dei fornitori

In **Fatture ricevute → Dove arrivano le fatture dei fornitori** controlla i dati del canale. Nell’area di lavoro attiva il titolare può scegliere l’esito e la data, selezionare la prova (fino a 10 MiB) e salvare l’impronta. Il file viene letto solo sul dispositivo. **Controlli precedenti sul portale** mostra chi ha registrato la verifica e quando.

Controlla il [canale di ricezione](/docs/it/api/operations/retrieve-receiving-route/) prima di cambiare fornitore. In sessione indica azienda e modalità. Per un’integrazione usa una chiave operativa con permessi espliciti `company:read` e `received_invoices:read`, senza profilo agente. Tratta la risposta come riservata.

1. Confronta `profile_vat_number` con la partita IVA del cessionario. La modalità test risponde `simulation` e non espone verifiche, prove o codici di produzione.
2. In produzione, `ready` indica che la partita IVA è verificata e abilitata e il canale è configurato. Controlla `effective_vat_number`, `recipient_code`, `verified_at`, `activated_at` (attivazione o ultima riattivazione) e `activation_evidence_recorded`. Il codice identifica un canale condiviso. Questi dati non provano la consegna, la continuità del servizio o la registrazione sul portale.
3. Controlla separatamente l’indirizzo della stessa partita IVA in **Fatture e Corrispettivi**. Se c’è un indirizzo registrato, lo SdI lo usa per il recapito. Consulta le [regole tecniche di recapito dell’Agenzia](https://agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10#page=27). Durante il passaggio continua a controllare le fatture e le ricevute anche sul canale precedente.

Un titolare diretto in sessione di produzione può [annotare la verifica](/docs/it/api/operations/record-receiving-registration/). Usa `registered` solo se il codice coincide, `elsewhere` se compare un altro indirizzo e `none` in assenza di registrazione. Riporta sempre il codice atteso da OpenFatture e il `route_token` corrente. Invia `portal_reviewed: true`, partita IVA, data del controllo secondo l’ora di Roma e impronta SHA-256 in minuscolo della prova conservata in locale. Non inviare il file, l’indirizzo dell’altro fornitore o le credenziali del portale. L’annotazione lascia invariati la registrazione e l’instradamento dei documenti.

`unknown` indica che non ci sono ancora verifiche annotate. `stale` richiede un nuovo controllo, per esempio dopo una sospensione e riattivazione. Titolari e amministratori possono [consultare lo storico](/docs/it/api/operations/list-receiving-registrations/). Se perdi la risposta, ripeti l’ultima richiesta identica. Con `409 receiving_route_changed`, rileggi il canale e confronta l’ultima verifica prima di annotarne un’altra.

## Leggere le fatture passive senza modificare i dati

Il gestore deve verificare il codice destinatario B2B di sette caratteri assegnato al canale. OpenFatture verifica che i metadati della consegna riportino quel codice e che la partita IVA del cessionario corrisponda a una sola azienda verificata. I file relativi ad acquirenti sconosciuti, i dati discordanti e i formati non gestiti restano in attesa di verifica senza apparire negli elenchi aziendali. Il flusso supporta XML ordinari FPR12. Sono esclusi P7M, ZIP, fatture semplificate ed esiti specifici della PA.

Usa [GET /v1/received_invoices](/docs/it/api/operations/list-received-invoices/) e [GET /v1/received_invoices/{id}/xml](/docs/it/api/operations/download-received-invoice/). Ogni `rin_…` identifica un file, che può contenere più corpi fattura. Elimina i duplicati per azienda e ID file. Segui `next_cursor` mantenendo azienda e modalità. Rileggi le pagine recenti per compensare i tempi di aggiornamento dell’indice.

Questo esempio Node.js verifica il primo file di una pagina. Imposta sul server `OPENFATTURE_READ_KEY` con il solo permesso `received_invoices:read`. Se la pagina è vuota il programma termina senza stampare nulla.

```js
import { createHash } from 'node:crypto';

const token = process.env.OPENFATTURE_READ_KEY;
if (!token?.startsWith('of_live_')) throw Error('Expected a live read key');

async function read(path) {
  const response = await fetch('https://api.openfatture.com/v1/' + path, {
    headers: {
      Authorization: 'Bearer ' + token,
      'OpenFatture-Version': '2026-12-01',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error('HTTP ' + response.status +
    ' · ' + response.headers.get('request-id'));
  return response.json();
}

const page = await read('received_invoices?limit=10');
const file = page.data[0];
if (file) {
  if (file.livemode !== true) throw Error('Mode mismatch');
  const link = await read('received_invoices/' + encodeURIComponent(file.id) + '/xml');
  const url = new URL(link.url);
  if (link.artifact !== 'received' || url.protocol !== 'https:' ||
      url.username || url.password || link.sha256 !== file.sha256) {
    throw Error('Unexpected artifact');
  }
  const download = await fetch(url, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(20000),
  });
  if (!download.ok) throw Error('Download failed');
  const bytes = Buffer.from(await download.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
    throw Error('Integrity check failed');
  }
  console.log({ verified: true, bytes: bytes.length });
}
```

## Risolvere gli errori

| Risposta | Controllo |
| --- | --- |
| `403 live_credentials_required` o `403 live_mode_not_activated` | Verifica la modalità della chiave, l’azienda selezionata e l’attivazione. |
| `409 live_transmission_unavailable` | Il gestore deve verificare l’identità e il collegamento al canale diretto. |
| `409 invoice_exported` | Controlla lo storico dell’invio manuale prima di procedere. |
| `409 transmission_in_progress` o `409 transmission_awaiting_operator` | Leggi il tentativo e attendi la riconciliazione. Evita di creare una fattura sostitutiva per aggirare il blocco. |
| `410 artifact_unavailable` | Comunica al gestore il riferimento al file. |

Per controllare metadati e singoli corpi, simulare una consegna o approvare un acquisto vedi [Controlla le fatture ricevute](/docs/it/api/purchases/).
