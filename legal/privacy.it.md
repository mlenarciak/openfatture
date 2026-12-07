# Informativa privacy

Questa informativa spiega come OpenFatture tratta i dati personali di chi visita openfatture.com e di chi usa il servizio ospitato: l'app web, l'API pubblica su api.openfatture.com e la documentazione. È resa ai sensi dell'art. 13 del Regolamento (UE) 2016/679 (GDPR). Le regole d'uso del servizio sono nei [termini di servizio](/termini); cookie e memoria del browser sono descritti nell'[informativa sui cookie](/cookie).

## Titolare del trattamento e contatti

In questa informativa "OpenFatture" e "noi" indicano il soggetto che gestisce openfatture.com.

- Titolare del trattamento: {{controller.name}}
- Sede legale: {{controller.address}}
- Partita IVA: {{controller.vat_number}}
- Contatto per la privacy e le questioni legali: {{controller.email}}
- Responsabile della protezione dei dati (RPD): {{controller.dpo}}

## Quando siamo titolari e quando responsabili

Siamo **titolari del trattamento** per i dati del tuo account, per le registrazioni delle tue accettazioni, per i dati tecnici, per i messaggi che ci invii e per il profilo aziendale e fiscale della tua attività. Questa informativa riguarda questi dati.

Per i dati che inserisci sui tuoi clienti, sui tuoi fornitori e sulle persone del tuo team siamo invece **responsabili del trattamento** (art. 28 GDPR): li trattiamo per tuo conto e secondo le tue istruzioni, e **il titolare sei tu**. Questo trattamento è regolato dall'[accordo sul trattamento dei dati (DPA)](/dpa). Riguarda in particolare:

- clienti e fornitori: nome o ragione sociale, codice fiscale, partita IVA, indirizzo, PEC o codice destinatario, email;
- righe e descrizioni delle fatture (testo libero), importi, dati di pagamento (IBAN) e fatture ricevute;
- persone che inviti nella tua azienda: email e ruolo.

Gli interessati sono i tuoi clienti, i tuoi fornitori e le loro persone di contatto, e i membri del tuo team. Come titolare, spetta a te informarli (artt. 13 e 14 GDPR) e rispondere alle loro richieste; se si rivolgono a noi, li indirizziamo a te. Non inserire categorie particolari di dati (art. 9 GDPR) né dati relativi a condanne penali e reati (art. 10 GDPR), salvo che sia lecito e strettamente necessario.

## Dati che trattiamo come titolari

- **Account**: indirizzo email (obbligatorio), nome (facoltativo), lingua, fuso orario, eventi di accesso, impostazioni facoltative di autenticazione a due fattori, codice di invito eventualmente usato (conservato solo come hash).
- **Accettazioni**: quale versione dei termini hai accettato, la tua approvazione specifica delle clausole di quella versione indicate nella sua sezione 15 (artt. 1341 e 1342 c.c.) e di quale versione di questa informativa hai preso visione, quando (data e ora) e come. All'iscrizione le registriamo con il tuo identificativo utente; per le accettazioni successive nell'app registriamo anche un hash con chiave (HMAC) del tuo indirizzo IP, mai l'indirizzo stesso.
- **Dati tecnici**: indirizzo IP e dati delle richieste nei log (metodo HTTP, percorso senza parametri di query, identificativo della richiesta, esito, tempi); eventi di sicurezza del firewall per applicazioni web (AWS WAF).
- **Comunicazioni**: i messaggi che invii al nostro indirizzo di contatto.
- **Profilo aziendale e fiscale**: nome o ragione sociale, codice fiscale, partita IVA, indirizzo, regime fiscale, IBAN, PEC o codice destinatario. Sono dati personali quando sei una persona fisica, per esempio un professionista in regime forfettario.

Non facciamo marketing né profilazione, non vendiamo dati e non mostriamo pubblicità.

## Finalità, basi giuridiche e conservazione

| Finalità | Dati | Base giuridica | Conservazione |
| --- | --- | --- | --- |
| Creare e gestire il tuo account: iscrizione (con un codice di invito finché l'iscrizione è su invito), verifica dell'email, accesso, autenticazione a due fattori, email di servizio come i codici di verifica e di accesso | Account | Esecuzione del contratto e misure precontrattuali: art. 6, par. 1, lett. b), GDPR | Per la durata dell'account; alla chiusura cancelliamo l'utente di accesso (email e dati di accesso); i codici di invito sono cancellati 30 giorni dopo la scadenza |
| Fornirti il servizio: usare i tuoi dati come emittente nelle fatture e negli altri documenti che prepari con OpenFatture | Profilo aziendale e fiscale | Esecuzione del contratto: art. 6, par. 1, lett. b), GDPR | Per la durata dell'account; dopo la chiusura, solo in quanto contenuto negli originali fiscali (riga seguente) |
| Conservare gli originali fiscali live (XML trasmessi allo SdI), le ricevute dello SdI e le fatture ricevute, anche dopo la chiusura dell'account | I tuoi dati di emittente o di destinatario contenuti in questi documenti | Art. 6, par. 1, lett. b), GDPR, anche dopo la chiusura dell'account: i [termini](/termini) ci impegnano a conservarli per il periodo in cui la legge ti impone di conservarli (sezione 11.4 dei termini) | Almeno 10 anni (art. 2220 c.c.; art. 39 d.P.R. 633/1972, che rinvia all'art. 22 d.P.R. 600/1973), più a lungo se ce lo chiedi per iscritto perché gli accertamenti relativi a quel periodo non sono ancora definitivi; archivio con blocco di conservazione di 11 anni, poi cancellazione con una procedura programmata; cancellazione anticipata se ce la chiedi per iscritto dopo averli esportati |
| Registrare le tue accettazioni dei termini, le tue approvazioni specifiche delle clausole indicate nella sezione 15 dei termini (artt. 1341 e 1342 c.c.) e le tue prese visione di questa informativa | Accettazioni | Legittimo interesse: art. 6, par. 1, lett. f), GDPR | Per la durata dell'account e poi 10 anni (prescrizione ordinaria, art. 2946 c.c.) |
| Proteggere il servizio, prevenire gli abusi e diagnosticare i malfunzionamenti | Dati tecnici | Legittimo interesse: art. 6, par. 1, lett. f), GDPR | Log delle richieste: 30 giorni; eventi di sicurezza: per il tempo necessario a gestirli |
| Tenere registri di audit delle azioni rilevanti per la sicurezza e delle azioni dei nostri operatori | I dati che identificano l'azione registrata e chi l'ha compiuta | Legittimo interesse: art. 6, par. 1, lett. f), GDPR | 11 anni |
| Rispondere ai tuoi messaggi e alle richieste di esercizio dei diritti | Comunicazioni | Art. 6, par. 1, lett. b), GDPR se il messaggio riguarda il servizio; art. 6, par. 1, lett. c), GDPR per le richieste sui diritti (artt. 12-22 GDPR); negli altri casi art. 6, par. 1, lett. f), GDPR | Per il tempo necessario a gestire la richiesta e a dimostrare di averla gestita |
| Adempiere agli obblighi di legge e alle richieste delle autorità | I dati necessari caso per caso | Obbligo legale: art. 6, par. 1, lett. c), GDPR | Per il tempo previsto dalla norma applicabile |

Non basiamo alcun trattamento sul consenso: non c'è quindi un consenso da revocare.

## Legittimo interesse

Quando ci basiamo sul legittimo interesse, gli interessi perseguiti sono:

- **sicurezza**: proteggere il servizio, i tuoi dati e quelli degli altri utenti, limitare gli abusi e capire la causa dei malfunzionamenti;
- **prova delle accettazioni**: poter dimostrare quale versione dei termini hai accettato, che ne hai approvato specificamente le clausole indicate nella sezione 15 (artt. 1341 e 1342 c.c.) e di quale informativa hai preso visione, e difendere i nostri diritti in caso di contestazione; per questo registriamo un hash con chiave dell'indirizzo IP e non l'indirizzo;
- **registri di audit**: poter ricostruire le azioni rilevanti per la sicurezza e quelle dei nostri operatori;
- **comunicazioni**: rispondere ai messaggi che non riguardano il contratto.

Puoi opporti a questi trattamenti in qualsiasi momento (vedi "I tuoi diritti").

## Conferimento dei dati

- L'indirizzo email è necessario per creare l'account e accedere: senza, non possiamo fornirti il servizio. Il nome e l'autenticazione a due fattori sono facoltativi.
- Finché l'iscrizione è su invito (fase pilota), per iscriverti serve un codice di invito o un link di attivazione.
- I dati del profilo che la FatturaPA richiede per l'emittente sono necessari per emettere fatture elettroniche: senza, non puoi emettere fatture con il servizio.
- Accettare i termini e prendere visione di questa informativa è necessario per usare il servizio.
- I dati tecnici sono trattati automaticamente quando usi il sito e l'API: senza, il servizio non può funzionare.

Fornirci i dati è un requisito contrattuale, non un obbligo di legge verso di noi. Gli obblighi fiscali di emissione, invio e conservazione delle fatture restano tuoi.

## Destinatari

- **Amazon Web Services EMEA SARL** (Lussemburgo): fornitore dell'infrastruttura (Amazon Cognito, Amazon DynamoDB, Amazon S3, Amazon SES, AWS Lambda, Amazon API Gateway, AWS WAF, Amazon CloudFront). È nostro responsabile del trattamento per i dati di cui siamo titolari e sub-responsabile per i dati che trattiamo per tuo conto, in base all'AWS GDPR Data Processing Addendum.
- **Aruba PEC S.p.A.**: intermediario accreditato per la trasmissione allo SdI, solo se attivi la trasmissione tramite intermediario. È disattivata per impostazione predefinita e non è disponibile nella fase pilota, salvo che il prodotto lo indichi. Se la attivi, riceve i documenti da trasmettere come nostro responsabile e sub-responsabile per i dati che trattiamo per tuo conto.
- **Sistema di Interscambio (SdI) dell'Agenzia delle Entrate**: riceve le fatture trasmesse, da te con la trasmissione manuale o tramite l'intermediario. È un destinatario per legge e un titolare autonomo, non un nostro responsabile. In modalità test (sandbox) nulla viene inviato allo SdI.
- **Autorità pubbliche e giudiziarie**: quando la legge lo richiede.

Accedono ai sistemi di produzione solo i nostri amministratori. Non vendiamo dati e non li comunichiamo a terzi per finalità di marketing o pubblicità.

## Trasferimenti fuori dallo Spazio economico europeo

Conserviamo tutti i dati nella regione AWS eu-south-1, a Milano. Amazon CloudFront, una rete globale di distribuzione dei contenuti, serve solo i file statici del sito (codice, stili, caratteri, queste pagine legali): nessun dato dell'account o delle fatture passa nelle sue cache. Per consegnare questi file la rete tratta il tuo indirizzo IP e la richiesta, e può farlo da nodi situati fuori dallo Spazio economico europeo (SEE).

Per ogni trasferimento fuori dal SEE da parte di AWS si applicano le clausole contrattuali tipo della Commissione europea incluse nell'AWS GDPR Data Processing Addendum (art. 46 GDPR). Puoi chiederci informazioni su queste garanzie e una loro copia scrivendo a {{controller.email}}.

## Conservazione: dettagli

- **Chiusura dell'account**: prima della chiusura puoi esportare tutto; l'azienda viene bloccata; i dati non fiscali (sessioni, chiavi API, webhook, bozze, prodotti, dati di test) sono cancellati dopo 30 giorni; i documenti fiscali restano fino alla fine del loro periodo di conservazione e poi sono cancellati da una procedura programmata; l'utente di accesso (email e dati di accesso) è cancellato.
- **Originali fiscali live** (XML trasmessi allo SdI, ricevute dello SdI, fatture ricevute): almeno 10 anni (art. 2220 c.c.; art. 39 d.P.R. 633/1972, che rinvia all'art. 22 d.P.R. 600/1973), più a lungo se ce lo chiedi per iscritto perché gli accertamenti relativi a quel periodo non sono ancora definitivi; li conserviamo in un archivio con blocco di conservazione di 11 anni e poi li cancelliamo con una procedura programmata, salvo che tu ci chieda per iscritto di cancellarli prima, dopo averli esportati (sezione 11.4 dei termini).
- **Dati di test, bozze, anteprime, documenti annullati e documenti finalizzati mai inviati**: non sono bloccati; li cancelliamo secondo regole di ciclo di vita o alla chiusura dell'account.
- **Backup**: ripristino point-in-time su una finestra mobile di 35 giorni ed esportazioni delle tabelle cancellate dopo circa 90 giorni. I dati cancellati dal servizio spariscono dai backup entro circa 90 giorni.

La copia degli originali fiscali che conserviamo non è conservazione elettronica a norma: OpenFatture non offre questo servizio. L'Agenzia delle Entrate offre un servizio gratuito di conservazione a cui puoi aderire.

## Decisioni automatizzate e profilazione

Non prendiamo decisioni basate unicamente su un trattamento automatizzato che producano effetti giuridici che ti riguardano o che incidano in modo analogo significativamente sulla tua persona (art. 22 GDPR), e non facciamo profilazione. Il firewall limita in automatico il numero di richieste per indirizzo IP: è una misura tecnica di sicurezza, non una decisione su di te. I valori fiscali predefiniti e le segnalazioni delle regole incerte che il prodotto ti mostra non sono consulenza fiscale: le scelte e la correttezza dei documenti restano tue.

## Sicurezza

Adottiamo misure tecniche e organizzative ai sensi dell'art. 32 GDPR, tra cui:

- conservazione di tutti i dati nella regione AWS eu-south-1 (Milano);
- cifratura dei dati a riposo con chiavi AWS KMS e cifratura in transito con TLS;
- password gestite da Amazon Cognito: OpenFatture non le vede e non le conserva;
- verifica dell'email con un codice di 6 cifre, autenticazione a due fattori facoltativa con qualsiasi app TOTP, accesso senza password con un codice inviato via email;
- firewall per applicazioni web (AWS WAF) che limita le richieste per indirizzo IP;
- accesso ai sistemi di produzione riservato ai nostri amministratori;
- log che evitano i dati personali dove possibile: parametri di query e chiavi API vengono rimossi;
- archivio fiscale con blocco di conservazione e backup con ripristino point-in-time.

In caso di violazione dei dati personali, la notifichiamo al Garante e te la comunichiamo nei casi e nei modi previsti dagli artt. 33 e 34 GDPR. Per segnalare una vulnerabilità segui le indicazioni in [security.txt](/.well-known/security.txt).

## I tuoi diritti

Nei limiti e alle condizioni degli artt. 15-22 GDPR hai diritto di:

- accedere ai tuoi dati e riceverne copia (art. 15);
- ottenere la rettifica dei dati inesatti o incompleti (art. 16);
- ottenere la cancellazione dei dati (art. 17);
- ottenere la limitazione del trattamento (art. 18);
- ricevere i dati che ci hai fornito in un formato strutturato, di uso comune e leggibile da dispositivo automatico, e trasmetterli a un altro titolare (art. 20);
- opporti in qualsiasi momento, per motivi connessi alla tua situazione particolare, ai trattamenti basati sul legittimo interesse (art. 21): smettiamo, salvo che dimostriamo motivi legittimi cogenti che prevalgono o che il trattamento serva ad accertare, esercitare o difendere un diritto in sede giudiziaria;
- non essere sottoposto a decisioni basate unicamente su un trattamento automatizzato (art. 22): non ne prendiamo.

### Come esercitarli

Molti diritti li eserciti direttamente nell'app: puoi esportare i tuoi dati in qualsiasi momento (XML, PDF, CSV, JSON), correggere le bozze e i dati non fiscali, chiudere l'account. Per tutto il resto scrivi a {{controller.email}}. Rispondiamo senza ingiustificato ritardo e comunque entro un mese, prorogabile di due mesi nei casi previsti dall'art. 12, par. 3, GDPR. La richiesta è gratuita, salvo i casi di richieste manifestamente infondate o eccessive (art. 12, par. 5, GDPR). Se abbiamo dubbi ragionevoli sulla tua identità, possiamo chiederti le informazioni necessarie a confermarla (art. 12, par. 6, GDPR).

### Limiti per i documenti fiscali

- L'accesso ai documenti fiscali avviene tramite l'esportazione.
- Una fattura finalizzata non si modifica: si corregge con una nota di credito.
- Gli originali fiscali (XML trasmessi allo SdI, ricevute dello SdI, fatture ricevute) non vengono cancellati prima della fine del periodo legale di conservazione, salvo che la legge lo imponga o che tu ci chieda per iscritto di cancellarli prima, dopo averli esportati, secondo i [termini](/termini) e, per i dati di terzi, l'[accordo sul trattamento dei dati](/dpa); in quel caso li cancelliamo con una procedura documentata e soggetta ad audit.
- Per i dati dei tuoi clienti, fornitori e collaboratori il titolare sei tu: le loro richieste vanno rivolte a te.

### Reclamo

Se ritieni che il trattamento dei tuoi dati violi il GDPR, puoi proporre reclamo al Garante per la protezione dei dati personali ([www.garanteprivacy.it](https://www.garanteprivacy.it)) o all'autorità di controllo dello Stato membro in cui risiedi abitualmente, lavori o si è verificata la presunta violazione (art. 77 GDPR). Resta salvo il ricorso all'autorità giudiziaria.

## Cookie e memoria del browser

Usiamo solo cookie e memoria del browser strettamente necessari: per mantenerti connesso, completare l'accesso e ricordare lingua e tema. Non usiamo cookie di analisi, profilazione o pubblicità, né cookie di terze parti. I dettagli sono nell'[informativa sui cookie](/cookie).

## Modifiche a questa informativa

Possiamo aggiornare questa informativa, per esempio se cambiano i fornitori, i dati trattati o le finalità. La versione in vigore è identificata dalla data indicata in cima alla pagina. Quando pubblichiamo una nuova versione te la mostriamo al tuo accesso successivo e registriamo la tua presa visione. Se intendiamo trattare i tuoi dati per una finalità diversa da quelle descritte qui, ti informiamo prima (art. 13, par. 3, GDPR).
