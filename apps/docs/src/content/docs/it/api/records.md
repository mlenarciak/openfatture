---
title: Profili, clienti e listino
description: Crea una sandbox, modifica il profilo senza perdere aggiornamenti e riusa i dati dei clienti e dei prodotti.
sidebar:
  order: 3
---
Prima di modificare i dati, verifica le [intestazioni della sessione](/docs/it/api/requests/). Usa gli esempi con il pilota locale. I corpi JSON qui sotto sono alternative da inviare una sola volta nella sandbox scelta.

## Crea un’attività per le prove

Invia [POST /v1/companies](/docs/it/api/operations/create-company/) con una nuova `Idempotency-Key` per ogni attività desiderata. Per una sandbox solo di prova basta questo corpo.

```json
{"sandbox_only":true,"preset":"forfettario_professional","display_name":"Studio API"}
```

Puoi scegliere anche `forfettario_trader`, `srl` o `rf01_professional`. L’editor RF19 dell’app è pensato per il primo regime. La risposta `201` contiene l’ID `cmp_…` da inviare in `OpenFatture-Company`. Imposta anche `OpenFatture-Mode: test`. La sandbox non ha un profilo live.

Per riprodurre la configurazione dell’app usa invece il corpo con `profile` e `next_invoice_number` dello [script Node.js](/docs/examples/forfettario.mjs) in locale. Questo percorso crea l’attività, l’eventuale primo account, la serie `FV`, un profilo operativo inattivo e una copia di prova. Il solo uso di `test` nelle chiamate successive non trasforma l’attività in una sandbox dedicata.

## Modifica una scelta del profilo

1. Leggi [GET /v1/company/profile?mode=test](/docs/it/api/operations/retrieve-fiscal-profile/). Verifica `livemode: false` e conserva `ETag`, comprese le virgolette.
2. In [PATCH](/docs/it/api/operations/update-fiscal-profile/) invia solo i membri cambiati di `profile`, senza racchiuderli in un altro `profile`. Nell’esempio sostituisci l’ID e `"3"` con i valori letti.
3. Controlla la risposta e il nuovo `ETag`. Con `412` rileggi i dati. Un’altra persona può avere cambiato anche il campo che vuoi aggiornare.

```http
PATCH /v1/company/profile?mode=test HTTP/1.1
Authorization: Bearer demo
OpenFatture-Company: cmp_…
OpenFatture-Mode: test
OpenFatture-Version: 2026-12-01
If-Match: "3"
Content-Type: application/merge-patch+json

{"forfettario":{"stamp_duty_policy":"absorb"}}
```

Si applica JSON Merge Patch. Un campo assente resta invariato, `null` elimina un membro e un array sostituisce **l’intero array**. Prima di cambiare `bank_accounts` conserva tutti i conti e i dati associati. Il risultato deve formare un profilo valido. Ricontrolla le bozze con `derivation_stale: true`. Un documento finalizzato mantiene la copia dei dati usati allora.

Per ottenere il totale dell’esempio successivo, ripristina l’addebito del bollo con una seconda modifica. Usa il nuovo `ETag` e lo stesso percorso.

```json
{"forfettario":{"stamp_duty_policy":"charge_customer"}}
```

Le [impostazioni dell’attività](/docs/it/api/operations/update-current-company/) sono distinte dal profilo fiscale. In modalità test puoi modificarle solo su una sandbox dedicata. [reset_from_live](/docs/it/api/operations/reset-test-profile-from-live/) sovrascrive il profilo di prova con quello operativo e richiede credenziali live. Non fa parte dell’esercizio.

## Scegli il tipo di cliente

Ogni cliente richiede `address`. Queste sono le chiavi minime aggiuntive per ciascun `type`. Apri le varianti di [POST /v1/customers](/docs/it/api/operations/create-customer/) per i vincoli di indirizzo e i campi facoltativi.

| Tipo | Identificazione |
| --- | --- |
| `it_business` | `name`, `vat_number` |
| `it_entity` | `name`, `tax_code` |
| `it_individual` | `first_name`, `last_name`, `tax_code` |
| `foreign_business` | `name`, `country`, `tax_id` |
| `foreign_individual` | `first_name`, `last_name`, `country` |
| `public_administration` | `name`, `tax_code`, `office_code` |

```json
{
  "type": "it_business",
  "name": "Cliente di prova SRL",
  "vat_number": "73251871999",
  "address": {
    "street": "Via Esempio",
    "postal_code": "20100",
    "city": "Milano",
    "province": "MI"
  },
  "delivery": { "recipient_code": "RC00000" },
  "client_reference_id": "crm-1"
}
```

Per un’azienda italiana scegli una sola modalità in `delivery`. Usa `recipient_code` di sette caratteri, `pec` oppure `{"none":true}` per nessun canale. Nel passaggio da codice a PEC elimina il vecchio membro nello stesso [PATCH cliente](/docs/it/api/operations/update-customer/) con `{"delivery":{"recipient_code":null,"pec":"prova@example.invalid"}}`. Il simulatore non invia email di cortesia.

- Salva l’ID `cus_…` restituito. Una partita IVA ripetuta può generare l’avviso `duplicate_vat`. Un `client_reference_id` già usato per un altro cliente nella stessa attività e modalità blocca la creazione con `409`.
- [Cerca per prefisso](/docs/it/api/operations/list-customers/) con `?q=cliente`. Per una persona parti dal cognome. Per recuperare un inserimento usa `?client_reference_id=crm-1` da solo, senza `q` o `cursor`.
- La [ricerca IVA](/docs/it/api/operations/lookup-vat-number/) restituisce `result` con `valid`, `not_found` o `unavailable`. In locale VIES è disattivato. In un ambiente collegato la richiesta può trasmettere il numero al servizio esterno. Verifica i dati anche quando la ricerca non restituisce un risultato.
- [Eliminare un cliente](/docs/it/api/operations/delete-customer/) libera la sua referenza esterna. Le fatture mantengono la loro copia dei dati. Verifica i riferimenti nelle bozze prima dell’eliminazione.

## Riusa un prodotto

Con [POST /v1/products](/docs/it/api/operations/create-product/) puoi salvare una voce con prezzo decimale. Ometti `vat` se vuoi usare il calcolo del profilo.

```json
{"name":"Consulenza","unit_price":"60.00","unit":"ora"}
```

Leggi la voce dal [listino](/docs/it/api/operations/list-products/) e copia `name` in `lines[].description`, `unit_price` e gli altri dati pertinenti nella riga. Imposta la quantità nella fattura. La riga non accetta un ID prodotto come sostituto della descrizione. [Modificare](/docs/it/api/operations/update-product/) o [eliminare](/docs/it/api/operations/delete-product/) una voce non modifica i prezzi già copiati. Prosegui con [anteprima, XML e invio](/docs/it/api/invoices/).
