import type { Locale } from '@openfatture/domain/codes';

/** One practical constraint per endpoint. Signatures, schemas, statuses and examples come from OpenAPI. */
const notes: Record<string, [string, string]> = {
  listEvents: [
    'Segui next_cursor anche dopo una pagina vuota. Usa since per rileggere una finestra di tempo e scarta gli ID già salvati.',
    'Follow next_cursor even on an empty page. Overlap time windows with since and deduplicate by event ID.',
  ],
  retrieveEvent: [
    'Usa data.id per leggere la risorsa aggiornata. L’evento resta disponibile per 30 giorni.',
    'Use data.id to fetch the current resource. An event stays available for 30 days.',
  ],
  listWebhookEndpoints: [
    'Se perdi la risposta alla creazione, trova l’URL e ruota la chiave di firma.',
    'If you lose the creation response, find the URL and rotate its signing key.',
  ],
  retrieveWebhookEndpoint: [
    'Conserva l’ETag per modificare l’endpoint. secret_version distingue le rotazioni.',
    'Keep the ETag for updates. Use secret_version to distinguish rotations.',
  ],
  createWebhookEndpoint: [
    'Salva subito secret. Scegli un URL pubblico HTTPS che controlli anche per gli eventi di prova.',
    'Save secret immediately. Use a public HTTPS URL you control even for test events.',
  ],
  updateWebhookEndpoint: [
    'Riattivando l’endpoint autorizzi le consegne future con i tuoi permessi. Recupera gli eventi precedenti separatamente.',
    'Re-enabling authorizes future deliveries with your permissions. Recover earlier events separately.',
  ],
  deleteWebhookEndpoint: [
    'Le richieste già in corso possono concludersi. Consulta la cronologia con il vecchio ID.',
    'Requests already in flight can finish. Query history using the old endpoint ID.',
  ],
  rollWebhookSecret: [
    'Usa overlap_seconds=0 se la chiave è compromessa. Per una rotazione pianificata puoi scegliere fino a 86400 secondi.',
    'Use overlap_seconds=0 after exposure. Planned rotations can overlap for up to 86400 seconds.',
  ],
  testWebhookEndpoint: [
    'Il test contatta l’URL registrato e non invia fatture. Controlla l’esito nel registro delle consegne.',
    'The test contacts the destination without submitting an invoice. Inspect the result in the delivery log.',
  ],
  listWebhookDeliveries: [
    'Filtra per endpoint o evento e leggi next_attempt_at prima di ripetere una consegna.',
    'Filter by endpoint or event and inspect next_attempt_at before replaying.',
  ],
  retrieveWebhookDelivery: [
    'Confronta i tentativi e la versione della chiave. Il corpo della risposta del servizio viene scartato.',
    'Compare attempts and signing key versions. The receiver’s response body is discarded.',
  ],
  replayWebhookDelivery: [
    'La nuova consegna mantiene lo stesso ID evento. Lo SdI non viene contattato.',
    'The new delivery keeps the same event ID. This never contacts SdI.',
  ],
  redeliverEvent: [
    'Per un evento perso durante una pausa indica un endpoint attivo che riceve quel tipo di evento.',
    'To recover an event missed during a pause, select an enabled endpoint subscribed to its type.',
  ],
  listTransmissionExceptions: [
    'Le soglie di 30 minuti e 5 giorni servono a organizzare i controlli. Consulta anche i casi già presi in carico.',
    'The 30-minute and five-day thresholds organize follow-up. Include cases already being handled.',
  ],
  retrieveTransmissionException: [
    'Confronta l’esito corrente con il tentativo originale. Una ricevuta tardiva può chiudere l’anomalia.',
    'Compare the current outcome with the original attempt. A late receipt can clear a case.',
  ],
  acknowledgeTransmissionException: [
    'Indica entrambe le versioni appena lette. Prendere in carico non modifica l’esito fiscale e non invia la fattura.',
    'Supply both versions just reviewed. Taking ownership does not change fiscal status or send an invoice.',
  ],
  previewInvoiceSubmission: [
    'Confronta l’XML originale con il profilo e il prossimo numero del sezionale. La verifica non riserva il numero e non invia il file.',
    'Compare the original XML with the current profile and the next register number. This does not reserve a number or send a file.',
  ],
  createInvoiceImport: [
    'Importa una vendita o un acquisto storico con copie di lavoro dei file. Un invio ripetuto e identico restituisce lo stesso record.',
    'Keep working copies of one historic sale or purchase. An exact repeat returns the same record.',
  ],
  listInvoiceImports: [
    'Sfoglia le revisioni in ordine inverso con next_before.',
    'Page through revisions newest first with next_before.',
  ],
  retrieveInvoiceImport: [
    'Leggi le prove dichiarate e i rilievi su ogni corpo del file.',
    'Read the declared evidence and the findings for each body.',
  ],
  retrieveInvoiceImportFile: [
    'L’indice zero è l’originale. Verifica i byte dopo la decodifica base64.',
    'Index zero is the original. Check the bytes after base64 decoding.',
  ],
  createHistoryExport: [
    'Fissa l’ultima sequenza e l’impronta dell’intero storico importato.',
    'Capture the last sequence and root digest for the entire import history.',
  ],
  retrieveHistoryExport: [
    'Riparti da next_after fino alla fine. Controlla unavailable su ogni pagina.',
    'Follow next_after to the end. Inspect unavailable on each page.',
  ],
  simulateReceivedInvoice: [
    'Carica solo dati fittizi. Simula anche metadati mancanti o un’impronta diversa.',
    'Use fictional data only. Try missing metadata and an incorrect digest as well.',
  ],
  listSimulatedReceivedInvoices: [
    'In produzione usa la lista delle consegne effettive.',
    'Use the separate real delivery list in production.',
  ],
  retrieveReceivedInvoice: [
    'Controlla i rilievi sul file e sul singolo corpo prima di decidere.',
    'Read both file and body findings before recording a decision.',
  ],
  retrieveReceivedFile: [
    'Ricalcola SHA-256 sui byte dopo la decodifica base64.',
    'Recompute SHA-256 on the decoded file bytes.',
  ],
  reviewReceivedInvoice: [
    'Riporta versione, impronta, indice e, per l’approvazione, importo esatto. La decisione riguarda solo la contabilità interna.',
    'Send the current version, digest, body index and exact amount for approval. This decision affects only internal accounting.',
  ],
  listPurchaseReviews: [
    'Usa la versione per ricostruire la cronologia di un singolo corpo.',
    'Use the version to reconstruct decisions on one body.',
  ],
  listPurchases: [
    'Consulta le partite approvate separatamente dai file ricevuti.',
    'Review approved payables separately from received files.',
  ],
  retrievePurchase: [
    'Usa received_invoice e body_index per riaprire la fonte.',
    'Use received_invoice and body_index to reopen the source.',
  ],
  createAppInstallation: [
    'Crea una delega per una sola impresa e modalità. Poi crea una chiave con installation.',
    'Grant one company and mode. Then create a key with installation.',
  ],
  listAppInstallations: [
    'Controlla anche le app scadute e revocate.',
    'Include expired and revoked apps in the access review.',
  ],
  retrieveAppInstallation: [
    'Verifica chi ha dato il consenso, permessi e scadenza.',
    'Check who granted access, the rights and expiry.',
  ],
  revokeAppInstallation: [
    'Disabilita tutte le chiavi collegate. Gli invii già accodati proseguono.',
    'Disable all attached keys. Already queued invoices continue.',
  ],
  listUsage: [
    'Usa il mese di Roma. Somma page_units su tutte le pagine. Nessun addebito.',
    'Use the month in Rome. Sum page_units across all pages. No charges.',
  ],
  listOpenItems: [
    'Scegli incassi o pagamenti. Segui next_cursor anche dopo una pagina vuota.',
    'Choose receivables or payables. Follow next_cursor even on an empty page.',
  ],
  retrieveOpenItem: [
    'Prendi balance_token dal saldo corrente. Verifica le note e le sospensioni.',
    'Take balance_token from the latest balance. Check credits and holds.',
  ],
  createCollectionHold: [
    'Una sospensione blocca i solleciti. Usa null per rimuoverla.',
    'A hold prevents reminders. Pass null to release it.',
  ],
  listInvoicePayments: [
    'Somma gli incassi e sottrai gli storni.',
    'Sum receipts and subtract reversals.',
  ],
  createInvoicePayment: [
    'Usa un riferimento univoco. La registrazione non esegue un bonifico.',
    'Use a unique reference. Recording cash never initiates a bank transfer.',
  ],
  listPurchasePayments: [
    'Rileggi gli storni prima di pagare il fornitore.',
    'Inspect reversals when reconciling the supplier.',
  ],
  createPurchasePayment: [
    'Registra solo un pagamento già verificato oppure storna una registrazione errata.',
    'Record a verified outgoing payment or reverse an incorrect entry.',
  ],
  createPeriodExport: [
    'Scegli un mese a Roma e controlla le eccezioni. Un aggiornamento successivo produce un nuovo prospetto.',
    'Select a Rome month and inspect exceptions. A later change produces a new report.',
  ],
  listPeriodExports: [
    'Conserva ID e impronta delle versioni che invii al commercialista.',
    'Keep the ID and digest of each report you share with your accountant.',
  ],
  retrievePeriodExport: [
    'Verifica l’impronta di report e ricalcola i totali con lo strumento offline.',
    'Verify the report digest and recompute totals with the offline tool.',
  ],
  proposeNumberingOpening: [
    'Trasferisci un sezionale annuale con il solo rapporto locale. Il progressivo resta sospeso fino alla conferma del titolare.',
    'Transfer one annual book using the local report. Numbering stays on hold until the owner confirms the handover.',
  ],
  listNumberingOpenings: [
    'Controlla le proposte in attesa, superate e approvate.',
    'Review pending, superseded and approved handovers.',
  ],
  retrieveNumberingOpening: [
    'Confronta numero, data e impronte con le prove conservate.',
    'Match the first free number, date and digests against the retained evidence.',
  ],
  approveNumberingOpening: [
    'Il titolare conferma il primo numero libero e la disattivazione delle scritture precedenti.',
    'The owner confirms the first free number and that the previous system has stopped issuing.',
  ],
  retrieveReceivingRoute: [
    'Verifica separatamente acquirente, canale e indirizzo osservato sul portale.',
    'Check buyer, channel and observed portal address separately.',
  ],
  listReceivingRegistrations: [
    'Confronta le impronte delle prove locali con le verifiche dei titolari.',
    'Compare local evidence digests with past owner checks.',
  ],
  recordReceivingRegistration: [
    'Registra solo ciò che hai verificato sul portale. Il canale resta invariato.',
    'Record only what you checked in the portal. The channel stays unchanged.',
  ],
  retrievePreservation: [
    'Conserva l’impronta e il numero di sequenza prima di esportare il registro.',
    'Save the root digest and sequence before exporting the evidence journal.',
  ],
  recordPreservationPolicy: [
    'Usa la data e l’ambito dell’accordo verificato dal titolare, anche per il pregresso.',
    'Use the dates and scope reviewed by the owner, including any backfill.',
  ],
  retrievePreservationItem: [
    'Confronta l’impronta dell’originale con i file del conservatore.',
    'Compare the original digest with the files from the preservation service.',
  ],
  retrievePreservationHandoff: [
    'Verifica azienda, ambiente e accordo. Rileggi la scheda prima di ogni versamento esterno e controlla i duplicati.',
    'Check company, mode and agreement. Re-read before any external deposit and check for duplicates.',
  ],
  recordPreservationObservation: [
    'Verifica le prove con il servizio. Per AdE, se allowed_actions lo consente, puoi partire dall’esito di esibizione. Nessun file viene inviato.',
    'Verify the evidence with the service. For AdE you can start with the retrieval outcome when allowed_actions permits. No files are sent.',
  ],
  listPreservationRecords: [
    'Verifica ogni impronta e il collegamento al record precedente.',
    'Check each digest and its link to the previous record.',
  ],
  previewCommunication: [
    'Leggi blocked prima di mostrare contenuto e destinatario. Per i promemoria serve anche collections:read.',
    'Check blocked before showing the content and recipient. Reminders also require collections:read.',
  ],
  prepareCommunication: [
    'Conferma i dati dopo averli letti. In prova il messaggio resta nella posta interna. In produzione viene preparata una bozza.',
    'Confirm after reading the message. Test captures stay in the mailbox. Live preparation creates an unsent draft.',
  ],
  retrieveCommunicationDraft: [
    'Salva eml senza convertire i fine riga e verifica il digest. Apri la bozza nel client di posta e ricontrolla i dati.',
    'Save eml without changing line endings and check its digest. Open in a trusted mail client and review the draft.',
  ],
  observeCommunication: [
    'Registra solo un esito osservato e conserva la prova. Un reclamo o rimbalzo blocca altri messaggi allo stesso indirizzo.',
    'Record only an observed outcome and retain evidence. A complaint or bounce blocks new messages to this address.',
  ],
  listCommunications: [
    'Leggi separatamente copie e promemoria. L’esito dichiarato è distinto dallo SdI e dal saldo.',
    'Read copies and reminders separately. A reported outcome is independent from SdI and payment.',
  ],
  listTestMail: [
    'Cerca i messaggi del tipo scelto nella posta di test. Non partono email.',
    'Check the test mailbox for the selected message kind. No emails leave the app.',
  ],
  retrieveHistoricalCreditBasis: [
    'Confronta per aliquota imponibile e IVA residui con il registro completo, incluse le note emesse altrove.',
    'Compare remaining net and VAT per rate with the full register, including credits created elsewhere.',
  ],
  recordHistoricalCreditReview: [
    'Il titolare conferma con la propria sessione. Conserva separatamente il riscontro del registro e controlla la ricevuta di ogni file.',
    'Use the owner session. Retain the independent reconciliation evidence and check every receipt.',
  ],
  listHistoricalCreditReviews: [
    'Ogni verifica riguarda gli stessi byte, anche tra revisioni. Leggi il riepilogo aggiornato prima di proseguire.',
    'Decisions follow the same bytes across revisions. Recheck the latest basis before proceeding.',
  ],
  createHistoricalCreditNote: [
    'Usa la verifica corrente del titolare. Specifica cliente verificato, aliquota per riga e totale atteso. La numerazione riserva gli importi.',
    'Use the current owner approval, checked buyer, per-line VAT and expected gross amount. Numbering reserves the credit.',
  ],
  retrieveAccessReport: [
    'Verifica coverage, anche per le chiavi dell’account. La revoca di un ruolo personale può lasciare attive le chiavi e le app.',
    'Check coverage, including account keys. A person’s removal may leave keys and installations active.',
  ],
  retrieveLiveWorkspace: [
    'Confronta azienda, ruolo e revisione. Aggiorna i dati prima di confermare. Ogni operazione ricontrolla i permessi.',
    'Match the business, role and revision. Refresh before confirmation. Every operation still checks its permissions.',
  ],
  listPurchaseClassifications: [
    'La prima voce è quella corrente. Verifica la versione e la sequenza delle impronte.',
    'The first entry is current. Check the version and the chain of record digests.',
  ],
  classifyPurchase: [
    'Parti dal corpo approvato. Puoi riaprire la categoria senza modificare il debito.',
    'Start from the approved body. Reopening its category leaves the payable unchanged.',
  ],
  searchPurchaseInbox: [
    'Invia i filtri nel corpo. Verifica le pagine successive e i file con dati incompleti prima di concludere il controllo.',
    'Keep filters in the body. Check further pages and files with incomplete data before closing a review.',
  ],
  getPurchaseInboxSummary: [
    'Somma le pagine di una sola azienda e modalità. I file incompleti possono avere altri corpi. Verifica gli originali prima dell’approvazione.',
    'Add pages for a single company and mode. Incomplete files can have more bodies. Review the originals before approval.',
  ],
  getTransmissionExceptionSummary: [
    'Per contare i casi somma quelli da prendere in carico e quelli già assegnati. I motivi descrivono gli stessi casi. Segui tutti i cursori.',
    'Count open and acknowledged cases once. The reason counts describe the same cases. Follow every cursor.',
  ],
  listCustomerNotices: [
    'Usa il numero del tentativo con mancata consegna. Tieni separati l’avviso al cliente e la presa in carico del caso.',
    'Use the attempt with the MC notice. Taking responsibility for a case is separate from reporting customer contact.',
  ],
  recordCustomerNotice: [
    'Conserva la prova in privato. Passa soltanto l’impronta e i dati del controllo. La dichiarazione non invia messaggi.',
    'Keep the evidence private. Submit only its digest and the review details. Recording contact sends no message.',
  ],
  listStatementMovements: [
    'Filtra per data contabile e segui ogni cursore, anche dopo una pagina senza corrispondenze.',
    'Filter by booking month and follow every cursor, including after an empty page.',
  ],
  retrieveStatementMovement: [
    'Verifica il conto, il verso e il residuo prima di procedere. Una voce esclusa conserva l’importo.',
    'Check the account, direction and remaining amount first. An excluded entry keeps its amount.',
  ],
  importStatementMovement: [
    'Mantieni lo stesso codice conto e la stessa impronta del riferimento anche negli estratti sovrapposti. Conserva il file originale.',
    'Keep the same account alias and reference digest across overlapping exports. Keep the original file privately.',
  ],
  listStatementAdjustments: [
    'Controlla il residuo della voce. Riparti dalla prima pagina se lo storico è cambiato.',
    'Check the remaining amount. Start over at the first page if the history changed.',
  ],
  retrievePaymentReconciliation: [
    'Controlla il verso e il residuo del pagamento prima di abbinarlo. Usa un movimento opposto per un rimborso effettivo.',
    'Check direction and remaining payment amount before matching. Use an opposite movement for a real return.',
  ],
  adjustStatementMovement: [
    'Rileggi le due impronte. Per correggere una quota annulla l’intero abbinamento e inserisci la quota corretta.',
    'Check both review digests. To correct a portion, release the full allocation and enter the corrected amount.',
  ],
  listPaymentReconciliations: [
    'Il mese segue la registrazione di cassa. Verifica documento e riferimento anche quando gli importi coincidono.',
    'The month follows the cash date. Check document and reference even when the amounts agree.',
  ],
  createStatementExport: [
    'Copia ID e impronta dal prospetto mensile. Se cambiano i pagamenti, prepara un nuovo prospetto.',
    'Use the ID and digest of the monthly close. Refresh the close if postings changed.',
  ],
  listStatementExports: [
    'Filtra per period_export per confrontare versioni dello stesso prospetto.',
    'Filter by period_export to compare revisions tied to one monthly close.',
  ],
  retrieveStatementExport: [
    'Conserva entrambi i file e confronta le impronte prima di leggere i totali.',
    'Keep both files and check their digests before using the totals.',
  ],
  retrieveUsageSummary: [
    'Leggi tutte le pagine dei consumi e confronta l’impronta delle voci del mese. Una chiave di un’app vede solo la propria installazione.',
    'Read all usage pages and compare the digest of the month’s records. An app key sees only its own installation.',
  ],
  listQuotes: [
    'Segui next_cursor anche dopo una pagina senza risultati.',
    'Follow next_cursor even after a page without matches.',
  ],
  retrieveQuote: [
    'Verifica lo stato attuale della fattura tramite conversion.invoice.',
    'Use conversion.invoice to check the current invoice separately.',
  ],
  createQuote: [
    'Copia review_hash dall’anteprima di oggi e conserva il riferimento per i tentativi successivi.',
    'Use today’s invoice preview hash and keep the reference stable on retry.',
  ],
  recordQuoteDecision: [
    'Conserva la prova in privato e registra solo il suo SHA-256 entro la scadenza.',
    'Keep the evidence private and record its SHA-256 before expiry.',
  ],
  convertQuote: [
    'Confronta decision_sha256 e il totale. La bozza resta senza numero.',
    'Check decision_sha256 and the total. The draft stays unnumbered.',
  ],
  retrieveQuotePdf: [
    'Verifica lo stato attuale del preventivo prima di condividere le condizioni originali.',
    'Check the latest status of the quote before sharing its original terms.',
  ],
  listDeliveryNotes: [
    'Crea due DDT e filtra per mese e cliente. Segui anche i cursori delle pagine vuote.',
    'Create two delivery notes and filter by month and customer. Follow cursors on empty pages too.',
  ],
  registerDeliveryNote: [
    'La bozza mantiene il riferimento. Solo l’emissione consuma il numero DDT.',
    'A draft reserves the reference. Only issue consumes a DDT number.',
  ],
  retrieveDeliveryNote: [
    'Controlla stato e quantità per riga. Aggiorna il documento prima della conferma.',
    'Check state and quantities by line. Refresh the document before confirming.',
  ],
  reviseDeliveryNote: [
    'Ripeti tutti i dati e confronta versione e impronta prima di confermare.',
    'Supply all details again. Check the version and digest before confirming.',
  ],
  cancelDeliveryDraft: [
    'La bozza annullata resta consultabile. Il suo riferimento rimane occupato.',
    'A cancelled draft stays on file. The original reference remains taken.',
  ],
  issueDeliveryNote: [
    'Controlla il prossimo numero e la serie dedicata. Se la risposta si perde, rileggi il DDT.',
    'Check the next number and dedicated series. If the reply is lost, retrieve the note.',
  ],
  recordDeliveryDispatch: [
    'Registra una sola volta la partenza o il mancato utilizzo. Conserva la prova originale.',
    'Record departure or non-use once. Keep the original evidence.',
  ],
  previewDeliveryBilling: [
    'Usa le quantità residue degli ultimi DDT e controlla i riferimenti di riga.',
    'Use current DDT quantities and check the line assignments.',
  ],
  createDeliveryBilling: [
    'Conferma i dati dell’anteprima. Una risposta persa si recupera con lo stesso corpo e utente.',
    'Confirm the preview. Repeat as the same actor with an identical body after a lost reply.',
  ],
  retrieveDeliveryBilling: [
    'Controlla la bozza collegata e l’eventuale rilascio delle quantità.',
    'Check the linked draft and any subsequent release.',
  ],
  listDeliveryBillings: [
    'Segui i cursori fino alla fine per ricostruire gli utilizzi del DDT.',
    'Follow all cursors to trace each use of the delivery note.',
  ],
  retrieveDeliveryNotePdf: [
    'Indica la versione appena controllata. Se ricevi 412, rileggi il DDT prima di stamparlo. Ogni pagina delle prove e dei DDT annullati o in bozza riporta un avviso.',
    'Send the revision you just reviewed. On 412 read the note again before printing. Every test, cancelled or draft page carries a warning.',
  ],
  previewRecurringInvoice: [
    'Parti da una TD01 emessa per un cliente salvato. Controlla tutte le date e la scadenza del pagamento.',
    'Start from an issued TD01 for a saved customer. Check every draft and payment date.',
  ],
  createRecurringInvoice: [
    'Conferma la stessa proposta e conserva il riferimento univoco. Non viene assegnato un numero.',
    'Confirm the same proposal and keep the unique reference. No number is assigned.',
  ],
  listRecurringInvoices: [
    'Filtra per data di oggi o arretrati. Segui il cursore anche su pagine vuote.',
    'Filter for today or overdue dates. Follow the cursor even on empty pages.',
  ],
  retrieveRecurringInvoice: [
    'Controlla next e lo storico. Il collegamento resta anche se elimini la bozza.',
    'Check next and the history. The link survives deletion of a draft.',
  ],
  changeRecurringInvoice: [
    'Conferma la versione esatta. Per saltare una data indica anche la chiave di quel ciclo.',
    'Confirm the exact version. Skipping a date also requires the key for that cycle.',
  ],
  draftRecurringInvoice: [
    'Genera solo la bozza prevista oggi a Roma. Dopo una risposta persa ripeti la stessa richiesta.',
    'Only generate the draft due today in Rome. After a lost reply repeat the same request.',
  ],
  retrieveRecurringInvoiceAutomation: [
    'Solo il titolare dell’attività può verificare il servizio. Controlla la modalità e la versione del piano.',
    'Only the company owner can check the service. Confirm the mode and schedule version.',
  ],
  setRecurringInvoiceAutomation: [
    'Autorizza solo il piano esaminato. La sospensione rimuove la delega e gli invii restano separati.',
    'Grant only the reviewed plan. Pausing removes the grant. Sending remains separate.',
  ],
  previewForeignPurchase: [
    'Distingui servizi, acquisti intracomunitari e beni già in Italia. Calcola prima l’impronta dell’originale.',
    'Distinguish services, intra-EU acquisitions and goods already in Italy. Hash the original file first.',
  ],
  createForeignPurchase: [
    'Verifica anche gli altri canali. Ripeti la stessa richiesta con la stessa identità se perdi la risposta.',
    'Check other reporting channels. Retry with the same identity and body if the response is lost.',
  ],
  listForeignPurchases: [
    'Le operazioni fuori dalla comunicazione restano qui senza una bozza collegata.',
    'Purchases outside reporting still appear here without a linked draft.',
  ],
  retrieveForeignPurchase: [
    'Confronta l’impronta con l’originale che conservi. Il file rimane presso di te.',
    'Compare the fingerprint with the original you retain. The file stays with you.',
  ],
  listSelfInvoices: [
    'Filtra per data del documento. Anche una pagina vuota può avere un cursore successivo.',
    'Filter by the document date. An empty page may still have a next cursor.',
  ],
  retrieveSelfInvoice: [
    'Confronta fornitore e acquirente e separa il totale del fornitore dall’IVA calcolata in Italia.',
    'Check supplier and buyer roles and distinguish the supplier amount from the VAT calculated in Italy.',
  ],
  simulateSelfInvoice: [
    'Conferma l’impronta della verifica e usa il prossimo tentativo disponibile. La prova non lascia l’ambiente di test.',
    'Use the review digest and the next available attempt. This exercise stays in the sandbox.',
  ],
  listSelfInvoiceSimulations: [
    'Ogni prova è indipendente. Un esito simulato non cambia la bozza.',
    'Each trial is independent. The draft remains unchanged after a simulation.',
  ],
  downloadSelfInvoiceSimulation: [
    'Confronta l’impronta con la prova selezionata. Non inviare il file allo SdI.',
    'Compare the digest with that attempt. Never submit a test file to SdI.',
  ],
  simulateInvoiceSubmission: [
    'Ripeti il confronto sul file di prova. Dopo uno scarto usa corrects per tenere il numero e il riferimento originali.',
    'Repeat the comparison with the marked file. After a rejection use corrects to keep the original number and reference.',
  ],
  listInvoiceSubmissionSimulations: [
    'Filtra per riferimento del gestionale. Segui next_cursor anche dopo una pagina vuota.',
    'Filter by the ERP reference. Follow next_cursor even after an empty page.',
  ],
  retrieveInvoiceSubmissionSimulation: [
    'Controlla il primo tentativo e il numero di prova. Questa simulazione non produce una ricevuta dello SdI.',
    'Check the first attempt and test number. This exercise cannot produce an SdI receipt.',
  ],
  downloadInvoiceSubmissionSimulation: [
    'Decodifica content_base64 e verifica entrambe le impronte. Non inviare il file di prova.',
    'Decode content_base64 and verify both hashes. Never send this test file.',
  ],
  listRequestLogs: [
    'Usa la sessione di un titolare o amministratore. Anche una pagina vuota può avere un cursore successivo.',
    'Use an owner or administrator session. Follow the next cursor even after an empty filtered page.',
  ],
  retrieveRequestLog: [
    'Usa il Request-Id restituito dal server. Se la voce manca, verifica la risorsa prima di ritentare.',
    'Use the Request-Id returned by the server. If no entry exists, check the resource before retrying.',
  ],
  retrieveWebhookNotification: [
    'Conserva la versione per la modifica. La conferma del servizio email non dimostra il recapito nella casella.',
    'Keep the version for edits. Email provider acceptance does not prove inbox delivery.',
  ],
  setWebhookNotification: [
    'Indica la versione appena letta. Anche in prova puoi ricevere avvisi via email per gli endpoint già disattivati.',
    'Use the version you just read. Even in test, existing automatic disables can result in real mail.',
  ],
  retrieveMe: [
    'Leggi le appartenenze prima di scegliere l’attività. Una sessione appena creata può avere un elenco vuoto.',
    'Read the memberships before choosing a company. A new session can have an empty list.',
  ],
  listApiKeys: [
    'Lo stato disabled indica che la chiave di gestione da cui deriva non è più attiva. Le chiavi dell’account si consultano con owner=account.',
    'A disabled child no longer has an active management key. Use owner=account for account-wide keys.',
  ],
  createApiKey: [
    'Salva secret subito. Con expires_at uguale a null la chiave non scade. Solo il titolare può creare chiavi di gestione.',
    'Save secret immediately. Set expires_at to null for no expiry. Only the company owner can create management keys.',
  ],
  retrieveApiKey: [
    'Confronta last4, last_used_at e version prima di sostituire una chiave. Non viene restituito il segreto.',
    'Check last4, last_used_at and version before replacing a key. This response never includes the secret.',
  ],
  rollApiKey: [
    'Per una rotazione pianificata scegli fino a 168 ore di sovrapposizione. Se sospetti un’esposizione, usa 0 o revoca la chiave.',
    'For planned rotation, choose up to 168 hours of overlap. If you suspect exposure, use zero or revoke the key.',
  ],
  revokeApiKey: [
    'La revoca vale subito anche per il segreto precedente. Prima di revocare una chiave di gestione controlla parent_key nelle integrazioni.',
    'Revocation also invalidates the previous secret immediately. Check integrations for parent_key before revoking a management key.',
  ],
  listAccessEvents: [
    'Consulta gli ultimi 30 giorni come amministratore. Anche una pagina vuota può avere un cursore per la pagina successiva.',
    'Review the last 30 days as an administrator. A filtered page can have a next cursor even when it contains no results.',
  ],
  listMembers: [
    'Confronta data con account_access. Un amministratore dell’account conserva i permessi su tutte le sue aziende.',
    'Compare data with account_access. Account admins retain access to every company in their account.',
  ],
  updateMember: [
    'Invia l’intero insieme di permessi e la versione tra virgolette in If-Match. Senza access_expires_at mantieni la scadenza. Con null la rimuovi. Dopo un 412 ricarica i membri.',
    'Send the whole grant and the quoted version in If-Match. Omitting access_expires_at retains the deadline. Null removes it. Refresh the member list on a 412.',
  ],
  removeMember: [
    'Controlla anche le chiavi usate dalla persona. Le credenziali dell’azienda restano attive.',
    'Also check which keys the person used. Company credentials remain active.',
  ],
  listInvitations: [
    'Controlla expires_at per l’invito e access_expires_at per la durata dell’incarico. Per cambiare permessi revoca l’invito e creane uno nuovo.',
    'Check expires_at for joining and access_expires_at for the length of the assignment. To change a grant, revoke the pending invitation and issue another.',
  ],
  inviteMember: [
    'Per ricevere anche l’email specifica send_email. Con delivery uguale a unavailable l’invito è già nell’app.',
    'Set send_email to request a notification. When delivery is unavailable the invitation is already in the app.',
  ],
  revokeInvitation: [
    'La revoca vale per gli inviti in sospeso. Se la persona ha già accettato, verifica il suo ruolo nel team.',
    'Revocation applies to pending invitations. If the person already joined, review their team role.',
  ],
  listMyInvitations: [
    'Anche il primo accesso può mostrare inviti. La verifica usa l’indirizzo dell’account connesso.',
    'Check the inbox even on first sign-in. It uses the verified address of the signed-in account.',
  ],
  acceptInvitation: [
    'Dopo la risposta 204 rileggi GET /v1/me e seleziona l’azienda indicata nell’invito.',
    'After the 204 response, refresh GET /v1/me and select the company named in the invitation.',
  ],
  declineInvitation: [
    'Non cambia gli altri ruoli della persona. Per ripensarci occorre un nuovo invito.',
    'Other memberships are unchanged. Joining later requires another invitation.',
  ],
  listRulePacks: [
    'Cerca il prefisso di rules_version tra gli id dei pacchetti e il suffisso tra le regole SdI. La data della fattura e quella di ricezione possono essere diverse.',
    'Match the prefix of rules_version to a pack ID and its suffix to an SdI rule set. Invoice and reception dates can differ.',
  ],
  retrieveSandbox: [
    'Usa sdi_error_codes per scegliere uno scarto e magic_values per controllare i campi e i tipi di cliente ammessi. Mantieni gli zeri iniziali.',
    'Use sdi_error_codes to pick a rejection and magic_values to check eligible fields and customer types. Preserve leading zeros.',
  ],
  retrieveCodeList: [
    'Usa il nome della tabella, per esempio natura. Il codice resta stabile quando cambi la lingua delle descrizioni.',
    'Use the list name, for example natura. Codes stay the same when you change the language of their labels.',
  ],
  createSession: [
    'Riservato al flusso di accesso del browser con PKCE. Richiede un codice appena emesso e il verificatore usato per avviare l’accesso.',
    'For the browser sign-in flow with PKCE. Supply a fresh authorization code and the verifier from the start of sign-in.',
  ],
  refreshSession: [
    'Coordina il rinnovo tra le schede del browser. Il server sostituisce il cookie della sessione e restituisce nuovi token.',
    'Coordinate renewal across browser tabs. The server rotates the session cookie and returns fresh tokens.',
  ],
  deleteSession: [
    'Al termine cancella anche i token in memoria e i dati in cache. Il successo ha corpo vuoto, anche se la sessione era già chiusa.',
    'Also clear in-memory tokens and cached data. Success has an empty body even if the session had already ended.',
  ],
  validateFatturapa: [
    'Per controllare un XML esistente. Leggi valid ed errors nella risposta. I controlli locali non verificano le anagrafi esterne.',
    'For checking existing XML. Inspect valid and errors in the response. Local checks cannot verify external registries.',
  ],
  renderFatturapa: [
    'Passa anche il profilo del cedente. Questo strumento genera un XML di prova senza salvare il documento né impegnare un numero.',
    'Provide the issuer profile too. This tool generates a test file without storing an invoice or allocating a number.',
  ],
  retrieveMyConsents: [
    'Se action_required è true, mostra alla persona le versioni correnti prima di procedere. Solo per sessioni utente.',
    'If action_required is true, show the person the current documents before proceeding. User sessions only.',
  ],
  recordMyConsents: [
    'Registra solo le scelte espresse dalla persona per le versioni lette. Mantieni separata l’approvazione delle clausole onerose.',
    'Record only choices the person made for the versions they read. Keep approval of onerous clauses separate.',
  ],
  createCompany: [
    'Conserva una Idempotency-Key per ogni richiesta logica. Per una prova senza profilo reale scegli sandbox_only e un preset.',
    'Keep one Idempotency-Key per logical request. For a test with no real profile choose sandbox_only and a preset.',
  ],
  listCompanies: [
    'L’elenco riguarda un account. Per tutti gli accessi della persona, incluse le singole attività condivise, usa GET /v1/me.',
    'This list belongs to one account. For all memberships of a person, including individually shared companies, use GET /v1/me.',
  ],
  retrieveCompany: [
    'Usa l’identificativo cmp_ ottenuto alla creazione. Verifica sandbox_only prima di selezionare la modalità.',
    'Use the cmp_ identifier returned at creation. Check sandbox_only before choosing the mode.',
  ],
  updateCompany: [
    'Modifica le impostazioni dell’attività. In modalità test puoi aggiornare qui solo una sandbox dedicata.',
    'Updates company settings. In test mode only a sandbox-only company can be changed here.',
  ],
  retrieveCurrentCompany: [
    'Verifica l’attività selezionata dalle intestazioni prima di caricare clienti o fatture.',
    'Verify the company selected by the headers before loading customers or invoices.',
  ],
  updateCurrentCompany: [
    'Usa le intestazioni dell’attività corrente. Per i dati fiscali e le opzioni di fatturazione usa invece il profilo.',
    'Uses the active company headers. Use the profile endpoint for fiscal details and invoicing choices.',
  ],
  retrieveFiscalProfile: [
    'Controlla livemode e salva ETag insieme al profilo. La copia di prova può differire dal profilo reale.',
    'Check livemode and keep the ETag with the profile. Test and live settings can differ.',
  ],
  updateFiscalProfile: [
    'Invia i soli campi cambiati e l’ETag in If-Match. Dopo un 412 rileggi il profilo e verifica le differenze.',
    'Send only changed fields and put the ETag in If-Match. After a 412 read the profile again and reconcile differences.',
  ],
  resetTestProfileFromLive: [
    'Sostituisce le impostazioni di prova con quelle reali. Richiede accesso live e non è disponibile nelle sandbox dedicate.',
    'Replaces test settings with live settings. Requires live credentials and is unavailable for sandbox-only companies.',
  ],
  getVatReview: [
    'Solo il titolare in una sessione live può leggere lo stato. Se enabled è falso, il caricamento è disattivato. Non inviare documenti per email.',
    'Only the owner in a live session can check status. When enabled is false uploads are off. Keep documents out of email.',
  ],
  prepareVatReviewUploads: [
    'Invia i metadati dei file scelti. Per ogni modulo usa un POST separato senza credenziali API, con il file come ultimo campo. Non registrare la risposta nei log.',
    'Send the selected file descriptors. POST each form separately with no API credentials and append the file last. Keep the entire response out of logs.',
  ],
  updateVatReview: [
    'Usa submit dopo il caricamento di tutti i file oppure withdraw per annullare. Se la connessione si interrompe, rileggi lo stato prima di riprovare.',
    'Use submit once every file has uploaded or withdraw to cancel. If the connection drops, check the current status before trying again.',
  ],
  createCustomer: [
    'Conserva l’ID cus_. Una partita IVA ripetuta può generare un avviso, mentre un client_reference_id duplicato blocca la creazione.',
    'Keep the cus_ ID. A repeated VAT number may produce a warning, while a duplicate client_reference_id prevents creation.',
  ],
  listCustomers: [
    'q cerca l’inizio del nome o cognome. Per recuperare una scheda dal tuo gestionale usa client_reference_id.',
    'q matches a name or surname prefix. Use client_reference_id to look up a customer from your own system.',
  ],
  retrieveCustomer: [
    'Leggi la scheda corrente prima di modificarla. Una fattura finalizzata conserva i dati usati alla finalizzazione.',
    'Read the current customer before editing. A finalized invoice keeps the snapshot used at finalization.',
  ],
  updateCustomer: [
    'Per rimuovere un campo facoltativo invia null. Se cambi tipo di cliente elimina i campi incompatibili nella stessa richiesta.',
    'Use null to clear an optional field. When changing customer type remove incompatible fields in the same request.',
  ],
  deleteCustomer: [
    'Libera il riferimento esterno. Le fatture mantengono i dati storici, ma le bozze che richiamano la scheda vanno ricontrollate.',
    'Releases the external reference. Invoices keep their snapshots, but review drafts that still point to the deleted record.',
  ],
  createProduct: [
    'Salva descrizione e prezzo come stringa decimale. Puoi omettere vat per lasciare il calcolo alla fattura.',
    'Save a description and a price as a decimal string. You can omit vat to leave tax calculation to the invoice.',
  ],
  listProducts: [
    'Le voci più vecchie vengono prima. Segui next_cursor per le altre pagine.',
    'The oldest entries appear first. Follow next_cursor for subsequent pages.',
  ],
  retrieveProduct: [
    'Copia name in description e unit_price nella riga. Il listino non modifica automaticamente le fatture.',
    'Copy name to description and unit_price to the line. The catalogue never reprices invoices automatically.',
  ],
  updateProduct: [
    'Per cambiare la tariffa invia soltanto unit_price. Le righe già inserite restano invariate.',
    'To change a rate send only unit_price. Lines already inserted stay unchanged.',
  ],
  deleteProduct: [
    'Rimuove la voce dal listino dell’attività e della modalità selezionate. Le fatture conservano le proprie righe.',
    'Removes the entry in the selected company and mode. Invoices keep their own lines.',
  ],
  lookupVatNumber: [
    'VIES può essere indisponibile. Consenti sempre la compilazione manuale. Nel pilot locale il servizio esterno è disattivato.',
    'VIES may be unavailable. Always allow manual input. The local pilot disables the external service.',
  ],
  listNumberingSeries: [
    'Indica year per leggere un esercizio. Controlla numbering_authority prima di usare il numero indicativo.',
    'Use year to inspect a calendar year. Check numbering_authority before using the suggested next number.',
  ],
  createNumberingSeries: [
    'Verifica il prossimo progressivo e la data di passaggio prima di aprire il sezionale. Mantieni gli zeri iniziali nel codice. Solo il titolare può riservare un sezionale di prova al gestionale.',
    'Reconcile the next sequence and handover date before opening a register. Keep leading zeros in the code. Only an owner can reserve a sandbox series for an ERP.',
  ],
  createCreditNote: [
    'Usa l’ID della fattura emessa e un riferimento nuovo. Per uno storno parziale indica righe di importo positivo.',
    'Use the issued invoice ID and a new external reference. For a partial refund provide positive replacement lines.',
  ],
  createDebitNote: [
    'Indica la maggiorazione con le sue righe. Verifica la nuova bozza prima di numerarla.',
    'Supply lines for the extra amount. Review the new draft before assigning its own number.',
  ],
  createInvoice: [
    'Salva una bozza senza numero. Assegna un client_reference_id stabile per ritrovarla se perdi la risposta.',
    'Saves an unnumbered draft. Assign a stable client_reference_id to find it again after a lost response.',
  ],
  listInvoices: [
    'Le righe sono escluse. Applica gli stessi filtri a ogni pagina e continua finché next_cursor diventa null.',
    'Line items are omitted. Keep filters unchanged across pages and continue until next_cursor is null.',
  ],
  retrieveInvoice: [
    'Leggi status e derivation_stale. Conserva ETag per la scrittura successiva. Dopo un invio controlla qui l’esito.',
    'Check status and derivation_stale. Keep the ETag for the next write. After sending, poll here for the outcome.',
  ],
  updateInvoice: [
    'Solo bozze. Invia l’intero array lines quando lo modifichi. Una risposta 412 richiede una nuova lettura.',
    'Drafts only. When editing lines send the entire array. A 412 response requires a fresh read.',
  ],
  deleteInvoice: [
    'Disponibile solo prima della numerazione. Una bozza riaperta con numero deve essere finalizzata di nuovo o annullata se possibile.',
    'Available only before numbering. A reopened draft holding a number must be finalized again or voided when eligible.',
  ],
  previewInvoice: [
    'Calcola senza salvare. Mostra al cliente dell’API gli avvisi e conserva totals.document_total per il controllo in finalizzazione.',
    'Computes without saving. Surface warnings and keep totals.document_total for the check at finalization.',
  ],
  validateInvoice: [
    'Controlla il documento e l’XML senza assegnare un numero. HTTP 200 può contenere valid uguale a false.',
    'Checks the document and XML without assigning a number. HTTP 200 can contain valid set to false.',
  ],
  finalizeInvoice: [
    'Usa If-Match, expected_review_hash ed expected_total per confermare versione, calcolo e importo. Il risultato ha un numero, senza avviare un invio.',
    'Use If-Match, expected_review_hash and expected_total to confirm the version, calculation and total. This allocates a number without starting a transmission.',
  ],
  sendInvoice: [
    'L’invio è asincrono. Una risposta submitting richiede una lettura successiva. La modalità test usa il simulatore. Per un invio live servono azienda verificata e canale SdICoop attivo.',
    'Sending is asynchronous. Follow a submitting response with a later read. Test mode simulates delivery. A live send requires a verified company and an active SdICoop connection.',
  ],
  listInvoiceTransmissions: [
    'Leggi ogni tentativo con i suoi orari e le impronte in evidence. Un orario assente resta sconosciuto. La coppia di file riguarda solo quel tentativo.',
    'Check each attempt’s times and digests in evidence. A missing time is unknown. The archive pair belongs to that attempt only.',
  ],
  listReceivedInvoices: [
    'Solo in modalità live con received_invoices:read. Ogni file può contenere più corpi fattura. Scorri tutte le pagine mantenendo la stessa azienda.',
    'Use live mode with received_invoices:read. Each file may contain several invoice bodies. Keep the company fixed while following cursors.',
  ],
  downloadReceivedInvoice: [
    'Usa l’ID rin_ restituito dall’elenco. Scarica il file entro cinque minuti senza inoltrare le credenziali API e confronta il digest SHA-256.',
    'Use the rin_ ID from the list. Download within five minutes without forwarding API credentials and compare the SHA-256 digest.',
  ],
  downloadTransmissionFile: [
    'Dopo la riconciliazione usa il numero del tentativo con invoice per il file inviato o receipt per la ricevuta firmata. Verifica artifact e sha256.',
    'After reconciliation use the attempt number with invoice for the submitted file or receipt for the signed outcome. Check artifact and sha256.',
  ],
  fireSdiNotification: [
    'Solo per tentativi di prova in stato submitted e ancora privi di esito. Dopo il 202 rileggi la fattura.',
    'Only for submitted test attempts still awaiting an outcome. Read the invoice again after the 202 response.',
  ],
  reopenInvoice: [
    'Riporta in bozza conservando il numero. Dopo uno scarto correggi questa stessa fattura e finalizzala di nuovo.',
    'Returns the invoice to draft and keeps its number. After rejection correct this same invoice and finalize again.',
  ],
  voidInvoice: [
    'Libera solo l’ultimo numero della serie per l’anno, senza invii precedenti né esportazione live. Il documento annullato resta consultabile.',
    'Releases only the highest number in the series for the year, with no prior transmission or live export. The voided document remains readable.',
  ],
  retrieveInvoicePdf: [
    'Scarica la copia di cortesia di un documento numerato. Controlla lo stato SdI sulla copia. Il download lascia invariati l’invio e le regole per lo scaricamento dell’XML.',
    'Download a numbered document as a courtesy copy with its current SdI status. Downloading leaves transmission and XML export unchanged.',
  ],
  retrieveInvoiceProforma: [
    'Salva la bozza prima di richiedere la pro forma senza numero. Se i dati della bozza sono cambiati, ricontrolla importi e destinatario e salva di nuovo.',
    'Save the draft before requesting the unnumbered pro forma. Review amounts and the recipient before saving a stale draft again.',
  ],
  retrieveInvoiceXml: [
    'Con redirect=false leggi il Content-Type. In locale puoi ricevere direttamente XML, sul servizio ospitato un URL temporaneo in JSON.',
    'With redirect=false check Content-Type. Locally you may receive XML directly. Hosted storage returns a temporary URL in JSON.',
  ],
  summarizeInvoices: [
    'Verifica complete. Il totale dei documenti numerati include scarti ed errori di invio, non misura gli incassi.',
    'Check complete. The numbered total includes rejections and transmission failures. It does not measure payments received.',
  ],
};

export function tip(id: string, locale: Locale): string {
  const pair = notes[id];
  if (!pair) throw new Error('Missing API guide for ' + id);
  return pair[locale === 'it' ? 0 : 1];
}
