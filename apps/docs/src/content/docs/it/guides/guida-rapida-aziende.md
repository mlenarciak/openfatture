---
title: Da dove cominciare
description: Scegli quale ambiente usare, scopri dove restano i dati e trova la guida adatta al tuo obiettivo.
sidebar:
  order: 1
---
Per provare una fattura in regime forfettario hai due possibilità. Puoi usare l’area di test del servizio ospitato con un invito oppure avviare l’app sul tuo computer. Se vuoi solo esplorare le schermate, c’è anche la demo pubblica.

| Obiettivo | Dove andare | Dove restano i dati |
| --- | --- | --- |
| Esplorare la demo con esempi già pronti | **Prova la demo** su `/demo`, se attiva | Nel browser. Il ripristino elimina le modifiche della demo. |
| Configurare un’attività con un invito | `/signup`, poi `/login` | Nel servizio ospitato. Il profilo di test è separato dai dati operativi. |
| Provare l’app RF19 insieme all’API | `npm run dev:pilot` nella cartella del progetto | Nella memoria del server locale, condivisa da chi lo usa. Si svuota al riavvio del server. |

Usa dati di prova. Il calcolatore sulla pagina iniziale mostra come cambiano gli importi. Non crea un cliente o una fattura. La demo pubblica ha esempi di incassi e funzioni diverse dall’area RF19. Le modifiche non passano da un ambiente all’altro.

Per una S.r.l. [verifica IVA, bollo e sezionali](/docs/it/guides/srl/) con tre esempi di fatturazione societaria.

Per seguire più clienti o invitare un collaboratore, consulta [Persone e vista studio](/docs/it/guides/team-e-studio/).

Prima di usare la produzione, [verifica la conservazione per ogni partita IVA](/docs/it/guides/conservazione/). La guida spiega come aderire al servizio gratuito dell’Agenzia delle Entrate e controllare il pregresso.

## Se emetti fatture

1. Segui la [registrazione e configurazione](/docs/it/guides/registrazione-e-configurazione/). Per l’attività ti servono i dati fiscali, la gestione previdenziale e la numerazione.
2. In **Inizio** verifica nome dell’attività e modalità di prova. Se hai accesso a più attività, seleziona quella desiderata prima di entrare in **Clienti**, **Fatture** o **Profilo**.
3. Per il cliente prepara l’indirizzo e gli identificativi pertinenti. Se hai un **codice destinatario** o una PEC usa il campo di recapito corrispondente. Segui l’[esempio completo da 1.000 €](/docs/it/guides/forfettario/).
4. Controlla la cronologia della singola fattura. Il [ciclo della fattura](/docs/it/guides/invoice-lifecycle/) spiega come distinguere bozza, invio in corso, scarto e mancata consegna.

Se trovi solo comandi di lettura controlla il tuo ruolo. Se dopo l’accesso vedi un’area precedente con funzioni diverse, controlla account e ambiente. Non duplicare l’attività per tentare di recuperare una fattura mancante.

## Se integri o gestisci il servizio

- [Fai una chiamata locale con Node.js o curl](/docs/it/api/quickstart/) e confronta l’esito nell’app.
- [Consulta operazioni e schemi](/docs/it/api/reference/) oppure cerca una voce nelle [tabelle FatturaPA](/docs/it/reference/codes/).
- Per un’installazione autonoma, distingui [codice di un fornitore e canale proprio](/docs/it/guides/self-hosting-and-sdi/). Un profilo di prova non registra alcun indirizzo telematico all’Agenzia delle Entrate.
- Prima di un collaudo con sistemi esterni leggi la [lista dei controlli SdI](/docs/it/guides/sdi-integration-testing/). La simulazione locale non richiede accreditamento e non attiva l’invio in produzione.
