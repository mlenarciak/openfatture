---
title: 'Il ciclo di vita di una fattura'
description: "Come una fattura attraversa l'API di OpenFatture: bozza, validazione e anteprima, poi finalizzazione, invio, riapertura o annullamento."
fiscal: true
last_reviewed: 2026-12-08
sources:
  - https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-9-1
---
:::note[Pagina in costruzione]
Questa pagina cresce insieme all'API. Bozze, validazione e anteprima sono già disponibili. Seguiranno finalizzazione, riapertura, annullamento e il file XML, poi l'invio tramite SdI.
:::

Una fattura appartiene a un'azienda e a una modalità, test o live. In modalità test niente arriva allo SdI.

## Bozza

`POST /v1/invoices` crea una **bozza**. OpenFatture la deriva da ciò che invii e dal profilo fiscale dell'azienda: per un professionista in regime forfettario, le righe senza IVA con la loro Natura, la rivalsa INPS del 4%, la riga del bollo quando si applica e le diciture obbligatorie. `defaults_applied` elenca ogni valore impostato così, con la sua fonte. Una bozza non ha numero e si può modificare liberamente (`PATCH`, con `If-Match`) o eliminare.

Puoi rinviare l'intera fattura che hai letto: OpenFatture ignora i campi calcolati e scarta le righe aggiunte da sé, così la riga del bollo non si duplica mai.

Quando cambiano il profilo dell'azienda o il cliente, una bozza mostra `derivation_stale: true`; la modifica successiva la deriva di nuovo.

## Controlla prima di confermare

- `POST /v1/invoices/preview` mostra la fattura come verrebbe salvata. Con `target_total` trova il prezzo unitario che dà un totale esatto.
- `POST /v1/invoices/validate` genera anche il file FatturaPA ed esegue i controlli dello SdI, con un numero segnaposto. Risponde `valid: false` con tutti gli errori invece di fallire.

## Finalizzare, riaprire, annullare (in arrivo)

La finalizzazione assegna alla fattura il suo numero nella serie dell'anno solare e ne salva il file FatturaPA. Una fattura finalizzata e non inviata si può riaprire (mantiene il numero) oppure, se ha l'ultimo numero della sua serie, annullare, così il numero si riusa.

## Invio (in arrivo)

L'invio consegna il file allo SdI, tramite la sandbox in modalità test, e la fattura segue l'esito dello SdI fino a `delivered`.
