# Accordo sul trattamento dei dati

Questo accordo sul trattamento dei dati è un allegato dei [termini di servizio](/termini) e ne fa parte integrante. Regola il trattamento dei dati personali che svolgiamo per tuo conto ai sensi dell'art. 28 del Regolamento (UE) 2016/679 (GDPR) quando inserisci in OpenFatture dati personali di terzi: clienti, fornitori, loro referenti e membri del team che inviti. Accettando i termini accetti anche questo accordo.

## 1. Parti e ruoli

- **Titolare del trattamento**: tu, cioè la persona o l'impresa che usa OpenFatture per la propria attività professionale o d'impresa.
- **Responsabile del trattamento**: {{controller.name}}, con sede in {{controller.address}}, partita IVA {{controller.vat_number}}, che gestisce OpenFatture ("OpenFatture" o "noi").
- **Contatti**: {{controller.email}}. Responsabile della protezione dei dati (RPD): {{controller.dpo}}.

Questo accordo non riguarda i dati che trattiamo come titolare per gestire il tuo account e il servizio (dati dell'account, registrazioni delle accettazioni, dati tecnici, profilo aziendale e fiscale): per questi vale l'[informativa privacy](/privacy).

## 2. Oggetto, durata, natura e finalità

**Oggetto.** Il trattamento dei dati personali di terzi che inserisci o importi in OpenFatture, nella misura necessaria a fornirti il servizio descritto nei termini.

**Durata.** Per tutta la durata dei termini, cioè fino alla chiusura del tuo account, e in seguito per il tempo necessario alla cancellazione descritta nella sezione 11; per gli originali fiscali, almeno 10 anni in un archivio con blocco di conservazione di 11 anni, più a lungo se ce lo chiedi per iscritto perché gli accertamenti relativi a quel periodo non sono ancora definitivi, oppure meno se ci dai per iscritto l'istruzione di cancellarli prima (sezione 11).

**Natura e finalità.** Trattiamo i dati al solo scopo di fornirti il servizio, con queste operazioni:

- hosting: conservazione dei dati che inserisci sull'infrastruttura descritta nella sezione 6;
- redazione di fatture e altri documenti;
- validazione dei documenti rispetto alle regole del formato FatturaPA;
- generazione (rendering) dei file XML e PDF;
- trasmissione al Sistema di Interscambio (SdI) attraverso il canale che scegli: manuale (scarichi l'XML, lo invii tu, ad esempio dal portale dell'Agenzia delle Entrate, e poi importi la ricevuta) oppure tramite l'intermediario accreditato indicato nella sezione 7, solo se lo attivi;
- archiviazione delle copie degli originali fiscali, delle ricevute del SdI e delle fatture ricevute;
- esportazione dei dati in formato XML, PDF, CSV e JSON;
- modalità di test (sandbox), in cui nulla viene inviato al SdI e gli esiti sono simulati.

Non usiamo i dati per finalità nostre: niente marketing, profilazione, pubblicità o vendita di dati. L'archiviazione delle copie non è conservazione elettronica a norma: OpenFatture non la fornisce e resta a tuo carico; l'Agenzia delle Entrate offre un servizio gratuito a cui puoi aderire.

## 3. Tipi di dati e categorie di interessati

Tipi di dati personali:

- dati di clienti e fornitori: nomi o denominazioni, codice fiscale, partita IVA, indirizzi, PEC o codice destinatario, email;
- righe e descrizioni delle fatture (testo libero) e importi;
- dati di pagamento (IBAN);
- fatture ricevute;
- dati dei membri che inviti nella tua azienda: email e ruolo.

Categorie di interessati: i tuoi clienti, i tuoi fornitori e i loro referenti; i membri del tuo team.

Non inserire categorie particolari di dati (art. 9 GDPR) né dati relativi a condanne penali e reati (art. 10 GDPR), ad esempio nelle descrizioni in testo libero, salvo che sia lecito e strettamente necessario.

Come titolare decidi quali dati inserire; spetta a te avere una base giuridica per il trattamento e informare gli interessati (artt. 5, 6, 13 e 14 GDPR).

## 4. Istruzioni documentate

Trattiamo i dati soltanto su tue istruzioni documentate, anche per quanto riguarda i trasferimenti verso paesi terzi, salvo che lo richieda il diritto dell'Unione o dello Stato membro a cui siamo soggetti; in tal caso ti informiamo prima del trattamento, a meno che quel diritto lo vieti per rilevanti motivi di interesse pubblico (art. 28, par. 3, lett. a), GDPR).

Le tue istruzioni sono:

- i termini di servizio e questo accordo;
- le impostazioni che scegli nel prodotto, compreso il canale di trasmissione al SdI;
- le azioni che tu e i membri del team che inviti compiete nell'app e attraverso l'API, compresi i webhook che configuri.

Le istruzioni ulteriori vanno inviate per iscritto a {{controller.email}}; se richiedono funzioni che il servizio non offre, devono essere concordate tra le parti. Se riteniamo che un'istruzione violi il GDPR o altre disposizioni in materia di protezione dei dati, te lo comunichiamo immediatamente.

## 5. Riservatezza

L'accesso ai sistemi di produzione è riservato agli amministratori di {{controller.name}}. Garantiamo che le persone autorizzate a trattare i dati si siano impegnate alla riservatezza o abbiano un adeguato obbligo legale di riservatezza (art. 28, par. 3, lett. b), GDPR).

## 6. Misure di sicurezza

Adottiamo misure tecniche e organizzative adeguate al rischio (art. 32 GDPR). Le misure in essere sono:

| Ambito | Misura |
| --- | --- |
| Luogo dei dati | tutti i dati sono conservati nella regione AWS eu-south-1 (Milano, Italia) |
| Cifratura | dati a riposo cifrati con chiavi AWS KMS; dati in transito protetti con TLS |
| Accesso degli utenti | password gestite da Amazon Cognito, che OpenFatture non vede né conserva; email verificata con un codice di 6 cifre; autenticazione a due fattori facoltativa con un'app TOTP; accesso senza password con un codice inviato per email |
| Accesso ai sistemi | accesso ai sistemi di produzione riservato agli amministratori del fornitore |
| Protezione dell'API | firewall per applicazioni web (AWS WAF) che limita le richieste per indirizzo IP |
| Archivio fiscale | originali fiscali conservati in Amazon S3 in un archivio con blocco di conservazione (retention lock) |
| Log | log delle richieste conservati 30 giorni; query string e chiavi API vengono rimosse |
| Backup | ripristino point-in-time di DynamoDB (finestra mobile di 35 giorni) ed esportazioni delle tabelle cancellate dopo circa 90 giorni |
| Modalità di test | nulla viene inviato al SdI; gli esiti sono simulati |
| Sito web | Amazon CloudFront distribuisce solo i file statici del sito; nessun dato dell'account o delle fatture passa dalle sue cache |

Puoi rafforzare la sicurezza del tuo account attivando l'autenticazione a due fattori e custodendo le credenziali e le chiavi API. Possiamo aggiornare le misure nel tempo senza ridurre il livello complessivo di protezione.

## 7. Sub-responsabili

Ci dai un'autorizzazione scritta generale a ricorrere ai sub-responsabili elencati qui (art. 28, par. 2, GDPR):

| Sub-responsabile | Sede | Attività | Quando |
| --- | --- | --- | --- |
| Amazon Web Services EMEA SARL | Lussemburgo | infrastruttura cloud nella regione eu-south-1 (Milano): accesso (Amazon Cognito), dati (Amazon DynamoDB), file (Amazon S3), email (Amazon SES), API (AWS Lambda, API Gateway, AWS WAF) | sempre |
| Aruba PEC S.p.A. | Italia | intermediario accreditato per la trasmissione delle fatture al SdI | solo se attivi questo canale (disattivato per impostazione predefinita; nella fase pilota solo se il prodotto lo rende disponibile) |

Imponiamo a ogni sub-responsabile, con un contratto scritto, gli stessi obblighi in materia di protezione dei dati previsti da questo accordo e rispondiamo nei tuoi confronti del loro adempimento (art. 28, par. 4, GDPR).

**Modifiche.** Ti informiamo in anticipo, con un preavviso ragionevole, di ogni aggiunta o sostituzione di sub-responsabili, all'indirizzo email del tuo account o nell'app. Puoi opporti per motivi legati alla protezione dei dati scrivendo a {{controller.email}} prima che la modifica abbia effetto. Cerchiamo una soluzione in buona fede; in mancanza di accordo puoi recedere dai termini chiudendo il tuo account, dopo aver esportato i dati, senza penali.

**Destinatari che non sono sub-responsabili.** Il Sistema di Interscambio dell'Agenzia delle Entrate riceve le fatture trasmesse: è un destinatario per legge e un titolare autonomo, non un nostro sub-responsabile. Non sono nostri sub-responsabili neppure i sistemi, tuoi o di terzi, a cui scegli di inviare dati tramite l'API o i webhook.

## 8. Trasferimenti fuori dallo SEE

I dati sono conservati nell'Unione europea, nella regione AWS eu-south-1 (Milano, Italia). Non trasferiamo dati fuori dallo Spazio economico europeo (SEE) se non su tue istruzioni o tramite i sub-responsabili autorizzati, con garanzie adeguate (artt. 44-49 GDPR). Per ogni eventuale trasferimento fuori dal SEE da parte di Amazon Web Services si applica l'AWS GDPR Data Processing Addendum, che include le clausole contrattuali tipo adottate dalla Commissione europea (art. 46 GDPR). Amazon CloudFront, una rete globale di distribuzione dei contenuti, serve solo i file statici del sito e non tratta dati dell'account o delle fatture.

## 9. Assistenza al titolare

### Richieste degli interessati

Tenendo conto della natura del trattamento, ti assistiamo con misure tecniche e organizzative adeguate, nella misura in cui ciò sia possibile, nel dare seguito alle richieste degli interessati (artt. 12-22 GDPR):

- accesso e portabilità: puoi esportare i dati in qualsiasi momento (XML, PDF, CSV, JSON);
- rettifica: puoi correggere nell'app le bozze e i dati non fiscali; una fattura finalizzata non si modifica, si corregge con una nota di credito;
- cancellazione: gli originali fiscali non vengono cancellati prima della fine del periodo di conservazione previsto dalla legge, salvo che la legge lo imponga o che tu ci dia per iscritto un'istruzione diversa (sezione 11); in tal caso procediamo con una procedura documentata e soggetta ad audit.

Se un interessato si rivolge direttamente a noi per dati che trattiamo per tuo conto, ti inoltriamo la richiesta senza ingiustificato ritardo e non rispondiamo nel merito senza tue istruzioni.

### Sicurezza, violazioni e valutazioni d'impatto

Tenendo conto della natura del trattamento e delle informazioni di cui disponiamo, ti assistiamo nel rispettare gli obblighi degli artt. 32-36 GDPR (sicurezza, notifica e comunicazione delle violazioni, valutazione d'impatto, consultazione preventiva), fornendoti su richiesta le informazioni ragionevolmente necessarie.

## 10. Violazioni dei dati personali

Ti notifichiamo senza ingiustificato ritardo, dopo esserne venuti a conoscenza, ogni violazione dei dati personali che trattiamo per tuo conto (art. 33, par. 2, GDPR), all'indirizzo email del tuo account. La notifica descrive, per quanto noto, la natura della violazione, le categorie e il numero approssimativo di interessati e di registrazioni coinvolti, le probabili conseguenze, le misure adottate o proposte, anche per attenuarne gli effetti, e il punto di contatto per ulteriori informazioni ({{controller.email}}). Le informazioni possono essere fornite in fasi successive. Adottiamo misure per contenere la violazione e attenuarne gli effetti. La notifica al Garante per la protezione dei dati personali e la comunicazione agli interessati (artt. 33 e 34 GDPR) spettano a te, con la nostra assistenza.

## 11. Fine del trattamento: restituzione e cancellazione

- Restituzione: in qualsiasi momento, e prima di chiudere l'account, puoi esportare tutti i tuoi dati (XML, PDF, CSV, JSON).
- Alla chiusura dell'account l'azienda viene bloccata e i dati non fiscali (sessioni, chiavi API, webhook, bozze, prodotti, dati di test) sono cancellati dopo 30 giorni.
- Gli originali fiscali (XML trasmessi al SdI, ricevute del SdI, fatture ricevute) sono conservati, su tua istruzione data con questo accordo, per almeno 10 anni (art. 2220 c.c.; art. 39 d.P.R. 633/1972, che rinvia all'art. 22 d.P.R. 600/1973), più a lungo se ce lo chiedi per iscritto perché gli accertamenti relativi a quel periodo non sono ancora definitivi, in un archivio con blocco di conservazione di 11 anni, e poi eliminati da una procedura programmata. Puoi darci per iscritto un'istruzione diversa (art. 28, par. 3, lett. g), GDPR), per esempio di cancellarli dopo averli esportati: in tal caso li cancelliamo con la procedura di cancellazione documentata, e la loro conservazione resta a tuo carico.
- Dati di test, bozze, anteprime, documenti annullati e documenti finalizzati mai inviati non sono bloccati e sono cancellati secondo regole automatiche o alla chiusura.
- I dati cancellati scompaiono dai backup entro circa 90 giorni.

## 12. Informazioni e verifiche

Ti mettiamo a disposizione le informazioni necessarie a dimostrare il rispetto degli obblighi dell'art. 28 GDPR: questo accordo, la descrizione delle misure di sicurezza, l'elenco dei sub-responsabili e, su richiesta scritta, ulteriori informazioni ragionevoli. Consentiamo e contribuiamo alle attività di revisione, comprese le ispezioni, svolte da te o da un revisore da te incaricato e vincolato alla riservatezza (art. 28, par. 3, lett. h), GDPR). La verifica va richiesta per iscritto a {{controller.email}} con un preavviso ragionevole, si svolge in tempi concordati, senza intralciare il servizio e senza accesso ai dati di altri clienti; i relativi costi sono a tuo carico. Le verifiche sui sub-responsabili si svolgono nei limiti dei rispettivi contratti.

## 13. Responsabilità

Ciascuna parte risponde secondo l'art. 82 GDPR. Rispondiamo del danno causato dal trattamento solo se non abbiamo adempiuto gli obblighi del GDPR specificamente diretti ai responsabili del trattamento o se abbiamo agito in modo difforme o contrario alle tue legittime istruzioni; siamo esonerati se dimostriamo che l'evento dannoso non ci è in alcun modo imputabile. Se entrambe le parti sono responsabili dello stesso danno, ciascuna risponde in solido verso l'interessato per l'intero danno e può rivalersi sull'altra per la parte di responsabilità di questa (art. 82, parr. 4 e 5, GDPR). Le eventuali limitazioni di responsabilità previste dai termini si applicano nei limiti consentiti dalla legge e non escludono la responsabilità per dolo o colpa grave (art. 1229 c.c.).

## 14. Durata, modifiche e prevalenza

Questo accordo resta in vigore finché sono in vigore i termini e, dopo la chiusura dell'account, finché trattiamo dati per tuo conto, compreso l'archivio degli originali fiscali. Le modifiche seguono la procedura prevista dai termini. In caso di contrasto tra i termini e questo accordo in materia di protezione dei dati personali, prevale questo accordo.

## Allegato: dettagli del trattamento

| Voce | Dettaglio |
| --- | --- |
| Titolare | tu, l'utente che usa OpenFatture per la propria attività |
| Responsabile | {{controller.name}}, {{controller.address}}, partita IVA {{controller.vat_number}}; contatti: {{controller.email}}; RPD: {{controller.dpo}} |
| Oggetto | dati personali di terzi che inserisci o importi in OpenFatture |
| Durata | durata dei termini; dopo la chiusura, i tempi di cancellazione e di conservazione degli originali fiscali indicati nella sezione 11 |
| Natura | hosting, redazione, validazione, generazione di XML e PDF, trasmissione al SdI tramite il canale che scegli, archiviazione, esportazione |
| Finalità | fornirti il servizio di fatturazione elettronica descritto nei termini |
| Tipi di dati | dati di clienti e fornitori (nomi, codice fiscale, partita IVA, indirizzi, PEC o codice destinatario, email); righe, descrizioni e importi delle fatture; IBAN; fatture ricevute; email e ruolo dei membri del team |
| Interessati | tuoi clienti, fornitori e loro referenti; membri del tuo team |
| Dati particolari e giudiziari | da non inserire salvo che sia lecito e strettamente necessario (artt. 9 e 10 GDPR) |
| Luogo del trattamento | regione AWS eu-south-1 (Milano, Italia) |
| Sub-responsabili | Amazon Web Services EMEA SARL (Lussemburgo); Aruba PEC S.p.A. (Italia), solo se attivi l'intermediario |
| Destinatari per legge | Sistema di Interscambio dell'Agenzia delle Entrate, titolare autonomo |
| Conservazione | dati non fiscali: cancellati 30 giorni dopo la chiusura; originali fiscali: almeno 10 anni in un archivio con blocco di conservazione di 11 anni e poi cancellati, più a lungo se ce lo chiedi per iscritto perché gli accertamenti relativi a quel periodo non sono ancora definitivi, prima se ci dai per iscritto l'istruzione di cancellarli (sezione 11); backup: circa 90 giorni |
| Misure di sicurezza | sezione 6 |
