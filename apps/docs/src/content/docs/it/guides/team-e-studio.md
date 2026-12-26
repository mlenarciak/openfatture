---
title: Persone e vista studio
description: Invita collaboratori e commercialista, separa le bozze dall’invio, passa dalla tua partita IVA alle attività dei clienti e controlla gli accessi.
sidebar:
  order: 2.5
---
Con lo stesso accesso puoi gestire la tua partita IVA, amministrare una società e seguire un’altra attività come commercialista. Il ruolo indicato accanto al nome vale **solo per quell’attività**.

## Accetta l’invito di un cliente

1. Chiedi al cliente di invitare l’indirizzo che usi per accedere. L’invito dura fino a sette giorni. Se l’accesso termina prima, scade anche l’invito. Controlla sia il termine per accettare sia quello per accedere. L’eventuale email contiene un collegamento alla pagina di accesso, senza codici.
2. Accedi da `/login` con lo stesso indirizzo verificato. Se devi registrarti durante il progetto pilota serve anche un [codice di registrazione](/docs/it/guides/registrazione-e-configurazione/).
3. Controlla attività e ruolo in **I tuoi inviti**, nella pagina **Inizio**, in **Studio** o sopra le opzioni di configurazione se è la prima attività. Scegli **Accetta e apri**. Rifiuta gli inviti che non riconosci. Puoi entrare anche prima di configurare la tua partita IVA.
4. Apri **Studio** per passare da un cliente all’altro. Cerca per nome o ID attività oppure filtra per ruolo. Scegli **Apri** e controlla nome e ruolo prima di lavorare. Per inserire la tua partita IVA scegli **Aggiungi un’altra attività**.

Studio mostra fino a otto attività per pagina. Il riepilogo annuale mostra bozze, situazioni da verificare e totale dei documenti numerati. I dati di prova e di produzione rimangono separati. Tra le situazioni da verificare rientrano gli scarti e gli invii falliti. Il totale include i documenti numerati con questi esiti, esclude bozze e annullamenti e non misura gli incassi. Controlla eventuali avvisi di risultati parziali. I dati riservati o non disponibili non vengono conteggiati come zero.

### Controlla il lavoro in sospeso per un cliente

I commercialisti trovano i controlli in sospeso nella pagina iniziale. In Studio ogni attività mostra i controlli che puoi consultare. In produzione vedi subito l’attività selezionata. Per un altro cliente attivo scegli **Mostra dati di produzione** per verificare l’accesso e leggere i conteggi. Per aprire i documenti potresti dover confermare anche il passaggio all’attività del cliente. Le attività di sola prova non hanno dati di produzione.

- **Anomalie di invio** apre l’elenco dei casi da seguire. Distingue quelli da assegnare dai casi già presi in carico. Un invio fallito o in ritardo può comparire anche se riguarda un anno precedente.
- **Controlli sugli acquisti** apre la ricerca. Filtra per stato o categoria di spesa. Il conteggio dei metadati mancanti riguarda i file. Un file può contenere più documenti in attesa o sospesi. Le categorie da verificare riguardano gli acquisti approvati. I conteggi possono sovrapporsi.
- **Conteggio parziale** indica che restano pagine da esaminare. Scegli **Conta la pagina successiva** fino alla fine. Anche all’ultima pagina i file incompleti possono avere altri documenti. Dopo una modifica scegli **Aggiorna conteggi** per ripartire dalla prima pagina. Verifica l’originale prima di decidere.

### Se non trovi un cliente

- **Non è arrivata la notifica.** Scegli **Aggiorna** in **I tuoi inviti** o ricarica la pagina se il riquadro non è visibile. Verifica che il cliente abbia invitato l’indirizzo verificato che usi per accedere. L’email è facoltativa. Se l’indirizzo è errato, chiedi al cliente di ritirare l’invito e crearne uno nuovo.
- **Vedi l’invito ma non riesci ad accettarlo.** Un invito scaduto o ritirato non è più valido. La persona o la chiave di gestione che lo ha creato deve avere ancora i permessi necessari. Se l’attività è già presente in Studio, chiedi al titolare di modificare il tuo accesso.
- **Vedi l’attività ma mancano gli importi.** Rimuovi eventuali filtri per ruolo, apri l’attività corretta e verifica il tuo ruolo. Per un collaboratore con permessi personalizzati il titolare può abilitare la lettura delle fatture. Aggiorna Studio dopo la modifica. L’app controlla i permessi anche quando torni sulla pagina e ogni minuto mentre la pagina è attiva.

Per gli studi con molti clienti, la casella mostra fino a 100 inviti in attesa. Studio considera fino a 1.000 appartenenze ad account e attività per persona e fino a 1.000 attività per ogni account amministrato.

## Prepara il riepilogo dei controlli via API

Leggi un’azienda e una modalità per volta. Le richieste GET restituiscono i conteggi senza nomi dei fornitori, identificativi di documenti o persone, importi e originali. Servono gli stessi permessi di lettura richiesti per consultare i documenti.

| Richiesta | Permesso | Conteggio |
| --- | --- | --- |
| [GET /v1/purchase_inbox/summary](/docs/it/api/operations/get-purchase-inbox-summary/) | `received_invoices:read` | `pending` e `held` riguardano i controlli in attesa e sospesi. `unclassified` e `reopened` riguardano le categorie degli acquisti approvati. |
| [GET /v1/transmission_exceptions/summary](/docs/it/api/operations/get-transmission-exception-summary/) | `invoices:read` | `open` indica i casi da assegnare, `acknowledged` quelli già presi in carico. I motivi ripartiscono gli stessi casi irrisolti, inclusi gli avvisi al cliente ancora da documentare dopo una mancata consegna. |

Ogni risposta copre **una pagina**. Un file ricevuto può contenere più corpi o richiedere un solo controllo complessivo. `missing_metadata` conta i file senza riferimento ai metadati. Se `incomplete_files` è positivo, cerca eventuali altri corpi nelle [fatture ricevute](/docs/it/api/purchases/). Il riepilogo degli invii considera solo le fatture con tentativi di trasmissione, una volta per fattura. Anche una pagina senza anomalie può avere una pagina successiva.

Per la prova con Node.js 22 usa sul server una chiave di test con entrambi i permessi. Con un solo permesso conserva la chiamata corrispondente. In caso di errore o dopo 100 pagine l’esempio si ferma senza restituire un totale parziale.

```js
const token = process.env.OF_TEST_KEY
const company = process.env.OF_COMPANY
if (!token?.startsWith('of_test_') || !/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/.test(company)) throw Error('OF_TEST_KEY / OF_COMPANY')

async function counts(resource) {
  const sums = {}
  const seen = new Set()
  let cursor
  for (let n = 0; n < 100; n++) {
    const url = new URL('https://api.openfatture.com/v1/' + resource + '/summary')
    if (cursor) url.searchParams.set('cursor', cursor)
    const result = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000), headers: {
      Authorization: 'Bearer ' + token, 'OpenFatture-Company': company,
      'OpenFatture-Mode': 'test', 'OpenFatture-Version': '2026-12-01',
    } })
    if (!result.ok) throw Error(String(result.status))
    const row = await result.json()
    if (row.company !== company || row.livemode !== false || row.has_more !== !!row.next_cursor) throw Error('scope / page')
    for (const [field, count] of Object.entries(row.page)) {
      if (!Number.isSafeInteger(count) || count < 0) throw Error('count')
      sums[field] = (sums[field] ?? 0) + count
    }
    if (!row.has_more) return sums
    cursor = row.next_cursor
    if (seen.has(cursor)) throw Error('cursor')
    seen.add(cursor)
  }
  throw Error('incomplete')
}

console.log(await counts('purchase_inbox'))
console.log(await counts('transmission_exceptions'))
```

Tieni separati i cursori per percorso, azienda e modalità. Ogni pagina indica l’ora di osservazione in `observed_at`. Una notifica può cambiare la pagina successiva mentre lavori. Per aggiornare i dati riparti dalla prima pagina. Per ricostruire la chiusura consulta il [prospetto mensile salvato](/docs/it/api/period-exports/).

## Invita una persona e scegli i permessi

Nell’attività interessata apri **Persone → Invita una persona**. Inserisci l’email, scegli un ruolo e controlla i permessi. Puoi richiedere la notifica via email oppure invitare la persona ad accedere direttamente. Se l’email non parte, l’invito resta disponibile nell’app. Ogni attività può creare fino a 20 inviti al giorno, secondo l’ora UTC. Per correggerne uno, ritiralo da **Inviti in attesa** e creane un altro.

| Ruolo | Operazioni disponibili |
| --- | --- |
| Titolare | Controllo completo. Può nominare amministratori, dare la titolarità a chi ha già accettato e creare chiavi di gestione |
| Amministratore | Gestisce dati, chiavi operative e collaboratori. Le nomine di amministratori e titolari spettano al titolare |
| Collaboratore | Solo i permessi scelti. Il modello iniziale permette di preparare bozze e consultare profilo, clienti e catalogo |
| Responsabile fatture | Gestisce clienti, catalogo, bozze, emissione e invio. Può consultare il profilo |
| Commercialista | Consulta profilo, clienti, catalogo e fatture delle attività che gli hanno assegnato questo ruolo |
| Lettore | Consulta gli stessi dati senza modificarli |

L’accesso della persona vale negli **ambienti di prova e reale** dell’attività. Il titolare con delega verificata entra in produzione per l’attività personale RF19 o la [società](/docs/it/guides/srl/) con canale diretto attivo. Nell’area di prova, [Consulta SdI in produzione](/docs/it/guides/srl/#consulta-i-dati-reali-dopo-il-passaggio) apre una finestra separata in sola lettura.

I ruoli aziendali standard possono consultare sia le fatture attive sia i file ricevuti. Per un collaboratore con permessi specifici la ricerca richiede `invoices:read` o la lettura inclusa in `invoices:write` o `invoices:issue`. Il solo invio non consente la ricerca. I file dei fornitori richiedono il permesso separato **Leggi le fatture ricevute** (`received_invoices:read`), escluso dal profilo di sola lettura del collaboratore. Il permesso consente anche di accedere agli originali ricevuti tramite API. Concedilo solo a chi è autorizzato a leggere questi file.

Solo le aziende verificate e abilitate possono inviare fatture reali dall’API ospitata. Una sandbox per sviluppatori ha solo dati di prova. Per limitare un’integrazione a un ambiente, usa una [chiave API con permessi specifici](/docs/it/api/keys/).

### Lavora in produzione con il team

Nella pagina iniziale controlla nome e codice dell’attività, ruolo e scadenza. Scegli **Apri in produzione** per l’attività selezionata. Può farlo chi ha effettuato l’accesso e può consultare almeno una sezione, quando la delega è verificata e il canale diretto è attivo. Un’attività di sola prova non ha un’area di produzione. Il titolare entra direttamente nell’attività abilitata.

Dopo una ricarica della pagina o una modifica dei permessi, ricontrolla l’attività. L’app chiede conferma prima di riaprire una sezione in produzione. Un collegamento senza attività selezionata non concede l’accesso. L’API verifica i permessi a ogni richiesta. Preparazione, numerazione e invio restano passaggi distinti.

Con `received_invoices:read` un collaboratore può consultare soltanto le fatture ricevute. Aggiungi `received_invoices:review` per consentire anche le decisioni sugli acquisti. Non serve l’accesso alle vendite o al profilo fiscale. Per il commercialista scegli il ruolo **Commercialista** in sola lettura e, se serve, imposta la fine dell’incarico.

Per registrare gli esiti commerciali, assegna a un collaboratore solo `quotes:decide`. Può leggere i [preventivi](/docs/it/api/quotes/), vedere i dati personali ed economici di ciascuna offerta, scaricare il PDF e registrare l’esito. Questo permesso da solo non dà accesso alle fatture, alla creazione di bozze o alla rubrica.

### Invita un gruppo

Apri **Persone → Inviti di gruppo**. Inserisci un indirizzo email per riga. Puoi scegliere solo le attività che amministri. Seleziona le attività, un ruolo, gli eventuali permessi per i collaboratori e la scadenza. Ogni indirizzo riceve un invito separato per ciascuna attività selezionata. Crea gruppi distinti se gli incarichi sono diversi. All’inizio sono selezionati i permessi di lettura per attività, clienti, catalogo e fatture. Puoi scegliere fatturazione, singoli permessi per i collaboratori, commercialista o lettore. Gestisci amministratori e titolari una persona alla volta.

Per esempio, per invitare due commercialisti in tre attività seleziona le tre attività e inserisci i due indirizzi. L’anteprima mostra sei righe. Controlla l’ID di ogni azienda e gli ambienti inclusi. Una può avere solo dati di prova, un’altra consentire operazioni in produzione. Gli inviti vengono creati nell’app. Per inviare anche le email seleziona l’opzione. Ogni gruppo può contenere fino a 20 righe. Ogni azienda ha inoltre un limite di 20 inviti complessivi al giorno, calcolato in UTC.

L’anteprima legge le email disponibili, inclusi gli accessi scaduti e gli inviti in attesa. Alcuni accessi precedenti e ruoli dell’account possono essere privi di email. Verificali a parte. Dopo una modifica ripeti il controllo. L’accettazione non può sovrascrivere un accesso esistente. Alla conferma l’app ricontrolla gli elenchi, la sessione e i permessi. Ogni riga è indipendente.

Puoi interrompere il gruppo dopo la richiesta in corso. Se esci dalla pagina, le richieste successive si fermano. Gli inviti completati restano validi. Se un esito è incerto, controlla **Inviti in attesa**, **Persone** e il registro delle modifiche dell’azienda prima di riprovare. La presa in carico dell’email e la consegna sono due passaggi distinti.

### Incarichi a termine per collaboratori e commercialisti

Scegli **Durata dell’accesso → Imposta una scadenza** per dare un incarico a termine. Inserisci data e ora di Roma anche se il browser usa un altro fuso orario. Controlla l’orario mostrato prima di salvare. Se l’ora si ripete o viene saltata al cambio dell’ora, scegline un’altra. Per includere tutta la giornata, scegli la mezzanotte all’inizio del giorno seguente.

L’elenco degli inviti in attesa e la casella del destinatario indicano il termine per accettare e, per un incarico temporaneo, la fine dell’accesso. Dopo l’accettazione vedi la scadenza anche in Studio. Vale per entrambi gli ambienti della singola attività. Alla scadenza si chiude l’area di lavoro. Salva prima le modifiche in corso. L’accesso agli altri clienti e i permessi di amministrazione ereditati dall’account proseguono.

In **Persone → Modifica accesso** puoi mantenere la scadenza attuale o sceglierne un’altra. Anche dopo la scadenza trovi la persona nell’elenco e puoi rinnovarne l’accesso. Per rimuovere il termine conferma **Senza scadenza**. Titolari e amministratori devono avere accesso senza scadenza. Prima di chiudere un incarico controlla anche chiavi, app e ruoli dell’account. Gli [esempi API](/docs/it/api/requests/) spiegano come aggiornare i permessi con la versione corretta.

## Esempio di ufficio fatturazione con tre persone

| Persona | Permessi da assegnare al collaboratore | Verifica |
| --- | --- | --- |
| Assistente | **Preparazione bozze** ed eventualmente **Clienti → Modifica** | Può preparare una bozza senza numerarla o inviarla. Se non può modificare la rubrica, può inserire il destinatario solo per quella fattura |
| Addetto all’emissione | **Emetti, riapri e annulla** | Può esaminare e finalizzare la bozza senza modificarla. Sceglie **Finalizza senza inviare** |
| Addetto all’invio | **Solo invio** | Inserisce l’ID di una fattura numerata in **Inizio** e conferma l’invio simulato. Aggiungi la lettura delle fatture se deve consultare anche elenco e cronologia |

La modifica include la lettura della stessa risorsa. L’emissione permette di leggere le fatture. Chi legge una fattura vede anche il destinatario indicato nel documento. L’accesso alla rubrica è separato. Un collaboratore può eliminare solo le proprie bozze senza numero. Con il solo permesso **Catalogo → Modifica** può aggiornare i prezzi senza cambiare le righe già inserite nelle fatture. La divisione dei compiti è una scelta organizzativa. Il sistema non impone una seconda approvazione.

Per dividere i compiti **in produzione** basta `invoices:write` per preparare una bozza ordinaria. Assegna `company:read` e `invoices:issue` a chi numera, e `company:read`, `invoices:read` e `invoices:send` a chi invia. Per entrambe le conferme nell’app occorre poter leggere i dati dell’emittente e della fattura. L’invio tramite il solo ID descritto sopra è disponibile nell’area di prova. Il permesso di solo invio via API resta distinto.

## Controlla o termina un accesso

- In **Persone** scegli **Modifica accesso**. Per i collaboratori con i vecchi permessi generali, il salvataggio li sostituisce con quelli selezionati. Solo un titolare può assegnare o modificare ruoli privilegiati. Le promozioni richiedono conferma.
- L’**accesso dall’account** si estende alle attività dell’account. Dalla singola attività non puoi revocarlo né modificare il tuo ruolo. Verifica gli amministratori anche a livello di account.
- **Rimuovi accesso** riguarda la singola attività. Controlla a parte le [chiavi API](/docs/it/api/keys/). Appartengono all’organizzazione e restano valide quando la persona che le ha create lascia il gruppo.
- **Attività recenti** mostra le modifiche a chiavi dell’attività, persone e inviti degli ultimi 30 giorni con gli identificativi dell’autore e dell’oggetto. Se un’altra persona ha già apportato modifiche, aggiorna e ricontrolla i dati prima di salvare.

Per automatizzare le operazioni, consulta [membri e inviti](/docs/it/api/requests/) e [chiavi di gestione](/docs/it/api/keys/).

### Controlla cosa rimane attivo dopo un’uscita

1. Apri **Persone → Verifica accessi** e controlla nome e identificativo dell’azienda. Scegli **Controlla accessi**. Per un’azienda reale la verifica comprende produzione e prova. Leggi la nota sulle chiavi dell’account. Chi amministra solo l’azienda può aver bisogno di un controllo separato del titolare dell’account.
2. Filtra per persona. Per i membri attuali puoi riconoscere l’email a schermo. Chi è già uscito può ancora comparire con il proprio identificativo tramite chiavi, installazioni, inviti e webhook collegati. Il rapporto segue anche le chiavi create da una chiave di gestione. Verifica a parte eventuali altre credenziali a disposizione della persona.
3. Controlla prima i ruoli ereditati. L’incarico nell’azienda può terminare mentre il ruolo nell’account continua a dare accesso. Verifica chi gestisce ogni integrazione e i permessi del relativo webhook. Sostituisci o revoca le credenziali condivise seguendo la [guida alle chiavi](/docs/it/api/keys/). Controlla la scadenza degli eventuali segreti precedenti.
4. Scegli **Aggiorna verifica** dopo le modifiche. **Scarica JSON completo** controlla di nuovo i permessi e il rapporto. Se un accesso è cambiato, verifica il nuovo rapporto e riprova. Il file contiene tutti gli accessi aziendali visibili anche quando selezioni una persona. Le email rimangono a schermo. Limita la distribuzione del file. [Campi e verifica dell’impronta](/docs/it/api/requests/#verifica-gli-accessi-prima-di-una-revoca).
