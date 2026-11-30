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

Dal 30 novembre 2026 il repository include anche lo XSD **1.2.4**, valido per le fatture ricevute dallo SdI dall'11 gennaio 2027, accanto alla 1.2.3, in `packages/fatturapa/references`. OpenFatture sceglie lo schema in base alla data di ricezione prevista. I validatori L0–L2 di `packages/fatturapa` coprono i 48 codici dello SdI che non richiedono banche dati dell'Agenzia (Allegato A 1.10, Elenco controlli 2.1). `npm run fatturapa:oracle` controlla con lxml ogni file di prova contro entrambi gli XSD, e fallisce anche se lxml non è installato: un controllo che non ha verificato nulla non passa mai.

Nessuno deve condividere credenziali SPID, chiavi private, PIN di firma o token dei fornitori in una conversazione di supporto.
