# Informativa sui cookie

Questa informativa spiega quali cookie e strumenti simili usa OpenFatture e perché.
Vale per l'app [openfatture.com](https://openfatture.com), per l'API [api.openfatture.com](https://api.openfatture.com), per la [documentazione](/docs/it/) e per le pagine di accesso.

## Cosa sono i cookie e gli strumenti simili

I cookie sono piccoli file di testo che un sito salva nel tuo browser e che il browser rimanda al sito a ogni richiesta successiva.
Strumenti simili, come localStorage e sessionStorage, permettono a un sito di salvare dati nel browser: localStorage li conserva finché non vengono cancellati, sessionStorage fino alla chiusura della scheda.

## Solo cookie tecnici, nessun banner

OpenFatture usa solo cookie e memoria del browser strettamente necessari (tecnici).
Servono a farti accedere, a mantenerti connesso e ad avvisarti quando la sessione è terminata, a non perdere ciò che scrivi durante la registrazione e la configurazione della tua attività, a far funzionare la demo pubblica e a ricordare la lingua e il tema che scegli, e le sezioni aperte del menu della documentazione.
Non usiamo cookie analitici, di profilazione, pubblicitari o di terze parti, né pixel di tracciamento o widget dei social network.
I cookie tecnici, e la memoria del browser usata per le stesse finalità, non richiedono il tuo consenso (art. 122, comma 1, d.lgs. 196/2003; Garante per la protezione dei dati personali, "Linee guida cookie e altri strumenti di tracciamento", 10 giugno 2021).
Per questo non ti chiediamo il consenso e non mostriamo un banner dei cookie.

## Elenco dei cookie e dei dati salvati nel browser

Questo è l'elenco completo.

| Nome | Dove (dominio) | Finalità | Durata | Tipo |
| --- | --- | --- | --- | --- |
| Cookie di accesso di Amazon Cognito (nomi stabiliti da Amazon Cognito) | Pagine di accesso di Amazon Cognito (un dominio che termina con amazoncognito.com) | Completano l'accesso: sessione del flusso di accesso e protezione contro la falsificazione di richieste tra siti (CSRF) | Stabilita da Amazon Cognito | Cookie tecnici |
| __Host-of_rt | api.openfatture.com (solo questo host) | Ti mantiene connesso: contiene il token di rinnovo (refresh token) della sessione, cifrato e non leggibile dagli script della pagina, con cui l'app ottiene nuovi token di accesso quando scadono, quando ricarichi la pagina e in una nuova scheda | Al massimo 30 giorni dall'accesso, senza proroghe; cancellato quando esci dall'account o quando l'app rileva che la sessione è terminata | Cookie tecnico, di prima parte (HttpOnly, Secure, SameSite=Strict) |
| openfatture.signed-in | openfatture.com | Indica che questo browser può avere il cookie __Host-of_rt: l'app prova a ripristinare l'accesso solo quando è presente, e le altre schede aperte seguono un accesso o un'uscita; non è una credenziale | Finché non esci dall'account o l'app rileva che la sessione è terminata; altrimenti finché non cancelli i dati del sito dal browser | localStorage, tecnico |
| openfatture.session-ended | openfatture.com | Indica alla pagina di accesso di questa scheda che la sessione è terminata mentre l'area di lavoro era aperta, perché lo comunichi | Rimosso all'apertura della pagina di accesso; al più fino alla chiusura della scheda | sessionStorage, tecnico |
| openfatture.session-ended | openfatture.com | Indica alle altre schede aperte che la sessione è terminata mentre l'area di lavoro era aperta, perché la loro pagina di accesso lo comunichi | Usato solo nei 10 secondi successivi alla scrittura; cancellato alla tua uscita successiva dall'account; altrimenti resta finché non cancelli i dati del sito dal browser | localStorage, tecnico |
| openfatture.pkce | openfatture.com | Codice di verifica usato durante l'accesso | Rimosso dopo l'accesso; al più fino alla chiusura della scheda | sessionStorage, tecnico |
| openfatture.locale | openfatture.com | Ricorda la lingua che scegli | Finché non cancelli i dati del sito dal browser | localStorage, tecnico |
| openfatture.theme | openfatture.com | Ricorda il tema chiaro o scuro che scegli | Finché non cancelli i dati del sito dal browser | localStorage, tecnico |
| openfatture.sign-up | openfatture.com | Ricorda l'indirizzo email che stai confermando durante la registrazione, perché la pagina del codice di verifica lo mostri anche se la ricarichi | Rimosso quando accedi dopo la conferma; al più fino alla chiusura della scheda | sessionStorage, tecnico |
| openfatture.onboarding | openfatture.com | Conserva le risposte che dai mentre configuri la tua attività (per esempio partita IVA, codice fiscale e indirizzo), perché non si perdano se ricarichi la pagina | Rimosso quando l'attività è creata o quando esci dall'account; al più fino alla chiusura della scheda | sessionStorage, tecnico |
| openfatture.public-demo | openfatture.com | Indica che stai usando la demo pubblica | Fino alla chiusura della scheda | sessionStorage, tecnico |
| openfatture.browser-demo.v1 | openfatture.com | Dati di esempio inventati della demo pubblica, che restano nella scheda del browser | Fino alla chiusura della scheda | sessionStorage, tecnico |
| starlight-theme | openfatture.com (pagine della documentazione) | Ricorda il tema che scegli nella documentazione | Finché non cancelli i dati del sito dal browser | localStorage, tecnico |
| sl-sidebar-state | openfatture.com (pagine della documentazione) | Ricorda quali sezioni del menu della documentazione sono aperte | Fino alla chiusura della scheda | sessionStorage, tecnico |

Il token di accesso (access token) e il token di identità (ID token) della sessione restano solo nella memoria di lavoro della pagina aperta, mai in un cookie o nella memoria del browser: ricaricando o chiudendo la pagina vengono eliminati, e l'app ne ottiene di nuovi con il cookie __Host-of_rt.

## Come cancellarli o bloccarli

Puoi cancellare in ogni momento i cookie e i dati salvati nel browser (localStorage e sessionStorage) dalle impostazioni del tuo browser, e puoi bloccarli anche solo per i domini indicati sopra.
Chiudere la scheda cancella anche il sessionStorage.
Le istruzioni si trovano nella guida del tuo browser.
Se li cancelli o li blocchi:

- senza __Host-of_rt non resti connesso: devi accedere di nuovo ogni volta che ricarichi la pagina o apri una nuova scheda, e al più tardi dopo 15 minuti;
- senza i cookie di Amazon Cognito o senza openfatture.pkce non puoi completare l'accesso;
- senza localStorage la lingua e il tema che hai scelto, anche nella documentazione, non vengono ricordati, e l'app non ripristina l'accesso quando ricarichi la pagina o apri una nuova scheda.

## Modifiche a questo elenco

Se aggiungiamo un cookie o un altro dato salvato nella memoria del browser, aggiorniamo l'elenco pubblicando una nuova versione di questa informativa.
Un cookie o strumento non tecnico (per esempio di analisi o di profilazione) richiederebbe il tuo consenso preventivo: non lo useremmo prima di averlo chiesto e ottenuto.

## Titolare del trattamento e contatti

Il titolare del trattamento è {{controller.name}}.
Per domande su questa informativa puoi scrivere a {{controller.email}}.
Come trattiamo i tuoi dati personali, e quali diritti hai, è spiegato nell'[informativa privacy](/privacy).
