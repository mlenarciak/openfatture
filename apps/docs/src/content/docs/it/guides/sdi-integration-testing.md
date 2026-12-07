---
title: 'Prima di provare l’integrazione SdI (in inglese)'
description: "Sintesi della checklist in inglese: cosa preparare prima di una prova SdI, la decisione go/no-go, i blocchi aperti e i controlli offline."
translation_pending: true
translation_issue: https://github.com/mlenarciak/openfatture/issues/11
fiscal: true
last_reviewed: 2026-11-12
sources:
  - https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-9-1
  - https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.4.pdf
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf
  - https://www.fatturapa.gov.it/export/documenti/ws/trasmissione/v3.x/Istruzioni-per-il-servizio-SDICoop-Trasmissione-versione3.3.pdf
  - https://www.fatturapa.gov.it/export/documenti/ws/ricezione/v3.x/Istruzioni-per-il-servizio-SDICoop-Ricezione-versione3.3.pdf
  - https://www.fatturapa.gov.it/export/documenti/guide/Guida-SA_v2.0.pdf
  - https://www.fatturapa.gov.it/it/SistemaAccreditamento/processo-per-nuovo-accreditamento/
  - https://www.agenziaentrate.gov.it/portale/servizi-massivi-sdicoop
  - https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/
  - https://www.fatturapa.gov.it/export/documenti/ws/trasmissione/v1.0/SdIRiceviFile_v1.0.wsdl
---
:::note[Traduzione in corso]
Per ora la checklist completa esiste solo in inglese: <a href="/docs/en/guides/sdi-integration-testing/" hreflang="en" lang="en">Before testing the SdI integration</a>. Questa pagina ne riassume il contenuto. La traduzione è seguita nella [issue #11](https://github.com/mlenarciak/openfatture/issues/11).
:::

**Decisione del 12 novembre 2026:** sì ai controlli offline; no all'invio di fatture, alle operazioni remote SMTS e a qualsiasi traffico fiscale di produzione. OpenFatture non chiama mai l'API di Fatture in Cloud ([ADR-0012](https://github.com/mlenarciak/openfatture/blob/main/docs/adr/0012-no-fatture-in-cloud-api.md)): la migrazione da Fatture in Cloud avviene solo tramite file. Il ricevitore SdI di **test** in ingresso è pubblicato nell'ambiente dell'operatore, ma l'interoperabilità non è stata eseguita.

La checklist in inglese contiene:

- le strade di integrazione (SdICoop in trasmissione e in ricezione, SMTS, API di un fornitore accreditato) e cosa OpenFatture implementa oggi per ciascuna: non esiste ancora un connettore verso un fornitore;
- cosa deve fare l'azienda, con un fornitore o con un proprio canale;
- le credenziali e gli endpoint da tenere distinti;
- i blocchi da chiudere prima di un invio reale;
- le fasi di test con le evidenze richieste;
- i controlli offline che puoi eseguire subito (`npm run sdi:check`, `npm run test:integration`, `npm run fatturapa:oracle`).

I test di interoperabilità SdICoop sono invece descritti in italiano [più sotto](#eseguire-i-test-di-interoperabilità-sdicoop).

Dal 30 novembre 2026 il repository include anche lo XSD **1.2.4**, valido per le fatture ricevute dallo SdI dall'11 gennaio 2027, accanto alla 1.2.3, in `packages/fatturapa/references`. OpenFatture sceglie lo schema in base alla data di ricezione prevista. I validatori L0–L2 di `packages/fatturapa` coprono i 48 codici dello SdI che non richiedono banche dati dell'Agenzia (Allegato A 1.10, Elenco controlli 2.1). `npm run fatturapa:oracle` controlla con lxml ogni file di prova contro entrambi gli XSD, e fallisce anche se lxml non è installato: un controllo che non ha verificato nulla non passa mai.

Nessuno deve condividere credenziali SPID, chiavi private, PIN di firma o token dei fornitori in una conversazione di supporto.

## Eseguire i test di interoperabilità SdICoop

La pagina **Avanzamento** del canale elenca quattro test obbligatori per un canale che trasmette e riceve fatture B2B. Il lato in uscita si esegue con un comando dell'operatore: `npm run sdi:test-send` chiama il servizio `SdIRiceviFile` dello SdI (operazione `RiceviFile`, SOAP 1.1 con MTOM, TLS reciproco 1.2 o superiore). È uno **strumento dell'operatore per l'ambiente di TEST**, non una funzione dell'applicazione: il canale dell'operatore resta un riferimento di TEST. I test PA (B2G) sono facoltativi e fuori ambito, perché le fatture FPA12 non sono nella versione 1.

| Test obbligatorio | Comando (aggiungi `--send`) | Cosa fa lo SdI | Poi `npm run sdi:test-inbox` mostra | Poi Avanzamento mostra |
| --- | --- | --- | --- | --- |
| Ricezione Fattura (WSR01) e Ricevuta consegna (WST02) | `npm run sdi:test-send -- --scenario wst02` | Consegna un file B2B corretto per `SOPMOOS` (oppure `--recipient RNOLNNR`, `QMNKMMQ`) al nostro `RicezioneFatture`, poi invia la ricevuta di consegna | `Fattura ricevuta (WSR01)`, poi `RC ricevuta di consegna (WST02)` | Ricezione Fattura e Ricevuta consegna superati |
| Notifica mancata consegna / impossibilità di recapito (WST04) | `npm run sdi:test-send -- --scenario wst04` | Non può consegnare un file corretto per `XS00001` (nessun canale) | `MC impossibilità di recapito (WST04)` | Notifica mancata consegna (B2G)/Notifica impossibilità di recapito (B2B, B2C) superato |
| Notifica scarto / ricevuta di scarto (WST01) | `npm run sdi:test-send -- --scenario wst01` | Scarta un file valido per lo XSD ma datato sette giorni avanti (00403) | `NS ricevuta di scarto (WST01)`, errori `00403` | Notifica scarto (B2G)/Ricevuta di scarto (B2B, B2C) superato |

**Prima del primo invio.** Il ricevitore deve essere attivo con un pin del peer SdI TEST valido ([runbook del gateway](https://github.com/mlenarciak/openfatture/blob/main/infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin)) e i suoi due EPR devono essere quelli registrati per il canale. Sulla postazione dell'operatore servono il certificato client del canale (`SDI-<codice fiscale>`), la sua chiave privata (permessi 0600, mai nel repository) e il `caentrate.pem` del kit, la CA che emette il certificato server di TEST dello SdI. Passali con `--cert`, `--key` e `--ca`, oppure con `OPENFATTURE_SDI_CLIENT_CERT`, `OPENFATTURE_SDI_CLIENT_KEY` e `OPENFATTURE_SDI_SERVER_CA`. Lo strumento stampa nome e scadenza del certificato, mai un percorso o la chiave.

**Come funziona un invio.**

1. Senza `--send` ogni comando è una prova a vuoto: costruisce la fattura con il motore reale (DLT Viaggi S.r.l. come cedente e trasmittente, un cessionario sintetico, la Causale della modalità test), la valida contro gli XSD 1.2.3 e 1.2.4 e i controlli SdI che OpenFatture esegue in locale, assegna un nome mai usato `IT18689351007_<5 caratteri>.xml` e stampa la chiamata. Un file corretto deve passare; il file WST01 deve fallire esattamente con 00403. `--out <cartella>` scrive anche il file e la busta SOAP. Esegui prima la prova a vuoto.
2. Con `--send` lo strumento controlla certificato, chiave e CA, registra il tentativo nel giornale e fa **una sola** chiamata a `https://testservizi.fatturapa.it/ricevi_file`, senza ripetizioni. L'host viene dal certificato server di TEST del kit (`testservizi.fatturapa.it.cer`), il percorso dall'indirizzo del [`SdIRiceviFile_v1.0.wsdl`](https://www.fatturapa.gov.it/export/documenti/ws/trasmissione/v1.0/SdIRiceviFile_v1.0.wsdl) ufficiale. Qualsiasi altro endpoint è rifiutato prima di aprire una connessione; l'host di produzione `servizi.fatturapa.it` con un messaggio esplicito.
3. Leggi la risposta. `accepted` con `IdentificativoSdI` e `DataOraRicezione` significa che lo SdI ha preso il file; la notifica arriva entro pochi minuti. `refused` riporta `EI01` (file vuoto), `EI02` (servizio non disponibile: riprova più tardi con un nome nuovo) o `EI03` (utente non abilitato: controlla il canale nel Sistema di Accreditamento). Un SOAP fault o un errore HTTP sono mostrati come li ha inviati lo SdI. `unknown` significa che la richiesta potrebbe essere arrivata: cerca il file in **Flussi** prima di inviare di nuovo.
4. Controlla il ricevitore: `AWS_PROFILE=dlt npm run sdi:test-inbox -- --details --since <data>` elenca quanto ha salvato sotto `test/dlt-viaggi/` (tipo di messaggio, IdentificativoSdI, nomi dei file, ora; con `--details` anche la fattura a cui risponde una ricevuta e i suoi codici di errore). Legge soltanto. Poi apri **Avanzamento** nel portale.

**Il giornale.** Ogni tentativo finisce in `~/.local/share/openfatture/sdi-test/journal.jsonl` (si cambia con `--journal` o `OPENFATTURE_SDI_TEST_JOURNAL`), un file 0600 di righe JSON: scenario, nome del file, SHA-256 e dimensione, codice destinatario, poi esito, identificativi SdI e peer TLS. Non contiene mai chiavi, percorsi o l'XML della fattura. Un nome è consumato quando il tentativo viene scritto, qualunque sia l'esito, perché lo SdI rifiuta un nome già inviato (00002): lo strumento rifiuta di riusarlo, senza distinguere maiuscole e minuscole, e si ferma al limite giornaliero di 2.000 file dell'ambiente di TEST.

**Se WST02 o WST04 tornano come ricevuta di scarto con 00305.** Lo SdI verifica che la partita IVA del cessionario esista in anagrafe tributaria, e il cessionario predefinito è sintetico. Ripeti con `--customer-vat <partita IVA>` di un'impresa italiana esistente che ha accettato di comparire nei file di TEST. `--file <fattura.xml>` invia invece un file già pronto (rifiutato se non supera la validazione, salvo `--allow-invalid`) e `--inline` invia il file in base64 dentro la busta invece che con MTOM.
