---
title: Installazione autonoma e codice destinatario SdI
description: Scegli il canale di ricezione, distingui gli identificativi e configura l’accesso per una o più attività.
sidebar:
  order: 5
fiscal: true
last_reviewed: 2026-12-15
sources:
  - https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html
  - https://www.fatturapa.gov.it/export/documenti/Specifiche_tecniche_del_formato_FatturaPA_V1.3.1.pdf#page=9
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.3/Rappresentazione-tabellare-fattura-ordinaria.pdf#page=1
  - https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/index.html
---
:::caution[Per chi amministra l’attività]
Gestire OpenFatture sui propri server e gestire un canale verso il Sistema di Interscambio (SdI) sono decisioni distinte. L’area di prova non registra un indirizzo telematico e non attiva un canale di produzione. Per provare una fattura usa il [pilota locale](/docs/it/api/quickstart/).
:::

## Scegli chi gestisce la ricezione

| Obiettivo | Percorso | Cosa conservare |
| --- | --- | --- |
| Ricevere tramite un fornitore | Richiedi il codice destinatario del fornitore e concorda come accedere ai file | Accordo, abbinamento verificato all’attività, accesso alle fatture e alle ricevute |
| Gestire un canale proprio | Nomina un operatore autorizzato sul portale e un responsabile tecnico per accreditamento, disponibilità e ripristino | Canale abilitato alla ricezione, accordo, codice assegnato, ricezione e riconciliazione verificate |
| Offrire un’area di prova a più persone | Configura i ruoli e verifica i limiti di accesso | Prove di appartenenza e isolamento. Per una simulazione locale non serve modificare il canale |

La [guida dell’Agenzia delle Entrate](https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html) spiega il recapito, la registrazione di un indirizzo e il ruolo degli intermediari. Per i passaggi aggiornati consulta l’[assistenza ufficiale del portale](https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/index.html). Questa guida non attesta lo stato di accreditamento di una singola organizzazione.

## Distingui gli identificativi

- La **partita IVA** identifica la posizione IVA. `cmp_…` identifica un’attività all’interno dell’API OpenFatture.
- Il **codice destinatario** di sette caratteri identifica il canale di ricezione B2B. Può essere quello di un fornitore. Non inserire la partita IVA in questo campo.
- Il **codice ufficio** di sei caratteri individua l’ufficio destinatario di una fattura verso la Pubblica Amministrazione. Le [specifiche del formato](https://www.fatturapa.gov.it/export/documenti/Specifiche_tecniche_del_formato_FatturaPA_V1.3.1.pdf#page=9) e la [tabella della fattura ordinaria](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.3/Rappresentazione-tabellare-fattura-ordinaria.pdf#page=1) distinguono i due casi.

Per una fattura emessa usa il recapito **del cliente**. L’indirizzo preferito **della tua attività** per le fatture ricevute si registra separatamente sul portale. Non registrare mai i codici del simulatore.

## Usa un fornitore

1. Verifica quale soggetto, canale e servizio rientrano nell’accordo. Chiedi come recuperare originali, metadati di consegna, rettifiche e storico.
2. L’operatore autorizzato seleziona il contribuente in [Fatture e Corrispettivi](https://ivaservizi.agenziaentrate.gov.it/) e controlla l’indirizzo di ricezione. Prima di una modifica autorizzata registra il valore precedente. Segui la procedura di registrazione vigente e conserva la conferma.
3. Concorda la data del passaggio. Controlla la ricezione rispetto al riferimento del fornitore, riconcilia il canale vecchio e quello nuovo e identifica chi può ripristinare il servizio. Verifica a parte la conservazione a norma.
4. Verifica l’integrazione applicativa richiesta. Questa versione non offre un connettore generico in produzione verso un fornitore. La migrazione da Fatture in Cloud avviene tramite file. OpenFatture non chiama la sua API.

## Gestisci un canale diretto

Accedi al [Sistema di Accreditamento](https://accreditamento.fatturapa.gov.it/) con l’operatore autorizzato. Verifica organizzazione, incarico, direzione dello scambio e piano di collaudo vigente prima di programmare una modifica. Un ruolo nell’app non attribuisce una delega sul portale.

Il gruppo tecnico prepara le interfacce di trasporto, custodisce le credenziali, gestisce rinnovi e revoche dei certificati e organizza monitoraggio, ripristino e riconciliazione di ogni file e notifica. L’API JSON dell’app non riceve messaggi SOAP SdICoop. Il ricevitore **TEST** separato del progetto mette i file di prova in quarantena senza importare fatture nell’area di lavoro.

Segui la procedura attuale del portale per collaudo, accordo di servizio e attivazione. Per un canale di ricezione, la richiesta del codice B2B e la registrazione del recapito del contribuente sono due passaggi distinti. Prima di trasferire i fornitori, verifica direzione abilitata, ricezione effettiva, elaborazione e accesso agli originali. Consulta la [lista dei controlli](/docs/it/guides/sdi-integration-testing/).

## Configura OpenFatture per una o più attività

Queste opzioni riguardano l’area precedente `/api`. Il server impone il vincolo sull’attività e verifica l’accesso. Nascondere un controllo nell’interfaccia non limita i permessi.

| Impostazione | Più attività | Singola attività |
| --- | --- | --- |
| API `MULTI_TENANT` | `true` (predefinito) | `false` |
| API `SELF_HOSTED_COMPANY_ID` | Ometti | Obbligatorio, per esempio `company_demo` in locale |
| Web `features.multiTenant` | `true` | `false` |
| Contesto CDK | `-c multiTenant=true` | `-c multiTenant=false` e `-c selfHostedCompanyId=company_acme` |

Cambiare le opzioni non sposta, unisce o elimina dati. Verifica separatamente le autorizzazioni della persona autenticata. L’API `/v1` usa i propri [ruoli su account e attività](/docs/it/api/requests/). Controlla le appartenenze con `GET /v1/me` e prova con una seconda attività. Non usare l’opzione dell’area precedente per limitare `/v1`. Il comando temporaneo `dev:pilot` ignora le impostazioni del servizio ospitato per archiviazione e vincolo di attività.

## Se manca una fattura

| Sintomo | Primo controllo |
| --- | --- |
| Attività assente sul portale | Contribuente scelto e incarico dell’operatore |
| Impossibile richiedere un codice | Direzione di ricezione, stato del canale e permessi |
| Il fornitore usa ancora il vecchio servizio | Indirizzo registrato, data del passaggio e dati di recapito originali |
| La fattura compare solo presso il fornitore | Presenza di una procedura di importazione e riconciliazione |
| Area di lavoro vuota | Ambiente, accesso all’attività e modalità |
| Richieste massive in attesa di configurazione | SMTS richiede un’integrazione separata, autorizzazioni e firma. Le richieste locali restano bozze. |

Non inserire chiavi private, credenziali personali o codici di firma nei ticket o nell’interfaccia web. Prima di un passaggio identifica il referente aziendale, il responsabile tecnico e il referente contabile.

<a href="/docs/en/guides/self-hosting-and-sdi/" hreflang="en" lang="en">Self-hosting and your own SdI recipient code</a>
