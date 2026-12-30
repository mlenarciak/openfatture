---
title: La prima fattura in regime forfettario
description: Prova il percorso RF19 con rivalsa INPS e bollo, controlla il totale e correggi uno scarto simulato.
sidebar:
  order: 3
fiscal: true
last_reviewed: 2026-12-18
sources:
  - https://www.fatturapa.gov.it/it/news/Fatturazione-elettronica-pubblicate-le-nuove-specifiche/
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Specifiche_tecniche_del_formato_FatturaPA_V1.5.pdf
  - https://www1.agenziaentrate.gov.it/web_app_entrate/bollo_fatture_2024.html
  - https://servizi2.inps.it/MessaggiZIP/Messaggio%20numero%207751%20del%2007-05-2012.pdf
  - https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf
  - https://www.gazzettaufficiale.it/eli/gu/2025/06/12/134/sg/pdf#page=24
  - https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html
---
Parti da un compenso di **1.000,00 €** e arriva alla consegna simulata della fattura n. 7. Puoi provare anche uno scarto e correggere la stessa fattura. Per tutta la prova controlla di vedere la dicitura **Test**.

:::caution[Prima di cominciare]
I dati qui sotto servono solo per la [prova locale](/docs/it/api/quickstart/). Avvia `npm run dev:pilot` e apri `http://localhost:5173` senza eseguire gli script di esempio. Usa un server appena avviato per partire senza attività. Non inserire dati reali, non usare gli identificativi di esempio fuori dalla prova e non trasmettere il file. Se hai un invito, segui la [registrazione](/docs/it/guides/registrazione-e-configurazione/) e usa dati di test autorizzati. La demo pubblica `/demo` è un ambiente diverso.
:::

## 1. Imposta il profilo di prova

Se compaiono i testi legali, leggili e decidi se proseguire. Scegli **Partita IVA forfettaria**. Questa prova usa un professionista senza cassa con Gestione separata INPS.

**Dall’11 gennaio 2027** mantieni **RF19** per questo profilo. OpenFatture seleziona automaticamente lo schema XML. Il nuovo codice **RF21** riguarda gli enti del Terzo settore che ne hanno i requisiti. Consulta le [novità per i file XML esistenti](/docs/it/api/sdicoop/).

| Campo | Valore nella prova locale |
| --- | --- |
| Partita IVA e codice fiscale | `24729231993` e `XXXMRA80A01H501D` |
| Nome e cognome | Mario Xx |
| Domicilio fiscale | Via di Prova, 00100 Roma, RM |
| Attività ed email | Professionista, `pilot@example.invalid` |
| Previdenza | Gestione separata INPS, con rivalsa del 4% |
| Bollo | La addebito al cliente |
| Numero della prossima fattura | `7` |
| IBAN facoltativo | `IT11V9752326785511655992497` |

Controlla il riepilogo, in particolare identità e numerazione. Scegli **Crea la mia attività** e poi **Crea la prima fattura**. Se sei già in **Inizio**, verifica l’attività selezionata e apri **Fatture** per creare una fattura.

## 2. Aggiungi un cliente italiano

Scegli **Nuovo cliente** e **Azienda o professionista**. Compila i campi a mano. In un ambiente collegato a VIES incollare una partita IVA nella ricerca può avviare una verifica esterna.

- Ragione sociale **Cliente di prova SRL**, partita IVA `73251871999`.
- Indirizzo **Via Esempio**, CAP `20100`, comune **Milano**, provincia `MI`.
- Seleziona **Con un codice destinatario**, inserisci `RC00000` e scegli **Salva il cliente**.

Verifica il nome sopra le righe. Per le prossime fatture puoi cercarlo per le prime lettere del nome. Per altri casi, come una PEC o un privato con codice fiscale, scegli il tipo di cliente e il canale pertinenti. Il codice destinatario identifica il canale di recapito. La consegna simulata non verifica l’esistenza del canale. Vedi la [guida dell’Agenzia delle Entrate sul recapito](https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html).

## 3. Calcola e salva

Inserisci **Consulenza di prova**, quantità `1`, prezzo unitario `1.000,00`. Lascia il compenso al netto degli importi che il programma aggiunge. Controlla data, modalità di pagamento, eventuale scadenza e IBAN. Su schermi piccoli scegli **Vai all’anteprima**.

| Voce nell’esempio | Importo |
| --- | ---: |
| Compenso, natura `N2.2` | 1.000,00 € |
| Rivalsa sul solo compenso | 40,00 € |
| Rimborso bollo | 2,00 € |
| IVA e ritenuta | 0,00 € |
| **Da pagare** | **1.042,00 €** |

Se conosci già il totale, scegli **Calcola dal totale** dopo aver selezionato il cliente e compilato la descrizione dell’unica riga. Prova `1.042,00`, scegli **Calcola il prezzo** e controlla la ripartizione. Con quantità `1` il prezzo unitario proposto è `1.000,00`. **Usa questo prezzo** cambia solo la riga. Se provi `78,00`, il passaggio al bollo addebitato lascia un intervallo senza soluzioni. Non viene applicato un importo approssimativo.

Apri gli avvisi per leggere quali scelte hanno inciso sui calcoli. Se il totale non torna, controlla il profilo e verifica di non avere inserito una seconda riga per rivalsa o bollo. Scegli **Controlla il file**, aspetta il risultato e poi **Salva la bozza**. Ricaricando la pagina devi ritrovare le righe e il totale. La bozza originale è senza numero. Il controllo tecnico del file non attesta la correttezza fiscale né garantisce l’accettazione da parte dello SdI.

## 4. Prova la consegna o correggi uno scarto

Apri **Finalizza…** e verifica di nuovo destinatario e totale. La finalizzazione assegna il numero. **Finalizza senza inviare** permette di fermarsi prima della simulazione. Per esercitarti scegli uno dei due esiti.

- **Consegnata**. Seleziona l’esito di consegna e **Finalizza e invia la prova**. Attendi che la cronologia riporti la consegna. L’accodamento è solo il primo passaggio.
- **Scartata**. Simula lo scarto, leggi la notifica, scegli **Correggi e reinvia** e modifica la riga di prova. Ricontrolla il file e il totale, poi seleziona la consegna e **Finalizza e invia di nuovo la prova**. Al termine ritrovi il numero 7 e due tentativi nella cronologia.

In **Fatture** scegli **PDF** sulla riga oppure apri il documento e scegli **Scarica PDF**. Puoi scaricare la copia di cortesia anche mentre attendi l’esito. Per una pro forma senza numero salva la bozza e scegli **Scarica pro forma**. I documenti di prova sono contrassegnati su tutte le pagine.

Usa **Scarica il file XML** sul documento finalizzato. Cerca `DOCUMENTO DI PROVA`, `<Numero>7</Numero>` e `<ImportoTotaleDocumento>1042.00</ImportoTotaleDocumento>`. **Stampa riepilogo** produce una vista di cortesia per la prova. Per capire quando si può ancora eliminare una bozza o liberare un numero, consulta il [ciclo della fattura](/docs/it/guides/invoice-lifecycle/).

Prima di usare la produzione, [verifica la conservazione per ogni partita IVA](/docs/it/guides/conservazione/). La guida spiega come aderire al servizio gratuito dell’Agenzia delle Entrate e controllare il pregresso.

## 5. Prepara la prossima fattura

- **Profilo** → **Modifica il profilo** permette a chi ha i permessi di cambiare, per esempio, bollo, rivalsa e IBAN semplice. Salva e ricontrolla le bozze aperte. Le fatture già finalizzate conservano i dati originari.
- **Salva nel listino** conserva descrizione e prezzo unitario. **Inserisci** li copia in una nuova riga. Verifica la quantità. Cambiare il listino non aggiorna le fatture precedenti.
- **Usa come modello** riparte da cliente e righe. Ricontrolla data, pagamento e note. Il nuovo documento non eredita il numero né i tentativi di invio.
- In **Inizio** confronta il totale annuale con l’elenco filtrato per data e stato. Include i documenti numerati, anche scartati. Una fattura riaperta in bozza ne esce fino alla nuova finalizzazione. Un riepilogo parziale può omettere documenti. Non usarlo per ricostruire gli incassi o stimare le imposte.

## Controlla le varianti

Cambia una scelta alla volta nel profilo e crea una nuova anteprima. Questi sono risultati attesi del software per una prestazione italiana di prova con le impostazioni indicate.

| Compenso | Rivalsa | Bollo | Totale cliente |
| ---: | --- | --- | ---: |
| 60,00 € | 4% | Assente | 62,40 € |
| 75,00 € | 4% | Addebitato | 80,00 € |
| 77,47 € | No | Assente | 77,47 € |
| 77,48 € | No | Addebitato | 79,48 € |
| 1.000,00 € | 4% | A tuo carico | 1.040,00 € |
| 1.000,00 € | No | A tuo carico | 1.000,00 € |
| 1.500,00 € | 4% | Addebitato | 1.562,00 € |
| 1.500,00 € | No | Addebitato | 1.502,00 € |

Nel caso da 75 €, la rivalsa porta la base considerata dal programma a 78 €. Con il bollo a tuo carico il programma continua a segnalarlo nel file se applicabile. Non aggiunge 2 € al totale cliente. Per un’impresa artigiana o commerciale il percorso cambia. Con una cassa professionale scegli la cassa e l’eventuale aliquota del contributo integrativo prevista per il tuo caso.

:::note[Limiti e fonti]
Questi esempi descrivono le impostazioni del software. Verifica con il commercialista il regime, la base di calcolo, il trattamento del bollo e le diciture pertinenti. Consulta il [messaggio INPS 7751 sulla rivalsa](https://servizi2.inps.it/MessaggiZIP/Messaggio%20numero%207751%20del%2007-05-2012.pdf), la [guida al bollo dell’Agenzia delle Entrate](https://www1.agenziaentrate.gov.it/web_app_entrate/bollo_fatture_2024.html) e la [guida alla compilazione della fattura elettronica](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf).
:::

Se l’anteprima segnala una prestazione sanitaria a un privato come `paper_health`, il programma blocca XML, finalizzazione e invio. Non cambiare il tipo di cliente per superare il blocco. Il percorso sanitario alternativo è esterno a questa prova. Consulta l’[art. 2 del d.lgs. 81/2025](https://www.gazzettaufficiale.it/eli/gu/2025/06/12/134/sg/pdf#page=24). Anche alcuni casi esteri richiedono un flusso diverso, per esempio un’impresa forfettaria che fattura a un’azienda UE. Se compare `derivation.feature_pending` leggi il [dettaglio degli errori](/docs/it/api/errors/) e interrompi la prova per quel caso.
