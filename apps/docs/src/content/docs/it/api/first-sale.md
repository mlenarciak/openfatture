---
title: Prima vendita nella sandbox online
description: Emetti una fattura di prova da 122 € con curl, TypeScript o PHP. Simula consegna, mancata consegna e scarto, poi recupera una risposta persa.
sidebar:
  order: 0.9
---
Usa la sandbox sviluppatori per una S.r.l. per provare una vendita fittizia tramite l’API online. Il simulatore restituisce un esito e registra un numero di prova. Nessun file arriva al cliente o allo SdI. Per lavorare senza un account online usa la [prova locale RF19](/docs/it/api/quickstart/).

Prima di scrivere [verifica effetti e limiti di ogni operazione in test](/docs/it/api/testing/).

## Prepara la chiave

1. Nella configurazione iniziale scegli il percorso per sviluppatori e il modello **S.r.l.**. Per quella sandbox scegli **Apri l’esempio API**. Lo stesso collegamento appare nella pagina iniziale fino alla creazione della prima fattura. Puoi riaprire l’esempio in **Sviluppatori → Invia la prima fattura di prova**. Il profilo di test di un’attività ordinaria non basta per questo esercizio.
2. Seleziona **Prepara una chiave di test**. Controlla l’attività, l’ambiente di test, la scadenza a 30 giorni e i permessi `company:read`, `invoices:write`, `invoices:issue` e `invoices:send`. La scrittura include la lettura delle fatture. Gli esempi rifiutano permessi aggiuntivi salvo `invoices:read` esplicito, chiavi per agenti, di account, di gestione o di produzione.
3. Genera il segreto e salvalo in un gestore di password. Appare una volta sola. Usa un computer privato con certificati radice attendibili e una cartella privata fuori da qualsiasi server web. Disattiva il tracciamento dei comandi, la registrazione del terminale e i log di debug HTTP.

## Scarica un esempio

| File | Comando da terminale | Requisiti |
| --- | --- | --- |
| [Bash e curl](/docs/examples/first-sale.sh) | `bash first-sale.sh` | Bash, curl, jq |
| [TypeScript](/docs/examples/first-sale.mts) | `node --experimental-strip-types first-sale.mts` | Node.js 22.12+ |
| [Sorgente PHP](/docs/examples/first-sale.php.txt) | `php first-sale.php` | PHP 8.1+ da riga di comando con stream HTTPS. Salva come `first-sale.php`. |

Ogni esempio è autonomo. Controlla il file scaricato. La console prepara un comando Bash con l’ID attività e un riferimento nuovo, senza segreto. Conserva il comando per eventuali tentativi successivi. Eseguilo nella cartella del file, poi incolla la chiave quando compare la richiesta con input nascosto. Per procedere a mano sostituisci `cmp_REPLACE_ME`, scegli un riferimento univoco e cambia l’ultimo comando in base all’esempio scelto.

```bash
(
  set +x
  IFS= read -rs -p 'OPENFATTURE_API_KEY ' OPENFATTURE_API_KEY || exit 1
  echo
  export OPENFATTURE_API_KEY
  export OF_COMPANY=cmp_REPLACE_ME
  export OF_REFERENCE=demo-20261223-001-RC
  export OF_OUTCOME=RC
  bash first-sale.sh
)
```

Usa `demo-` seguito da 6–48 lettere, cifre o trattini. Il comando mantiene le variabili in una subshell. L’esempio usa `https://api.openfatture.com/v1`, richiede esplicitamente l’ambiente di test e rifiuta i reindirizzamenti.

## Verifica il risultato

Nell’esempio scegli **Controlla fatture di prova ed esiti** per aprire l’elenco della stessa sandbox. Riaprire l’esempio non invia nulla e non crea chiavi.

Prima di scrivere il client controlla `/me`, `/company` e `/company/profile?mode=test`. Calcola l’anteprima di 100 € più 22 € di IVA, verifica i totali e salva la bozza. Solo una bozza alla versione 1 con lo stesso hash di revisione, riferimento e importo può passare a `/send`. Il client invia `If-Match: "1"`, `finalize: true`, l’hash e l’importo attesi. Controlla lo stato fino a dieci volte.

| `OF_OUTCOME` | `status` atteso | Cosa verificare in Fatture |
| --- | --- | --- |
| `RC` | `delivered` | Ricevuta di consegna |
| `MC` | `not_delivered` | Mancata consegna e azione successiva |
| `NS` | `rejected` | Scarto simulato `00423` e procedura di correzione |

Verifica `livemode: false`, `total: "122.00"`, riferimento, ID e numero della fattura. `outcome` indica la simulazione richiesta. `status` riporta lo stato osservato. Se leggi `submitting` o `submitted` puoi uscire dalla pagina. Riapri la fattura o consulta `GET /v1/invoices/{id}` più tardi. Non ripetere l’invio per un esito in attesa.

## Prova il recupero

- Esegui lo stesso comando con la stessa chiave due volte entro 72 ore. Creazione e invio hanno valori `Idempotency-Key` distinti derivati dal riferimento. Controlla che risultino una sola fattura, un numero e un tentativo. Se la connessione cade, controlla il documento prima di riprovare con gli stessi dati. Per conflitti o modifiche segui le [regole sui tentativi](/docs/it/api/invoices/).
- Dopo 72 ore o un cambio di chiave consulta `GET /v1/invoices?client_reference_id=…` e controlla i tentativi prima di procedere. Non cambiare riferimento per recuperare una risposta persa.
- Per un **nuovo** esercizio scegli un altro esito o chiedi un riferimento nuovo. La console distingue i riferimenti per esito. Se lavori a mano cambia anche il riferimento. Confronta gli esiti con la [guida al simulatore](/docs/it/api/sandbox/).
- Alla fine revoca la [chiave di test](/docs/it/api/keys/). Per l’assistenza indica il client, il passaggio, lo stato HTTP e l’eventuale ID della richiesta. Escludi segreti, intestazioni HTTP, dati personali e file delle fatture.
