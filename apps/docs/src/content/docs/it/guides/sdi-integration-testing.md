---
title: 'Prima di provare l’integrazione SdI (in inglese)'
description: "Sintesi della checklist in inglese: cosa preparare prima di una prova SdI, la decisione go/no-go, i blocchi aperti e i controlli offline."
translation_pending: true
translation_issue: https://github.com/mlenarciak/openfatture/issues/11
---
:::note[Traduzione in corso]
Per ora la checklist completa esiste solo in inglese: [Before testing the SdI integration](/docs/en/guides/sdi-integration-testing/). Questa pagina ne riassume il contenuto. La traduzione è seguita nella [issue #11](https://github.com/mlenarciak/openfatture/issues/11).
:::

**Decisione del 12 novembre 2026:** sì ai controlli offline; no all'invio di fatture, alle operazioni remote SMTS e a qualsiasi traffico fiscale di produzione. Il ricevitore SdI di **test** in ingresso è pubblicato nell'ambiente dell'operatore, ma l'interoperabilità non è stata eseguita.

La checklist in inglese contiene:

- le strade di integrazione (SdICoop in trasmissione e in ricezione, SMTS, fornitore accreditato) e cosa OpenFatture implementa oggi per ciascuna;
- cosa deve fare l'azienda, con un fornitore o con un proprio canale;
- le credenziali e gli endpoint da tenere distinti;
- i blocchi da chiudere prima di un invio reale;
- le fasi di test con le evidenze richieste;
- i controlli offline che puoi eseguire subito (`npm run sdi:check`, `npm run test:integration`).

Nessuno deve condividere credenziali SPID, chiavi private, PIN di firma o token dei fornitori in una conversazione di supporto.
