---
title: Registrazione e prima configurazione
description: Distingui invito, conferma e accesso. Configura l’attività, riprendi le risposte e risolvi gli errori più comuni.
sidebar:
  order: 2
---
La registrazione al servizio ospitato richiede un invito durante il pilota. Se vuoi provare l’app senza un invito, scegli uno degli [ambienti di prova](/docs/it/guides/guida-rapida-aziende/). Nella prova locale con `npm run dev:pilot` parti direttamente dalla configurazione.

## Registrati e accedi

1. Apri **Crea il tuo account** (`/signup`) e inserisci il codice d’invito completo, la tua email e una password di almeno 12 caratteri, senza spazi iniziali o finali. Se manca il collegamento, la registrazione potrebbe essere disattivata in questo ambiente.
2. Leggi i termini di servizio, l’accordo sul trattamento dei dati e l’informativa privacy. Se accetti, compila entrambe le caselle, compresa l’approvazione separata delle clausole della sezione 15, e scegli **Crea l’account**.
3. In **Controlla la tua email** inserisci le sei cifre ricevute con l’email di conferma. Puoi incollarle con spazi. Scegli **Conferma l’email**. Se il messaggio non arriva, controlla la posta indesiderata e chiedi un nuovo codice. Usa sempre l’ultimo ricevuto per questo passaggio.
4. Scegli **Accedi e continua** e usa lo stesso indirizzo nella pagina di accesso. Se ti chiede un codice, apri la **nuova email di accesso**. Il codice di conferma è già stato usato.
5. Se l’app chiede di accettare i testi legali, aprili e controlla la versione. Puoi confermare e proseguire oppure uscire.

| Se vedi | Come procedere |
| --- | --- |
| Invito non valido o scaduto | Verifica di avere copiato tutto il codice. Se avevi già creato l’account, completa la verifica o accedi. |
| Email già registrata | Usa il passaggio per inserire il codice già ricevuto oppure accedi da `/login` se l’indirizzo è confermato. |
| Codice scaduto o errato | Controlla l’indirizzo, la fase e l’ultimo messaggio. Richiedi il codice dalla schermata in cui ti trovi. |
| Troppi tentativi | Attendi prima di riprovare. Non continuare a richiedere nuovi codici. |

Non comunicare a terzi password, codici d’invito, codici temporanei o link di accesso.

Hai ricevuto l’invito a un’attività? Puoi accettarlo prima di configurare la tua. Consulta [Persone e vista studio](/docs/it/guides/team-e-studio/).

## Crea una sandbox per sviluppatori

Scegli **Sto integrando OpenFatture (sviluppatore)**. Se richiesto, dai un nome all’account e seleziona uno o più profili di prova. Ogni profilo selezionato crea una sandbox diversa con dati fiscali inventati. Una sandbox resta in modalità test e non si può trasformare in un’attività reale.

Scegli **Crea le sandbox**, poi **Apri Sviluppatori** accanto al profilo che vuoi usare. Genera una [chiave di test](/docs/it/api/keys/) e verifica l’ID dell’attività prima di importare dati. Per riaprire una sandbox usa **Studio**.

## Scegli chi fattura

Se configuri una società italiana in regime ordinario RF01 scegli **Società a responsabilità limitata (S.r.l. o S.r.l.s.)**. Per una persona fisica in regime RF19 scegli **Partita IVA forfettaria**. Le voci contrassegnate come non disponibili non aprono la configurazione. Se hai dubbi sulla scelta, controlla i dati di apertura con il commercialista.

### Società in regime ordinario

Per esercitarti con dati inventati, scegli il profilo SRL nel percorso sviluppatore. Quando crei la società reale, prova e produzione ricevono copie separate del profilo e lo stesso numero iniziale per il sezionale predefinito `FV`. Le modifiche e i numeri assegnati in prova lasciano invariati il profilo e i contatori di produzione.

1. In **Dati della società** scegli la forma giuridica. Dalla visura riporta denominazione, partita IVA e codice fiscale della società, sede legale, provincia e numero REA, capitale versato, soci e stato della società. Inserisci l’email operativa e la PEC. Verifica gli identificativi e la denominazione prima di creare il profilo.
2. In **Impostazioni delle fatture** controlla aliquota IVA predefinita, esigibilità e addebito del bollo. Puoi indicare un IBAN. Lascia disattivati i regimi aggiuntivi finché il commercialista non ne conferma l’uso. Se abiliti RF11 o RF18 dovrai comunque scegliere il regime su ciascuna fattura interessata.
3. Per il sezionale iniziale `FV` indica il **prossimo numero libero** dell’anno, da 1 a 999999999. Se l’ultima fattura è la 36, inserisci `37`. Verifica anche le fatture già numerate e in attesa di esito nel gestionale precedente.
4. Dopo la creazione, per provare una numerazione separata apri **Profilo → Sezionali di prova → Aggiungi sezionale**. Per ottenere `0017/01` scegli l’anno, inserisci `01` come codice, `17` come prossimo numero e `4` come cifre minime. Indica l’ultima data di emissione e la prima data consentita, se pertinenti. Scegli il sezionale nell’editor. Il numero mostrato è una previsione fino alla finalizzazione.

L’area di lavoro e i nuovi sezionali sono in modalità test. Per confrontare XML, totali e numeri, segui la [guida API per le S.r.l.](/docs/it/guides/srl/). Prima di inviare fatture reali, verifica separatamente il profilo e i contatori di produzione e controlla i requisiti di [attivazione SdI](/docs/it/api/sdicoop/).

Con i [permessi del team](/docs/it/guides/team-e-studio/) puoi separare preparazione, numerazione e invio. Chi prepara le bozze usa `invoices:write`. Aggiungi `company:read` per consultare i regimi configurati o i dati bancari. Questo permesso apre l’intero profilo. Chi verifica e finalizza usa `invoices:issue`. Per controllare e inviare il documento numerato servono `invoices:read` e `invoices:send`. Per creare una nota di credito o debito collegata servono sia la scrittura sia l’invio.

### Identità fiscale in regime forfettario

Inserisci la partita IVA italiana di 11 cifre, anche con prefisso `IT`, il codice fiscale personale, nome, cognome e domicilio fiscale. Mantieni gli zeri iniziali del CAP e indica la sigla di due lettere della provincia. Scegli professionista o impresa e controlla l’email dell’attività, che può differire da quella di accesso.

I controlli di formato non verificano la titolarità. Se il codice fiscale non sembra corrispondere al nome, confronta i dati con i documenti senza cambiare arbitrariamente le lettere.

### Come fatturi in regime forfettario

- Scegli la gestione previdenziale. Con la Gestione separata, se sei un professionista, puoi indicare se aggiungere la rivalsa. Con una cassa seleziona il codice e l’eventuale percentuale, per esempio `4` o `4,50`. Per una cassa sanitaria rispondi anche alla domanda sulle prestazioni.
- Specifica se vuoi addebitare al cliente il bollo quando si applica. Apri **Perché?** per capire come cambia l’anteprima. Se cambi attività o gestione, ricontrolla le scelte dipendenti.
- Indica il **prossimo numero libero**, da 1 a 999999999, per la serie iniziale dell’anno. Se vuoi, aggiungi l’IBAN predefinito. Il controllo formale non verifica il conto.

## Riprendi o correggi

Le risposte sono temporanee e legate a questa scheda del browser e all’utente. Tornando all’inizio puoi scegliere **Riprendi la configurazione** oppure **Cancella le risposte** e confermare. Se il browser non consente il salvataggio, l’app ti avvisa. Completa i passaggi senza ricaricare. Non contare su un’altra scheda o su un altro dispositivo per recuperare i dati.

Nel riepilogo scegli l’account a cui assegnare l’attività se ne possiedi più di uno. Usa **Correggi** per tornare al campo. Controlla identità, impostazioni fiscali, bollo, IBAN e numero prima di scegliere **Crea la mia attività**. Se la connessione cade, controlla se l’attività compare già in **Inizio** prima di ricominciare.

Alla creazione, l’app cancella le risposte temporanee. L’area di lavoro si apre in modalità test. Scegli **Crea la prima fattura**. Se hai scelto il forfettario, segui la [prova RF19](/docs/it/guides/forfettario/). In **Profilo** puoi rivedere le impostazioni. Identità e numerazione restano protette. Se manca il comando di modifica, verifica attività e ruolo. Se qualcun altro ha salvato nel frattempo, ricarica la versione aggiornata e riapplica solo le modifiche necessarie.

## Prima della prima fattura in produzione

Prima di usare la produzione, [verifica la conservazione per ogni partita IVA](/docs/it/guides/conservazione/). La guida spiega come aderire al servizio gratuito dell’Agenzia delle Entrate e controllare il pregresso.
