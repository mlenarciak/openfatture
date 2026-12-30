---
title: Dalla bozza alla consegna
description: Leggi la cronologia della fattura, simula uno scarto, correggi una bozza numerata e scegli quando annullare.
sidebar:
  order: 4
fiscal: true
last_reviewed: 2026-12-15
sources:
  - https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html
---
In **Fatture** scegli una fattura dell’attività corrente. Se non la trovi, controlla il periodo, il filtro per stato, le pagine successive e l’attività selezionata in **Inizio**. Per creare un esempio puoi iniziare dalla [prima fattura forfettaria](/docs/it/guides/forfettario/).

:::note[Modalità test]
Tutti gli esiti qui descritti sono simulati. Il programma riproduce le fasi dello scambio, senza emettere una fattura fiscale, inviare un’email al cliente o registrare un pagamento. Per il funzionamento del canale reale consulta la [guida dell’Agenzia delle Entrate](https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html).
:::

Prima di usare la produzione, [verifica la conservazione per ogni partita IVA](/docs/it/guides/conservazione/). La guida spiega come aderire al servizio gratuito dell’Agenzia delle Entrate e controllare il pregresso.

## Prima dell’invio

**Salva la bozza** conserva i dati senza assegnare un numero. L’anteprima calcola le voci e il totale. **Controlla il file** verifica l’XML con un numero provvisorio. Dopo una modifica, ripeti il controllo. Se il profilo o il cliente sono cambiati, confronta l’anteprima con l’ultima versione salvata.

Scegli **Finalizza…** e controlla i dati prima della conferma. Con **Finalizza senza inviare** il documento riceve il numero della serie e dell’anno, la data e un XML scaricabile. La prima serie è `FV`. In assenza di una data fissa, alla finalizzazione si usa il giorno corrente in Italia. Puoi riaprire un documento finalizzato ancora da inviare e conservarne il numero.

## Interpreta lo stato

| Stato | Cosa puoi fare |
| --- | --- |
| Bozza · `draft` | Modifica, controlla e salva. Una bozza riaperta può avere già un numero. |
| Finalizzata · `finalized` | Scarica l’XML, avvia la prova o riapri per correggere. |
| In invio · `submitting` | Il tentativo è in coda, in corso o in verifica. Attendi prima di agire. |
| In attesa · `submitted` | Il simulatore ha preso in carico il file. Manca l’esito. |
| Consegnata · `delivered` | Ricevuta `RC`. La prova di consegna è conclusa. Per un cliente estero controlla il messaggio specifico sul recapito. |
| Mancata consegna · `not_delivered` | Ricevuta `MC`. La simulazione considera il documento emesso anche se il recapito non è riuscito. Non reinviare per ottenere una consegna. |
| Scartata · `rejected` | Notifica `NS`. Leggi il motivo e correggi la stessa fattura. |
| Invio non riuscito · `transmission_failed` | Controlla se è richiesto un intervento. Se disponibile, correggi il file o riprova dopo la risoluzione del problema. |
| Annullata · `voided` | Il documento resta visibile senza numero. Non può essere modificato o inviato. |

Il campo API `fiscal_issuance` indica `pending` durante l’attesa, `issued` dopo RC o MC e `not_issued` negli altri casi del normale flusso di prova. Per i dettagli tecnici leggi la [guida all’invio via API](/docs/it/api/invoices/).

## Prova una risposta differita

1. Prima di **Invia la prova**, scegli **Risposta differita**. Il simulatore prevede una consegna tra due ore.
2. Quando la fattura è in attesa (`submitted`), puoi chiuderla e riaprirla da **Fatture**. Nella sezione **In attesa di una notifica** scegli **Consegnata**, **Mancata consegna** o **Scartata**. La terza opzione simula lo scarto `00305`.
3. Premi **Simula la notifica** una sola volta e attendi l’aggiornamento. Per esempio, con **Mancata consegna** la cronologia mostra l’esito MC sullo stesso tentativo. Lo scenario richiesto all’invio resta visibile per confronto.

Il comando compare solo per chi può inviare e solo mentre il simulatore attende un esito. Se l’esito previsto arriva prima, rileggi la cronologia. Per scegliere altri codici o ritardi consulta la [guida al simulatore](/docs/it/api/sandbox/).

## Correggi uno scarto

1. Apri la cronologia e leggi codice, descrizione ed eventuale suggerimento della notifica. Se la pagina segnala un intervento dell’operatore, fermati e conserva l’identificativo della richiesta.
2. Scegli **Correggi e reinvia**. La fattura torna in bozza con numero e data. Viene creata una nuova revisione dello stesso documento.
3. Correggi il dato indicato, controlla il nuovo totale e il file e conferma l’invio simulato. Ogni invio crea un tentativo distinto. Il tentativo precedente resta nella cronologia.
4. Se chiudi la pagina durante l’attesa, riaprila da **Fatture** e controlla lo stato prima di riprovare. Non creare una seconda fattura per recuperare una risposta persa.

Usa la [guida agli scarti SdI](/docs/it/reference/scarti/) per trovare il campo indicato e capire quali controlli sono disponibili prima dell’invio.

## Eliminare, riaprire o annullare

| Situazione | Azione ed effetto |
| --- | --- |
| Bozza salvata senza numero | **Elimina la bozza** la rimuove definitivamente dopo conferma. Prima salva o risolvi le modifiche in corso. |
| Documento numerato da correggere, mai inviato | [Riapri](/docs/it/api/operations/reopen-invoice/) per mantenere il numero. Alla nuova finalizzazione il programma genera un altro file. |
| Ultimo numero della serie e dell’anno, mai inviato | **Annulla la fattura** libera il numero per la prossima finalizzazione. Funziona anche con una bozza riaperta che conserva quel numero. |
| È stato assegnato un numero successivo | L’annullamento viene rifiutato con `void_not_highest`. Riapri se occorre una correzione. |
| Almeno un tentativo di invio | L’annullamento è bloccato anche dopo uno scarto. Correggi secondo l’esito. |

I comandi dipendono da ruolo, modalità e stato. In modalità live il primo download dell’XML ha vincoli ulteriori e impedisce di liberare il numero. Puoi scaricare il PDF di cortesia senza vincolare il numero. Per una fattura già consegnata, **Usa come modello** crea un nuovo documento indipendente. Non rettifica quello precedente. Le note di credito collegate non sono disponibili in questo percorso.

## Dove finiscono gli importi

Il riepilogo annuale somma i documenti numerati, inclusi quelli scartati o con invio fallito. Le bozze, anche riaperte, e le fatture annullate restano fuori dagli importi. Se vedi un riepilogo parziale, confronta le singole pagine dell’elenco. Lo stato di consegna e il totale non dicono se il cliente ha pagato.
