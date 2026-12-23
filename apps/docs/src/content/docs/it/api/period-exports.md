---
title: Riconciliare un mese
description: Prepara un prospetto riproducibile per il commercialista, risali ai documenti e verifica i calcoli in autonomia.
sidebar:
  order: 4.9
---
In **Scadenziario → Prospetti mensili** scegli il mese e premi **Prepara prospetto**. Verifica le voci in sospeso, espandi l’elenco dei documenti e confronta alcuni originali. **Scarica JSON** salva la versione appena controllata. Custodisci il file in modo sicuro e conserva a parte l’impronta SHA-256 completa. Il file include nomi delle controparti, riferimenti dei documenti e codici interni dei movimenti.

Il periodo resta aperto. Dopo una consegna tardiva, un’approvazione o una correzione, prepara un nuovo prospetto. Se il contenuto è identico ritrovi la stessa versione. Se è cambiato, ricevi un nuovo ID e una nuova impronta. Aprendo una fattura o i documenti del fornitore vedi i dati attuali, che possono differire da quelli del prospetto già salvato.

Per controllare gli abbinamenti prepara un [file di riconciliazione separato](/docs/it/api/statement-exports/) con ID e impronta del prospetto. Serve anche il permesso di lettura dei movimenti bancari.

## Criteri del prospetto

- Si usa il fuso Europe/Rome. Il periodo finisce l’ultimo giorno del mese scelto o oggi, se precedente. Il prospetto usa le informazioni note al momento della preparazione. Un’approvazione di oggi su una fattura del mese scorso può cambiare il prospetto ricalcolato per quel mese. Conserva entrambe le versioni.
- I quattro gruppi di documenti mostrano separatamente gli importi positivi **del mese**. Per le vendite nette somma fatture e note di debito e sottrai le note di credito. Confronta `document_total` con imponibile più IVA. Per i saldi usa `payable`. Le ritenute possono determinare una differenza. Per le vendite trovi il riepilogo IVA. Per il dettaglio IVA degli acquisti consulta l’XML originale.
- `documents` comprende le vendite emesse, le note emesse e gli acquisti approvati fino alla data indicata, inclusi i mesi precedenti. Puoi così ricostruire il saldo iniziale. I documenti in attesa di esito o rifiutati dallo SdI restano esclusi dalle vendite. La mancata consegna confermata è inclusa e segnalata. Una nota contestata o in attesa non salda la fattura. I crediti senza collegamento sono indicati a parte.
- `payments` usa la data del pagamento. Sottrai l’importo positivo degli storni. Per `holds` vale la data della registrazione a Roma. Un importo sospeso o privo di scadenza rimane nel saldo. I giorni di ritardo riguardano il residuo alla fine del periodo. Importi scaduti o senza scadenza possono essere anche sospesi. Evita di sommarli.
- `received` contiene i file assegnati all’azienda entro la data indicata e quelli degli acquisti inclusi. Usa ID del file, indice del corpo, ultima verifica e impronte per risalire ai [documenti del fornitore](/docs/it/api/purchases/). Un corpo assente o illeggibile può richiedere il controllo dell’intero file. `attempts` riporta versione dei tentativi, impronte dei file preparati e riferimenti delle notifiche, anche per gli invii non riusciti. Apri lo storico della fattura per consultare i documenti disponibili.
- `history` identifica a parte lo [storico importato](/docs/it/api/history/). I relativi importi restano esclusi per evitare doppi conteggi. Il prospetto non invia dichiarazioni, non chiude il periodo contabile, non sostituisce la contabilità generale e non fornisce conservazione a norma.

## Preparazione e scaricamento via API

Usa un titolare, amministratore, commercialista o una chiave aziendale con **tutti** i permessi `exports:read`, `invoices:read`, `received_invoices:read` e `collections:read`. Il commercialista può preparare il prospetto senza poter registrare pagamenti o emettere fatture. L’esempio usa una chiave di **test** lato server, Node.js 22 o successivo e una cartella privata. Scegli il mese in corso o un mese passato.

```js
import { writeFile } from 'node:fs/promises'
const key = process.env.OF_TEST_KEY
if (!key?.startsWith('of_test_')) throw Error('OF_TEST_KEY')
async function api(path, body) {
  const res = await fetch('https://api.openfatture.com/v1/period_exports' + path, {
    method: body ? 'POST' : 'GET', redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + key, 'OpenFatture-Mode': 'test',
      'OpenFatture-Version': '2026-12-01',
      ...(body && { 'Content-Type': 'application/json' })
    },
    body: JSON.stringify(body)
  })
  if (!res.ok) throw Error(String(res.status))
  return res.json()
}
const saved = await api('', { period: '2026-12' })
if (!/^pex_[0-9A-HJKMNP-TV-Z]{26}$/.test(saved.id) || saved.livemode !== false) throw Error('scope')
const file = await api('/' + saved.id)
if (file.id !== saved.id || file.company !== saved.company ||
    file.livemode !== false || file.sha256 !== saved.sha256) throw Error('mismatch')
await writeFile(saved.id + '.json', JSON.stringify(file), { flag: 'wx', mode: 0o600 })
console.log(saved.id, saved.sha256)
```

`POST /v1/period_exports` restituisce 201 o 200 se il contenuto è identico. Usa `GET /v1/period_exports?period=2026-12` per ritrovare gli ID precedenti. Mantieni il filtro e segui `next_cursor` anche dopo pagine vuote. `GET /v1/period_exports/{id}` restituisce il prospetto con la sua intestazione. Un aggiornamento simultaneo può dare 409. Rileggi i saldi e riprova. Un mese futuro o registri troppo grandi danno 422. I limiti sono 15.000 record primari, 32 MiB di dati della singola azienda e modalità e 3 MiB di prospetto. L’operazione si interrompe senza pubblicare dati parziali. Le copie di lavoro scadono dopo 90 giorni in prova e 400 in produzione. Una copia assente o danneggiata dà 410. Conserva il file originale che hai scaricato.

## Verifica senza rete

Scarica [period-close.mjs](/docs/examples/period-close.mjs). Non richiede pacchetti o credenziali. Fornisci l’impronta conservata in una fonte attendibile separata dal JSON. Sostituisci i nomi dei file. L’ultimo argomento è facoltativo e confronta i saldi finali con una versione precedente per stessa azienda, modalità e periodo.

```bash
node period-close.mjs report.json "$EXPECTED_SHA256"
node period-close.mjs revised.json "$REVISED_SHA256" report.json
```

Lo strumento verifica SHA-256 su `report` in JSON compatto UTF-8 con chiavi ordinate ricorsivamente e ordine degli array invariato. Ricalcola i totali dei documenti, gli storni, le note di credito, le fasce di ritardo e i due saldi in centesimi. Un’impronta disponibile solo nel file non dimostra chi l’ha fornito. Verifica separatamente il file precedente con la sua impronta attendibile.

Per ciascun lato, **saldo iniziale netto + nuovi importi dovuti − note applicate − pagamenti + storni = saldo finale netto = residuo − eccedenza**. Per una fattura da 122 € con un [incasso](/docs/it/api/collections/) di 61 € e una nota confermata da 61 €, il residuo è zero. Con la nota in attesa restano aperti 61 €. Un file del fornitore in attesa di controllo rimane da verificare e non aumenta gli acquisti approvati.

Confronta gli originali emessi e ricevuti con il [registro delle prove di conservazione](/docs/it/api/preservation/) prima di cambiare servizio.

## Verifica un cambio di categoria

La voce **Categoria all’esportazione** nell’elenco dei documenti riporta la decisione alla data di preparazione del prospetto. Dopo una correzione, prepara un nuovo prospetto dello stesso mese per confrontare le due versioni. Per consultare la cronologia attuale apri [Fatture ricevute](/docs/it/api/purchases/).

Quando un acquisto approvato ha una cronologia delle categorie, `report.classifications` comprende tutta la sequenza osservata al momento dell’esportazione per gli acquisti inclusi. Un vecchio prospetto o un acquisto da classificare può non avere voci. Una categoria riaperta compare tra le anomalie `supplier_classification`. Restano invariati l’originale, l’approvazione, il debito e i prospetti precedenti.

Il controllo senza rete verifica riferimenti, sequenza, impronte delle voci e questioni aperte. `purchase_costs` raggruppa gli acquisti con data nel mese selezionato, compresi quelli da classificare (`unclassified`) o da rivedere (`review`). Nel confronto tra due prospetti, `change.purchase_gross` indica la variazione del totale dei documenti per categoria. Una nuova attribuzione può spostare la spesa tra categorie senza modificare i pagamenti. Vedi [controllo degli acquisti](/docs/it/api/purchases/).
