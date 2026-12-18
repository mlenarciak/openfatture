---
title: Prima di provare l’integrazione SdI
description: Esegui i controlli offline, distingui il simulatore dal canale TEST esterno e raccogli le evidenze del collaudo.
sidebar:
  order: 6
fiscal: true
last_reviewed: 2026-12-15
sources:
  - https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html
  - https://www.fatturapa.gov.it/export/fatturazione/sdi/ws/trasmissione/v1.1/SDICoop_trasmissione_v1.1.pdf#page=5
  - https://www.fatturapa.gov.it/export/documenti/Servizi_Massivi_Specifiche_Tecniche_v1.1.pdf#page=4
  - https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/index.html
---
**I controlli di questa guida si svolgono offline o sul canale TEST autorizzato. Non attivano l’invio in produzione.**

Una fattura indicata come **Consegnata** nella [prova RF19](/docs/it/guides/forfettario/) è passata dal simulatore OpenFatture. L’app non ha recapitato un XML a un sistema esterno. Il collaudo di interoperabilità SdICoop è un’attività distinta dell’operatore. I controlli locali qui sotto non richiedono credenziali esterne.

## Scegli la prova

| Prova | Cosa verifica | Cosa resta da verificare |
| --- | --- | --- |
| Controlli locali sui file | Schemi, impronte dei riferimenti, alcune regole e risultati attesi degli esempi | Anagrafi esterne, titolo per operare e accettazione |
| [Pilota API](/docs/it/api/quickstart/) | Cliente, bozza, numerazione, XML, tentativo in coda e ricevute simulate | Canale reale, disponibilità e gestione delle ricevute |
| SdICoop TEST diretto | Strumento dell’operatore e ricevitore separato per file e notifiche di prova | Scambio autorizzato, riscontro sul portale e riconciliazione completa |
| Fornitore | Contratto e ambiente di prova del fornitore | Connettore, abbinamenti, riconciliazione e autorizzazioni per ogni attività |
| Servizi massivi SMTS | Bozze locali e contratti di riferimento | Firma delle richieste, deleghe, interrogazioni, scarico e gestione degli archivi |

La [guida dell’Agenzia delle Entrate](https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html) spiega il recapito tramite SdI. Le introduzioni alla [trasmissione SdICoop](https://www.fatturapa.gov.it/export/fatturazione/sdi/ws/trasmissione/v1.1/SDICoop_trasmissione_v1.1.pdf#page=5) e ai [servizi massivi](https://www.fatturapa.gov.it/export/documenti/Servizi_Massivi_Specifiche_Tecniche_v1.1.pdf#page=4) descrivono famiglie di servizi diverse. Questi riferimenti introduttivi non determinano le versioni da usare per un nuovo accreditamento. Conferma kit e procedura aggiornati sul [portale ufficiale](https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/index.html) con il [gestore del canale](/docs/it/guides/self-hosting-and-sdi/).

## Esegui i controlli offline

Servono il progetto, Node.js 22.12 o successivo, npm e Python 3.12. L’installazione può scaricare dipendenze. Usa una copia pulita del progetto e un ambiente virtuale dedicato. Le verifiche usano campioni locali.

```sh
npm ci --ignore-scripts
npm run deps:install-scripts -- --rebuild
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install -r scripts/sdi-requirements.txt
npm run sdi:check
npm run test:integration
npm run fatturapa:oracle
```

| Comando | Risultato da verificare |
| --- | --- |
| `sdi:check` | Nel rapporto JSON offline `status` vale `pass`. Controlla se singole verifiche sono state omesse o non superate. |
| `test:integration` | Le prove Python terminano con `OK` e comprendono esportazione e casi negativi. Se manca lxml verifica le prove saltate. |
| `fatturapa:oracle` | Ogni esito degli schemi coincide con il risultato previsto nel manifesto, inclusi i file volutamente errati. |

Per controllare un singolo esempio esegui il comando dalla cartella principale.

```sh
python3 -B scripts/sdi-preflight.py --xml tests/integration/fixtures/draft-invoice-synthetic.xml --schema invoice
```

Lo schema storico di riferimento è solo una parte delle verifiche. Per i casi divisi per versione consulta `packages/fatturapa/test/fixtures/manifest.json`. L’opzione aggiuntiva `--require-sandbox-ready` verifica se il percorso esterno completo è pronto. Il codice di uscita 2 è previsto finché mancano quei prerequisiti, anche quando i controlli locali hanno esito positivo.

## Prova le notifiche in locale

Usa una fattura nuova per ogni prova. Con la [guida API alle fatture](/docs/it/api/invoices/) confronta consegna (`RC`), mancata consegna (`MC`), scarto (`NS`) e invio fallito (`TF`). Per una notifica differita attendi `submitted`, anticipa l’esito una volta e controlla la fattura e i suoi tentativi. Verifica tutti i punti seguenti.

- L’XML contiene la dicitura di prova e il totale documento approvato.
- Il primo POST accoda un solo tentativo. Le letture successive controllano lo stato senza creare altri invii.
- La correzione dopo lo scarto conserva ID, numero e data e registra un altro tentativo.
- Un esito inatteso o una richiesta di intervento ferma i tentativi automatici. Cambiare l’identificativo del cliente per forzare una ricevuta invalida la prova.
- Una seconda attività non può leggere i dati della prima. Un utente con accesso in sola lettura non può modificarli.

## Collaudo di interoperabilità SdICoop

L’operatore del canale verifica casi assegnati e riscontri sul portale prima di qualunque comunicazione esterna. Il resoconto di installazione di novembre è storico. Il progetto registra una sostituzione del certificato di prova nel kit di dicembre. Nessuno dei due documenti certifica lo stato attuale del servizio. Conserva con il resoconto di installazione la decisione dell’operatore e le verifiche di disponibilità, attendibilità e revoca.

1. Verifica soggetto, titolo per operare, direzioni abilitate, indirizzi TEST autorizzati e piano di collaudo attuale. Separa dati di prova, identità di firma e credenziali di produzione.
2. Controlla il ricevitore separatamente. L’API dell’app riceve JSON. Il ricevitore SOAP separato mette in quarantena gli oggetti di prova in arrivo. Un controllo di disponibilità da solo non prova l’arrivo di fattura e notifica.
3. Per ogni caso assegnato riconcilia tentativo, riferimento del file, orario, ricevuta e stato del portale. Il piano può includere `WSR01` per la ricezione, `WST02` per la consegna, `WST04` per la mancata consegna e `WST01` per lo scarto. Tratta una risposta incerta come pendente finché non viene riconciliata.
4. Registra evidenze e problemi aperti. Non copiare nei ticket chiavi private, collegamenti firmati, dati fiscali reali o credenziali. Nel repository `docs/sdi-interoperability.md` contiene l’appendice tecnica per l’operatore. `infra/SDI-TEST-GATEWAY.md` descrive il ricevitore.

Mantieni disabilitata la produzione finché i responsabili non hanno verificato separatamente accreditamento, abbinamento a cliente e canale, duplicati, ripristino, monitoraggio, riconciliazione contabile e conservazione a norma. Né la verifica locale né uno scambio TEST riuscito attestano queste condizioni.
