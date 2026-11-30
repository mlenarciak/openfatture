---
title: 'La guida rapida per la tua azienda'
description: "Le due strade per un'azienda che gestisce OpenFatture sui propri server: il codice di un fornitore o un proprio canale SdI."
banner:
  content: "<strong>Da aggiornare.</strong> Questa guida è stata migrata così com'era dal repository e sarà riscritta con le nuove guide utente. Le istruzioni del portale possono essere cambiate."
migrated_from: docs/guida-rapida-aziende.md
fiscal: true
last_reviewed: 2026-11-12
sources:
  - https://www.fatturapa.gov.it/it/SistemaAccreditamento/processo-per-nuovo-accreditamento/
  - https://accreditamento.fatturapa.gov.it/
  - https://ivaservizi.agenziaentrate.gov.it/
  - https://www.agenziaentrate.gov.it/portale/servizi-massivi-sdicoop
---
Vuoi gestire OpenFatture sui tuoi server? Puoi farlo sia usando il canale di un fornitore, sia preparando un tuo canale SdI. Le due scelte richiedono attività diverse.

## Vuoi solo ricevere le fatture con un fornitore?

1. Chiedi al fornitore il suo **codice destinatario di 7 caratteri**.
2. Accedi a [Fatture e Corrispettivi](https://ivaservizi.agenziaentrate.gov.it/) con un'utenza autorizzata per la tua azienda.
3. Seleziona l'azienda corretta.
4. Cerca **Registrazione dell'indirizzo telematico dove ricevere tutte le fatture elettroniche**.
5. Inserisci il codice del fornitore, conferma e verifica il messaggio di registrazione.
6. Comunica il codice ai fornitori e verifica la ricezione con il gestore del canale.

Questa operazione registra un indirizzo di ricezione. Per ottenere un codice assegnato al tuo canale, segui il percorso successivo.

## Vuoi un codice per un canale gestito dalla tua azienda?

Coinvolgi chi gestisce i tuoi sistemi informatici. Servono un servizio di ricezione, certificati e una persona incaricata della sua manutenzione.

1. Verifica l'abilitazione dell'azienda ai servizi telematici dell'Agenzia e l'autorizzazione dell'operatore.
2. Apri il [Sistema di Accreditamento](https://accreditamento.fatturapa.gov.it/).
3. Avvia la procedura per un canale Web Service abilitato alla **ricezione**, oppure SFTP.
4. Compila i dati dell'azienda, dell'accordo e dei referenti. Segui le istruzioni del portale per i certificati.
5. Completa i test tecnici, prendi visione dell'accordo e richiedi il passaggio in produzione.
6. Quando il canale di ricezione è attivo in produzione, richiedi i codici destinatario B2B dal sistema.
7. Registra il codice assegnato in Fatture e Corrispettivi, come spiegato sopra.

Il codice B2B ha **7 caratteri**. Il codice ufficio della Pubblica Amministrazione ne ha **6**. Il codice identifica il canale di ricezione; più aziende possono usare lo stesso canale di un fornitore.

Fonte: [procedura ufficiale di accreditamento](https://www.fatturapa.gov.it/it/SistemaAccreditamento/processo-per-nuovo-accreditamento/), verificata il 12 novembre 2026. Usa il portale corrente: le vecchie guide con invio di uno ZIP firmato tramite PEC descrivono una procedura precedente.

## Vuoi scaricare dati storici in massa?

I servizi massivi richiedono un'abilitazione distinta. In **Consultazione → Censimento canali per forniture massive**, abilita il provider per la tua azienda. Verifica le deleghe e organizza la firma qualificata delle richieste. Alcuni download di fatture ricevute valgono come **presa visione**: concorda il flusso con chi segue la contabilità.

Leggi i [requisiti ufficiali SMTS](https://www.agenziaentrate.gov.it/portale/servizi-massivi-sdicoop) e la [guida completa (in inglese)](/docs/en/guides/self-hosting-and-sdi/).

## Cosa deve configurare il tuo tecnico in OpenFatture?

- Per una sola azienda: `MULTI_TENANT=false` e `SELF_HOSTED_COMPANY_ID` uguale all'identificativo dell'azienda creata nell'app.
- Per più aziende: `MULTI_TENANT=true`. Ogni utente deve avere una specifica autorizzazione per ciascuna azienda.
- Su AWS, CDK genera la corrispondente configurazione dell'interfaccia. Accesso e autorizzazioni restano obbligatori in entrambe le modalità.

In questa versione puoi preparare documenti, registrare incassi e salvare richieste interne. Nell'ambiente operatore verificato è ora pubblicato un ricevitore SdI separato, limitato ai **test in ingresso**: protegge il trasporto e conserva i file di prova in un'area isolata. Il certificato server è installato; il client in uscita è verificato ma non utilizzato, perché il trasmettitore non è attivo.

Il servizio ha superato i controlli sul certificato server e il rifiuto di chiamanti non autorizzati. Non sono ancora stati documentati un collegamento autenticato dell'Agenzia, una conferma di ricezione o una consegna effettiva nell'archivio AWS. L'operatore autorizzato deve registrare/verificare gli EPR di test, controllare la configurazione di revoca dei certificati (la CRL non è ancora installata) e concordare la prova con l'Agenzia. Gli indirizzi completi e i metadati dei certificati sono disponibili solo all'amministratore dell'azienda assegnata al canale.

Invio delle fatture, servizi massivi remoti, importazione e riconciliazione fiscale nell'app, firma qualificata e conservazione a norma restano da completare. La produzione è disabilitata: l'installazione non accredita automaticamente un canale e non genera un codice. Consulta lo [stato dei test SdI (in inglese)](/docs/en/guides/sdi-integration-testing/) prima di programmare una prova.

Per installare l'app: [istruzioni tecniche](https://github.com/mlenarciak/openfatture#readme). Per i passaggi dettagliati, i ruoli e la risoluzione dei problemi: [guida completa (in inglese)](/docs/en/guides/self-hosting-and-sdi/).
