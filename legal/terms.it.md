# Termini di servizio

## 1. Parti e ambito

Questi termini regolano il contratto tra {{controller.name}}, con sede in {{controller.address}}, partita IVA {{controller.vat_number}} ("OpenFatture" o "noi"), e te, utente del servizio ospitato su https://openfatture.com, comprese l'API pubblica su https://api.openfatture.com e la [documentazione](/docs/it/).

Il servizio è destinato a professionisti e imprese che agiscono nell'esercizio della propria attività imprenditoriale o professionale, e agli sviluppatori che integrano l'API per la propria attività. Non è pensato per i consumatori. Accettando questi termini dichiari di usare il servizio per la tua attività imprenditoriale o professionale e, se agisci per conto di un'impresa o di un ente, di avere il potere di vincolarlo.

Fanno parte del contratto questi termini e l'accordo sul trattamento dei dati ([DPA](/dpa)), che ne è allegato integrante. L'[informativa privacy](/privacy) e l'[informativa sui cookie](/cookie) descrivono come trattiamo i dati personali e come usiamo i cookie e la memoria del browser. Il testo italiano fa fede; il testo inglese ha lo stesso contenuto.

## 2. Il servizio

OpenFatture è un servizio di fatturazione elettronica nel formato FatturaPA, tramite il Sistema di Interscambio (SdI) dell'Agenzia delle Entrate, pensato per liberi professionisti e piccole imprese italiane, a partire dai forfettari. Comprende un'applicazione web e un'API per sviluppatori.

### 2.1 Modalità di test e modalità live

- **Modalità di test** (sandbox): nulla viene inviato al SdI e gli esiti sono simulati. Serve a provare il servizio e le integrazioni.
- **Modalità live**: i documenti sono destinati alla trasmissione reale al SdI, con uno dei canali descritti nella sezione 2.2.

### 2.2 Canali di trasmissione

In modalità live le fatture possono essere trasmesse al SdI in due modi:

1. **Manuale**: scarichi il file XML della fattura finalizzata e lo invii tu al SdI (per esempio dal portale dell'Agenzia delle Entrate), poi importi la ricevuta in OpenFatture.
2. **Tramite intermediario accreditato**: Aruba PEC S.p.A. trasmette le fatture solo se attivi questo canale. Il canale è disattivato per impostazione predefinita e non è disponibile nella fase pilota attuale, salvo diversa indicazione nel prodotto.

Il SdI è un sistema dell'Agenzia delle Entrate: la sua disponibilità e i suoi tempi di risposta non dipendono da noi.

### 2.3 Nessuna consulenza fiscale

Il servizio propone impostazioni fiscali predefinite e ti segnala le regole incerte, ma non fornisce consulenza fiscale. Resti responsabile del contenuto e della correttezza fiscale dei tuoi documenti e dei tuoi obblighi di legge, tra cui l'emissione, l'invio e la conservazione delle fatture. In caso di dubbio, rivolgiti a un professionista abilitato.

### 2.4 Conservazione

OpenFatture non fornisce la conservazione elettronica a norma delle fatture. L'Agenzia delle Entrate offre un servizio gratuito di conservazione, a cui puoi aderire. OpenFatture conserva copie degli originali fiscali per i periodi indicati nella sezione 11.4, ma questa non è conservazione a norma.

## 3. Fase pilota e prezzo

Finché la registrazione al servizio ospitato è su invito (fase pilota), serve un codice di invito o un link di attivazione. Per la fase pilota vale quanto indicato nel prodotto: "Gratis durante la fase pilota · nessuna carta di credito richiesta · nessun rinnovo a sorpresa".

Durante la fase pilota il servizio è gratuito, non ti chiediamo una carta di credito, non c'è alcun rinnovo automatico e non ti addebitiamo alcun importo. Un eventuale prezzo futuro si applica solo con una nuova versione di questi termini che tu abbia accettato (sezione 12).

Il servizio può cambiare durante la fase pilota: possiamo aggiungere, modificare o togliere funzioni. Ti informiamo delle modifiche rilevanti per email o nel prodotto.

## 4. Account e credenziali

- Fornisci dati veri, esatti e aggiornati, a partire dall'indirizzo email, che verifichiamo con un codice di 6 cifre.
- Mantieni segrete le tue credenziali e non condividerle. La password è gestita da Amazon Cognito: OpenFatture non la vede e non la conserva.
- Ti raccomandiamo di attivare l'autenticazione a due fattori con un'app di autenticazione TOTP. È disponibile anche l'accesso senza password con un codice inviato per email.
- Le chiavi API sono segrete: non pubblicarle e non inserirle in codice o documenti accessibili a terzi. Chi possiede una chiave può operare sul tuo account.
- Rispondi delle operazioni eseguite con le tue credenziali e con le tue chiavi API, salvo che l'uso non autorizzato dipenda da un nostro inadempimento.
- Se inviti altri membri nella tua azienda, ne scegli il ruolo e rispondi dell'uso che fanno del servizio.
- Se sospetti un accesso non autorizzato o la compromissione di una chiave API, scrivici subito a {{controller.email}}.

## 5. Uso consentito

Non puoi usare il servizio per:

- inserire contenuti illeciti o perseguire finalità illecite;
- emettere fatture o altri documenti per operazioni inesistenti, che costituisce reato (art. 8 D.Lgs. 74/2000);
- attaccare il servizio, altri utenti o terzi, per esempio con accessi non autorizzati, software dannoso o richieste volte a sovraccaricare i sistemi;
- superare i limiti di frequenza delle richieste (rate limit) applicati all'applicazione e all'API;
- aggirare o disattivare le misure di sicurezza, l'eventuale obbligo di invito o i controlli di accesso;
- accedere a dati di altri utenti o di aziende di cui non sei membro.

Se scopri una vulnerabilità, segnalala come indicato in [security.txt](/.well-known/security.txt) e non sfruttarla. In caso di violazione di queste regole si applica la sezione 11.

## 6. Protezione dei dati

- Per i dati personali che riguardano te (account, profilo aziendale e fiscale, registrazioni delle accettazioni, dati tecnici) OpenFatture è titolare del trattamento: leggi l'[informativa privacy](/privacy).
- Per i dati personali di terzi che inserisci nel servizio (clienti, fornitori e loro referenti, contenuto delle fatture, membri che inviti) tu sei titolare del trattamento e OpenFatture è responsabile del trattamento ai sensi dell'art. 28 GDPR.
- Il [DPA](/dpa) è parte integrante di questi termini e disciplina il trattamento di questi dati di terzi.
- Ti impegni a trattare i dati di terzi in modo lecito e a informare gli interessati come richiesto dalla legge.
- Non inserire categorie particolari di dati (art. 9 GDPR) né dati relativi a condanne penali e reati (art. 10 GDPR), salvo che sia lecito e strettamente necessario.
- L'Agenzia delle Entrate, che riceve tramite il SdI le fatture trasmesse, è destinataria per legge e titolare autonomo del trattamento, non nostra responsabile.
- I dati sono memorizzati nella regione AWS eu-south-1 (Milano, Italia). Non usiamo i dati per marketing, profilazione o pubblicità e non li vendiamo.

## 7. I tuoi dati ed esportazione

Non acquisiamo diritti sui dati che inserisci, salvo quelli necessari per fornirti il servizio. Li trattiamo secondo questi termini, il DPA e l'informativa privacy.

Puoi esportare i tuoi dati in qualsiasi momento nei formati XML, PDF, CSV e JSON. Ti consigliamo di esportarli con regolarità, soprattutto durante la fase pilota.

Una fattura finalizzata non si modifica: si corregge con una nota di credito. Puoi invece correggere i documenti non ancora finalizzati e i dati non fiscali.

## 8. Disponibilità durante la fase pilota

Durante la fase pilota non garantiamo livelli di servizio (SLA) né una disponibilità minima. Il servizio può essere interrotto o rallentato per manutenzione, aggiornamenti, interventi di sicurezza o guasti, anche dei fornitori dell'infrastruttura. Quando possibile, annunciamo in anticipo le manutenzioni programmate. Lo stato del servizio è pubblicato nella [pagina di stato](/status).

Non attendere l'ultimo momento per le scadenze fiscali: tieni conto di possibili interruzioni del servizio, del SdI o, se lo usi, dell'intermediario.

## 9. Proprietà intellettuale

I diritti sul servizio, sul software, sulla documentazione e sui segni distintivi di OpenFatture spettano a noi o ai rispettivi titolari. Questi termini ti danno il diritto di usare il servizio ospitato per la durata del contratto e per le finalità previste, e non ti trasferiscono altri diritti. L'eventuale licenza del codice sorgente è regolata separatamente da questi termini e non è modificata da essi.

## 10. Responsabilità

Rispondiamo dei danni causati da un nostro inadempimento secondo la legge, con i limiti che seguono.

- Nessuna clausola di questi termini esclude o limita la nostra responsabilità per dolo o colpa grave, né per la violazione di obblighi derivanti da norme di ordine pubblico (art. 1229 c.c.), né i diritti degli interessati previsti dall'art. 82 GDPR.
- Per colpa lieve rispondiamo solo dei danni diretti e prevedibili al momento della conclusione del contratto, e non del mancato guadagno né dei danni indiretti.
- Salvo dolo o colpa grave, non rispondiamo del contenuto e della correttezza fiscale dei tuoi documenti (sezione 2.3), delle scelte che fai sulle impostazioni fiscali proposte, della disponibilità del SdI o dell'intermediario, né delle interruzioni del servizio durante la fase pilota (sezione 8).

Rispondi verso di noi, secondo la legge, dei danni causati da una tua violazione di questi termini.

## 11. Sospensione e cessazione

### 11.1 Recesso da parte tua

Puoi chiudere l'account in qualsiasi momento, senza costi e senza preavviso. Prima di chiuderlo esporta i dati che ti servono (sezione 7).

### 11.2 Sospensione da parte nostra

Possiamo sospendere, in tutto o in parte, il tuo accesso al servizio, anche senza preavviso, quando è necessario:

- per una violazione di questi termini, in particolare della sezione 5;
- per proteggere la sicurezza del servizio, dei tuoi dati o di altri utenti, per esempio se le tue credenziali o chiavi API risultano compromesse.

La sospensione è proporzionata alla causa. Ti comunichiamo il motivo per email, salvo che la legge o ragioni di sicurezza lo impediscano, e revochiamo la sospensione quando la causa viene meno. Salvo ragioni di sicurezza, durante la sospensione puoi esportare i tuoi dati.

### 11.3 Recesso da parte nostra

Possiamo recedere dal contratto:

- per una violazione grave o ripetuta di questi termini, con effetto dalla comunicazione inviata per email;
- alla fine della fase pilota, con un preavviso ragionevole comunicato per email, che ti lasci il tempo di esportare i dati.

### 11.4 Cosa succede ai dati alla chiusura

Quando l'account viene chiuso, per tua scelta o per nostra iniziativa:

- prima della chiusura puoi esportare tutti i tuoi dati;
- l'azienda viene bloccata e non può più essere usata;
- i dati non fiscali (sessioni, chiavi API, webhook, documenti non finalizzati, prodotti, dati di test) sono cancellati dopo 30 giorni;
- gli originali fiscali live (gli XML trasmessi al SdI), le relative ricevute del SdI e le fatture ricevute sono conservati per almeno 10 anni (art. 2220 c.c.; art. 39 d.P.R. 633/1972, che rinvia all'art. 22 d.P.R. 600/1973), più a lungo se ce lo chiedi per iscritto perché gli accertamenti relativi a quel periodo non sono ancora definitivi, in un archivio con blocco di conservazione di 11 anni, e poi eliminati da una procedura programmata, salvo che tu ci chieda per iscritto di cancellarli prima, dopo averli esportati: in tal caso la loro conservazione resta a tuo carico;
- l'utente di accesso (indirizzo email e dati di accesso) viene cancellato;
- i dati cancellati scompaiono dalle copie di backup entro circa 90 giorni.

Le registrazioni delle accettazioni sono conservate come indicato nell'[informativa privacy](/privacy). Le copie che conserviamo non costituiscono conservazione a norma (sezione 2.4).

## 12. Modifiche ai termini

- Ogni versione di questi termini è identificata dalla data indicata in cima alla pagina.
- Quando pubblichiamo una nuova versione, te la presentiamo al primo accesso successivo e registriamo la tua accettazione (quale versione, quando e in che modo), come descritto nell'[informativa privacy](/privacy).
- Se non accetti la nuova versione, puoi chiudere l'account ed esportare i tuoi dati, senza costi.
- Un eventuale prezzo richiede sempre una nuova versione di questi termini e la tua accettazione.

## 13. Comunicazioni e contatti

Ti scriviamo all'indirizzo email del tuo account (i messaggi automatici partono da no-reply@openfatture.com) o tramite il prodotto. Per questioni legali e di protezione dei dati scrivici a {{controller.email}}. Per segnalare problemi di sicurezza segui le indicazioni di [security.txt](/.well-known/security.txt).

## 14. Legge applicabile e foro competente

Questi termini sono regolati dalla legge italiana. Le controversie relative a questi termini sono devolute al foro competente secondo la legge.

## 15. Clausole da approvare specificamente

Ai sensi degli artt. 1341 e 1342 c.c., le clausole che limitano la nostra responsabilità o ci danno la facoltà di sospendere l'esecuzione del contratto o di recedere sono efficaci nei tuoi confronti solo se le approvi specificamente per iscritto. Sono le seguenti:

- sezione 10 (responsabilità): limitazioni della nostra responsabilità;
- sezione 11.2 (sospensione da parte nostra): facoltà di sospendere il tuo accesso;
- sezione 11.3 (recesso da parte nostra): facoltà di recedere dal contratto.

Al momento della registrazione, e di nuovo a ogni nuova versione di questi termini, approvi specificamente queste clausole con un'azione separata, distinta dall'accettazione dei termini. L'approvazione viene registrata con la data e l'ora.
