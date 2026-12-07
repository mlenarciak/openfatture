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

**Decisione del 12 novembre 2026:** sì ai controlli offline; no all'invio di fatture, alle operazioni remote SMTS e a qualsiasi traffico fiscale di produzione. OpenFatture non chiama mai l'API di Fatture in Cloud ([ADR-0012](https://github.com/mlenarciak/openfatture/blob/main/docs/adr/0012-no-fatture-in-cloud-api.md)): la migrazione da Fatture in Cloud avviene solo tramite file. Il ricevitore SdI di **test** in ingresso è pubblicato nell'ambiente dell'operatore, ma l'interoperabilità non è stata eseguita. Da dicembre 2026 un comando dell'operatore invia file di **TEST** per i test di interoperabilità SdICoop ([più sotto](#eseguire-i-test-di-interoperabilità-sdicoop)); gli invii di produzione e fiscali restano esclusi.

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

La pagina **Avanzamento** del canale elenca quattro test obbligatori per un canale che trasmette e riceve fatture B2B. Il lato in uscita si esegue con un comando dell'operatore: `npm run sdi:test-send` chiama il servizio `SdIRiceviFile` dello SdI (operazione `RiceviFile`, SOAP 1.1 con MTOM, TLS reciproco 1.2). È uno **strumento dell'operatore per l'ambiente di TEST**, non una funzione dell'applicazione: il canale dell'operatore resta un riferimento di TEST. I test PA (B2G) sono facoltativi e fuori ambito, perché le fatture FPA12 non sono nella versione 1.

Ogni test è un invio seguito da due controlli: cosa ha salvato il ricevitore (`npm run sdi:test-inbox`) e la pagina **Avanzamento** del portale.

- **Ricezione Fattura (WSR01) e Ricevuta consegna (WST02).** Invia con `npm run sdi:test-send -- --scenario wst02 --customer-vat <partita IVA> --send`. Lo SdI consegna un file B2B corretto per `SOPMOOS` (oppure `--recipient RNOLNNR` o `QMNKMMQ`) al nostro `RicezioneFatture`, poi invia la ricevuta di consegna. L'inbox mostra `Fattura ricevuta (WSR01)`, poi `RC ricevuta di consegna (WST02)`. Avanzamento mostra Ricezione Fattura e Ricevuta consegna superati.
- **Notifica mancata consegna / impossibilità di recapito (WST04).** Invia con `npm run sdi:test-send -- --scenario wst04 --customer-vat <partita IVA> --send`. Lo SdI non può consegnare un file corretto per `XS00001`, un codice senza canale. L'inbox mostra `MC impossibilità di recapito (WST04)`. Avanzamento mostra Notifica mancata consegna (B2G)/Notifica impossibilità di recapito (B2B, B2C) superato.
- **Notifica scarto / ricevuta di scarto (WST01).** Invia con `npm run sdi:test-send -- --scenario wst01 --send`. Lo SdI scarta un file valido per lo XSD ma datato due giorni avanti. La ricevuta di scarto contiene 00403; con il cessionario sintetico può riportare anche 00305. L'inbox mostra `NS ricevuta di scarto (WST01)` e, con `--details`, i suoi codici di errore. Avanzamento mostra Notifica scarto (B2G)/Ricevuta di scarto (B2B, B2C) superato.

**Il cessionario.** La prova a vuoto non richiede un cliente: usa una partita IVA sintetica, mai registrata. Lo SdI di TEST verifica che la partita IVA del cessionario esista in anagrafe tributaria (00305), quindi l'invio reale di `wst02` e `wst04` richiede `--customer-vat` con la partita IVA registrata di un'impresa italiana che ha accettato di comparire nei file di TEST. La indica il titolare al momento dell'invio: non c'è un valore predefinito e `--send` è rifiutato senza. Lo strumento controlla solo formato e cifra di controllo, e rifiuta la partita IVA di DLT Viaggi stessa (00471). `--customer-name` imposta la denominazione (predefinita `Cliente di prova S.r.l.`); il testo FatturaPA è Latin-1, quindi il riepilogo mostra il nome come è scritto nel file. Non usare una pubblica amministrazione: lo SdI scarta un file FPR12 indirizzato a una PA (00399). Meglio un'impresa che non ha registrato un indirizzo telematico presso l'Agenzia: in produzione lo SdI consegna all'indirizzo registrato qualunque codice riporti il file, e in TEST potrebbe fare lo stesso.

**Prima del primo invio.** Il ricevitore deve essere attivo con un pin del peer SdI TEST valido ([runbook del gateway](https://github.com/mlenarciak/openfatture/blob/main/infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin)) e i suoi due EPR devono essere quelli registrati per il canale. Deve anche girare su un'immagine che accetta un CRLF prima del primo delimitatore MIME, come può inviarlo lo stack Axis2 dello SdI: un deploy di SdiTest fatto dopo il merge di questo strumento (il tag dell'immagine nella task definition di SdiTest coincide con l'hash dell'asset SdiTest di `npm run deploy:prod -- plan`). Un ricevitore più vecchio rifiuterebbe quelle consegne, e i test fallirebbero senza alcun errore dal lato dell'invio. Sulla postazione dell'operatore servono tre file, da passare con `--cert`, `--key` e `--ca` oppure con `OPENFATTURE_SDI_CLIENT_CERT`, `OPENFATTURE_SDI_CLIENT_KEY` e `OPENFATTURE_SDI_SERVER_CA`:

- il certificato client del canale (`SDI-<codice fiscale>`, PEM o DER, un solo certificato, valido oggi);
- la sua chiave privata, non cifrata, in un file regolare di tua proprietà con permessi 0600 (mai nel repository);
- il `caentrate.cer` del kit (in formato PEM), la CA che emette il certificato server di TEST dello SdI `testservizi.fatturapa.it`, anche se il README del kit la indica come CA di produzione. `CAEntratetest.cer` è un'altra CA (verifica il certificato client di TEST dello SdI per il ricevitore) e qui è rifiutata. Lo strumento si fida solo di questa CA. Il file deve contenere un solo certificato CA autofirmato con l'impronta SHA-256 fissata qui sotto (CA Agenzia delle Entrate, valida fino al 1° dicembre 2038). Un bundle, un certificato foglia o un'altra CA sono rifiutati.

```sh
openssl x509 -in caentrate.cer -noout -fingerprint -sha256
# sha256 Fingerprint=B2:65:7D:27:FB:5B:B1:4C:4E:B3:B5:50:D5:8A:E7:D9:83:3C:DC:08:58:FA:47:01:FE:B5:C4:9C:5F:8E:6F:66
```

Prima di inviare qualcosa lo strumento verifica che la chiave corrisponda al certificato. Stampa nome e scadenza del certificato, mai un percorso o la chiave.

**Una shell pulita.** La connessione usa solo TLS 1.2, come prescrivono le regole del canale (Specifiche tecniche SdI 1.8.4 §3.1.2), con un elenco di cifrari fisso (quello predefinito di Node, che preferisce i cifrari con forward secrecy) e senza proxy, così le impostazioni TLS globali di Node non possono cambiarla. `--send` si rifiuta di partire se è impostata una di queste: `NODE_TLS_REJECT_UNAUTHORIZED`, `OPENSSL_CONF`, `OPENSSL_MODULES`, `NODE_USE_ENV_PROXY`, `SSLKEYLOGFILE`, oppure un'opzione di Node (in `NODE_OPTIONS` o sulla riga di comando, con `-` o `_`) tra `--tls-keylog`, `--openssl-config`, `--openssl-shared-config`, `--openssl-legacy-provider`, `--use-env-proxy`, `--insecure-http-parser`, `--experimental-config-file`, `--experimental-default-config-file`, `--inspect`, `--inspect-brk` e `--inspect-wait`. Si rifiuta anche se nel processo è attivo un log delle chiavi TLS o l'inspector, comunque siano stati attivati. Rimuovi la causa e riprova.

**Come funziona un invio.**

1. Senza `--send` ogni comando è una prova a vuoto. Costruisce la fattura con il motore reale (DLT Viaggi S.r.l. come cedente e trasmittente, la Causale della modalità test) e la valida contro gli XSD 1.2.3 e 1.2.4 e i controlli SdI che OpenFatture esegue in locale. Poi assegna un nome mai usato `IT18689351007_<5 caratteri>.xml` e stampa la chiamata. I file corretti sono datati ieri (ora di Roma), così un orologio della postazione avanti rispetto allo SdI vicino alla mezzanotte non può trasformarli in un 00403; devono passare. Il file WST01 è datato due giorni avanti e deve fallire esattamente con 00403. Le date devono rientrare nei pacchetti di regole italiani (fino al 31 dicembre 2027); oltre, lo strumento rifiuta e indica il limite. `--out <cartella>` scrive anche il file, la busta SOAP e il riepilogo della chiamata come nuovi file 0600, in una cartella di tua proprietà scrivibile solo da te; non sovrascrive mai un file. Esegui prima la prova a vuoto.
2. Con `--send` lo strumento controlla la shell, il certificato client, la chiave e la CA, registra il tentativo nel giornale e fa **una sola** chiamata a `https://testservizi.fatturapa.it/ricevi_file`, senza ripetizioni. L'host viene dal certificato server di TEST del kit (`testservizi.fatturapa.it.cer`), il percorso dall'indirizzo del [`SdIRiceviFile_v1.0.wsdl`](https://www.fatturapa.gov.it/export/documenti/ws/trasmissione/v1.0/SdIRiceviFile_v1.0.wsdl) ufficiale. Qualsiasi altro endpoint è rifiutato prima di aprire una connessione; l'host di produzione `servizi.fatturapa.it` con un messaggio esplicito.
3. Leggi l'esito. Il codice di uscita è 0 per `accepted` (e per una prova a vuoto), 1 per ogni altro esito e 2 quando lo strumento ha rifiutato prima di inviare qualcosa. Il terminale ripete le indicazioni qui sotto.
   - `accepted`: lo SdI ha risposto HTTP 200 con `IdentificativoSdI` e `DataOraRicezione`. Ha preso il file; la notifica arriva entro pochi minuti.
   - `refused`: lo SdI ha risposto `EI01` (file vuoto), `EI02` (servizio non disponibile: riprova più tardi, con un nome nuovo) o `EI03` (utente non abilitato: controlla il canale nel Sistema di Accreditamento).
   - `not_sent`: la connessione o l'handshake TLS è fallito (risoluzione del nome, certificato del server, nome host, protocollo, oppure il nostro certificato client rifiutato), quindi nessun byte della richiesta è partito. Correggi la causa e riprova.
   - `fault`, `http_error` e `unknown`: un SOAP fault (SdIRiceviFile non ne definisce, quindi viene dallo stack SOAP o da un proxy), una risposta HTTP che non è SOAP, nessuna risposta, un HTTP 200 illeggibile, oppure un `IdentificativoSdI` con uno stato diverso da 200. Il file potrebbe essere arrivato allo SdI. **Controlla Flussi nel portale prima di inviare di nuovo.**
4. Controlla il ricevitore: `AWS_PROFILE=dlt npm run sdi:test-inbox -- --details --since <data>` elenca quanto ha salvato sotto `test/dlt-viaggi/` (tipo di messaggio, IdentificativoSdI, nomi dei file, ora; con `--details` anche la fattura a cui risponde una ricevuta e i suoi codici di errore). Legge soltanto. Al testo che arriva dallo SdI (ricevute, fault) sono tolti i caratteri di controllo, e il testo delle ricevute diverso da un nome di file o da un codice breve è mascherato, prima di arrivare al terminale. Poi apri **Avanzamento** nel portale.

**Il giornale.** Ogni tentativo finisce in `~/.local/share/openfatture/sdi-test/journal.jsonl` (sotto `$XDG_DATA_HOME` se impostata; si cambia con `--journal` o `OPENFATTURE_SDI_TEST_JOURNAL`). Deve essere un file regolare di tua proprietà con permessi 0600, in una cartella di tua proprietà scrivibile solo da te (0700, creata così). Lo strumento rifiuta un link, permessi più ampi o un altro proprietario, perché chi può sostituire il giornale può liberare nomi già consumati. Ogni riga è JSON: scenario, nome del file, SHA-256 e dimensione, codice destinatario, poi esito, identificativi SdI e peer, protocollo e cifrario TLS. Non contiene mai chiavi, percorsi o l'XML della fattura. Un nome è consumato quando il tentativo viene scritto, qualunque sia l'esito, perché lo SdI rifiuta un nome già inviato (00002). Lo strumento rifiuta di riusarlo, senza distinguere maiuscole e minuscole, e si ferma al limite giornaliero di 2.000 file dell'ambiente di TEST.

**File già pronti.** `--file <fattura.xml>` invia un file preparato da te invece di uno scenario. Deve pesare da 1 byte a 5 MB (5.000.000 di byte, la lettura più stretta dei "5 megabyte" delle regole del canale) e riportare un solo `CodiceDestinatario`: uno dei codici di test B2B del canale (`SOPMOOS`, `RNOLNNR`, `QMNKMMQ`), i suoi codici di test PA (`VRQQNH`, `VRSPWJ`, `ESORRU`) oppure `XS00001`. Un `PECDestinatario` è rifiutato, così un file di TEST non raggiunge mai terzi. Lo è anche un'istruzione di elaborazione dentro l'elemento radice, perché il lettore locale non vede oltre ([#35](https://github.com/mlenarciak/openfatture/issues/35)); un `<?xml-stylesheet?>` prima della radice va bene. Questi rifiuti valgono anche con `--allow-invalid`, che lascia passare solo un file che non supera la validazione locale. `--name` ne sceglie il nome (`IT18689351007_<da 1 a 5 lettere o cifre>.xml`, mai uno già usato). `--inline` invia qualsiasi file in base64 dentro la busta invece che con MTOM.
