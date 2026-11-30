---
title: 'Self-hosting e codice destinatario SdI (in inglese)'
description: "Sintesi della guida completa, in inglese: i passaggi sui portali dell'Agenzia delle Entrate, il proprio codice destinatario o quello di un fornitore, la modalità per una o più aziende."
translation_pending: true
translation_issue: https://github.com/mlenarciak/openfatture/issues/11
fiscal: true
last_reviewed: 2026-11-12
sources:
  - https://www.fatturapa.gov.it/it/SistemaAccreditamento/processo-per-nuovo-accreditamento/
  - https://www.fatturapa.gov.it/it/SistemaAccreditamento/
  - https://www.fatturapa.gov.it/export/documenti/guide/Guida-SA_v2.0.pdf
  - https://ivaservizi.agenziaentrate.gov.it/
  - https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html/guide-gallery.html
  - https://www.agenziaentrate.gov.it/portale/servizi-massivi-sdicoop
  - https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/
---
:::note[Traduzione in corso]
Per ora la guida completa esiste solo in inglese: <a href="/docs/en/guides/self-hosting-and-sdi/" hreflang="en" lang="en">Self-hosting and your own SdI recipient code</a>. Questa pagina ne riassume il contenuto. La traduzione è seguita nella [issue #11](https://github.com/mlenarciak/openfatture/issues/11).
:::

La guida in inglese spiega:

- **quale strada scegliere:** usare il codice di un fornitore accreditato, gestire un proprio canale SdI oppure offrire l'applicazione a più aziende. OpenFatture non ha ancora un connettore verso un fornitore e non chiama mai l'API di Fatture in Cloud ([ADR-0012](https://github.com/mlenarciak/openfatture/blob/main/docs/adr/0012-no-fatture-in-cloud-api.md)): la migrazione da Fatture in Cloud avviene solo tramite file;
- **la differenza tra partita IVA, codice destinatario B2B e codice ufficio della Pubblica Amministrazione;**
- **i passaggi sui portali:** Fatture e Corrispettivi per registrare l'indirizzo telematico, Sistema di Accreditamento per un proprio canale;
- **la configurazione di OpenFatture** per una sola azienda o in modalità multi-azienda;
- **i problemi più comuni** e chi se ne occupa in azienda.

In questa versione la produzione è disabilitata: installare l'app o inserire un codice non attiva un canale. Per una sintesi in italiano dei due percorsi leggi [La guida rapida per la tua azienda](/docs/it/guides/guida-rapida-aziende/).
