# Informativa sui cookie

Questa informativa spiega quali cookie e strumenti simili usa OpenFatture e perché.
Vale per l'app [openfatture.com](https://openfatture.com), per l'API [api.openfatture.com](https://api.openfatture.com), per la [documentazione](/docs/it/) e per le pagine di accesso.

## Cosa sono i cookie e gli strumenti simili

I cookie sono piccoli file di testo che un sito salva nel tuo browser e che il browser rimanda al sito a ogni richiesta successiva.
Strumenti simili, come localStorage e sessionStorage, permettono a un sito di salvare dati nel browser: localStorage li conserva finché non vengono cancellati, sessionStorage fino alla chiusura della scheda.

## Solo cookie tecnici, nessun banner

OpenFatture usa solo cookie e memoria del browser strettamente necessari (tecnici).
Servono a farti accedere, a mantenerti connesso, a far funzionare la demo pubblica e a ricordare la lingua e il tema che scegli, e le sezioni aperte del menu della documentazione.
Non usiamo cookie analitici, di profilazione, pubblicitari o di terze parti, né pixel di tracciamento o widget dei social network.
I cookie tecnici, e la memoria del browser usata per le stesse finalità, non richiedono il tuo consenso (art. 122, comma 1, d.lgs. 196/2003; Garante per la protezione dei dati personali, "Linee guida cookie e altri strumenti di tracciamento", 10 giugno 2021).
Per questo non ti chiediamo il consenso e non mostriamo un banner dei cookie.

## Elenco dei cookie e dei dati salvati nel browser

Questo è l'elenco completo.

| Nome | Dove (dominio) | Finalità | Durata | Tipo |
| --- | --- | --- | --- | --- |
| Cookie di accesso di Amazon Cognito (nomi stabiliti da Amazon Cognito) | Pagine di accesso di Amazon Cognito (un dominio che termina con amazoncognito.com) | Completano l'accesso: sessione del flusso di accesso e protezione contro la falsificazione di richieste tra siti (CSRF) | Stabilita da Amazon Cognito | Cookie tecnici |
| openfatture.session | openfatture.com | Contiene il token di accesso (access token) della sessione aperta in questa scheda | Finché non esci dall'account o il token scade; al più fino alla chiusura della scheda | sessionStorage, tecnico |
| openfatture.pkce | openfatture.com | Codice di verifica usato durante l'accesso | Rimosso dopo l'accesso; al più fino alla chiusura della scheda | sessionStorage, tecnico |
| openfatture.locale | openfatture.com | Ricorda la lingua che scegli | Finché non cancelli i dati del sito dal browser | localStorage, tecnico |
| openfatture.theme | openfatture.com | Ricorda il tema chiaro o scuro che scegli | Finché non cancelli i dati del sito dal browser | localStorage, tecnico |
| openfatture.public-demo | openfatture.com | Indica che stai usando la demo pubblica | Fino alla chiusura della scheda | sessionStorage, tecnico |
| openfatture.browser-demo.v1 | openfatture.com | Dati di esempio inventati della demo pubblica, che restano nella scheda del browser | Fino alla chiusura della scheda | sessionStorage, tecnico |
| starlight-theme | openfatture.com/docs | Ricorda il tema che scegli nella documentazione | Finché non cancelli i dati del sito dal browser | localStorage, tecnico |
| sl-sidebar-state | openfatture.com/docs | Ricorda quali sezioni del menu della documentazione sono aperte | Fino alla chiusura della scheda | sessionStorage, tecnico |

## Come cancellarli o bloccarli

Puoi cancellare in ogni momento i cookie e i dati salvati nel browser (localStorage e sessionStorage) dalle impostazioni del tuo browser, e puoi bloccarli anche solo per i domini indicati sopra.
Chiudere la scheda cancella anche il sessionStorage.
Le istruzioni si trovano nella guida del tuo browser.
Se li cancelli o li blocchi:

- senza openfatture.session non resti connesso: se lo cancelli, devi accedere di nuovo;
- senza i cookie di Amazon Cognito o senza openfatture.pkce non puoi completare l'accesso;
- senza localStorage la lingua e il tema che hai scelto, anche nella documentazione, non vengono ricordati.

## Modifiche a questo elenco

Se aggiungiamo un cookie o un altro dato salvato nella memoria del browser, aggiorniamo l'elenco pubblicando una nuova versione di questa informativa.
Un cookie o strumento non tecnico (per esempio di analisi o di profilazione) richiederebbe il tuo consenso preventivo: non lo useremmo prima di averlo chiesto e ottenuto.

## Titolare del trattamento e contatti

Il titolare del trattamento è {{controller.name}}.
Per domande su questa informativa puoi scrivere a {{controller.email}}.
Come trattiamo i tuoi dati personali, e quali diritti hai, è spiegato nell'[informativa privacy](/privacy).
