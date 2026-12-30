/** Documentation for integrators. Runtime authorization and tenant isolation are enforced by the routes.
 * An explicit entry per operation keeps additions from inheriting a misleading "safe in test" default.
 * A mode-scoped write may also produce webhooks. See the global caveat on the testing page. */
export type Testing = {
  partition: 'shared' | 'per_mode' | 'conditional' | 'test_only' | 'live_only';
  test_effect: 'read' | 'compute' | 'isolated' | 'shared' | 'external' | 'simulated' | 'unavailable';
  exercise: { en: string; it: string };
};

const groups: (Testing & { ids: string[] })[] = [
  {
    ids: ['listRulePacks', 'retrieveSandbox', 'retrieveCodeList'], partition: 'shared', test_effect: 'read',
    exercise: {
      en: 'Public catalogue. Cache the rule version used by each fixture.',
      it: 'Catalogo pubblico. Conserva la versione delle regole usata per la prova.',
    },
  },
  {
    ids: ['retrieveMe'], partition: 'shared', test_effect: 'read',
    exercise: {
      en: 'Real credential and memberships. Confirm the selected company and key before any write.',
      it: 'Credenziale e appartenenze effettive. Verifica attività e chiave prima di scrivere.',
    },
  },
  {
    ids: ['createSession', 'refreshSession', 'deleteSession'], partition: 'shared', test_effect: 'shared',
    exercise: {
      en: 'Creates, refreshes or ends a real browser session. Use the local identity mock in automated tests.',
      it: 'Apre, rinnova o chiude una sessione reale. Per i test automatici usa il servizio di identità simulato in locale.',
    },
  },
  {
    ids: ['validateFatturapa'], partition: 'shared', test_effect: 'compute',
    exercise: {
      en: 'Use synthetic XML. Inspect valid and every check even on HTTP 200. No submission.',
      it: 'Usa un XML fittizio. Controlla valid e ogni verifica anche con HTTP 200. Nessun invio.',
    },
  },
  {
    ids: ['renderFatturapa'], partition: 'shared', test_effect: 'compute',
    exercise: {
      en: 'Always renders a test file, even with live credentials. No number or submission.',
      it: 'Genera sempre un file di prova anche con credenziali di produzione. Nessuna numerazione o invio.',
    },
  },
  {
    ids: ['lookupVatNumber'], partition: 'shared', test_effect: 'external',
    exercise: {
      en: 'A lookup can contact VIES even with a test credential. Stub the service locally.',
      it: 'La ricerca può contattare VIES anche con una chiave di test. Simula il servizio in locale.',
    },
  },
  {
    ids: ['retrieveMyConsents', 'listAccessEvents', 'listMembers', 'listInvitations', 'listMyInvitations'], partition: 'shared', test_effect: 'read',
    exercise: {
      en: 'Reads actual access or consent records. Use dedicated accounts and check the company.',
      it: 'Legge dati effettivi di accesso o consenso. Usa account dedicati e verifica l’attività.',
    },
  },
  {
    ids: ['recordMyConsents'], partition: 'shared', test_effect: 'shared',
    exercise: {
      en: 'Records an actual decision for the signed-in person. Use a disposable local identity.',
      it: 'Registra una decisione effettiva per la persona collegata. Usa un’identità locale temporanea.',
    },
  },
  {
    ids: ['updateMember', 'removeMember', 'inviteMember', 'revokeInvitation', 'acceptInvitation', 'declineInvitation'], partition: 'shared', test_effect: 'shared',
    exercise: {
      en: 'Membership and invitations affect real access. Use only a disposable team you control.',
      it: 'Ruoli e inviti modificano gli accessi effettivi. Usa solo un gruppo temporaneo sotto il tuo controllo.',
    },
  },
  {
    ids: ['getVatReview', 'updateVatReview', 'prepareVatReviewUploads'], partition: 'live_only', test_effect: 'unavailable',
    exercise: {
      en: 'Live personal RF19 owner session. Exercise private upload and review with synthetic local storage and identity fixtures.',
      it: 'Sessione del titolare RF19 in produzione. Prova caricamento e verifica in locale con identità e archivio simulati.',
    },
  },
  {
    ids: ['listOpenItems', 'retrieveOpenItem', 'listInvoicePayments', 'listPurchasePayments'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Check receivables or payables with the matching source permission and a partial payment.',
      it: 'Controlla crediti o debiti con il permesso per la fonte corrispondente e un pagamento parziale.',
    },
  },
  {
    ids: ['createCollectionHold', 'createInvoicePayment', 'createPurchasePayment'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Record a partial amount, a hold or a reversal in the selected ledger. No money moves.',
      it: 'Registra importo parziale, sospensione o storno nel registro scelto. Nessun trasferimento di denaro.',
    },
  },
  {
    ids: ['createAppInstallation', 'revokeAppInstallation'], partition: 'per_mode', test_effect: 'shared',
    exercise: {
      en: 'Real grant in the selected mode. Revocation affects its credentials and callbacks. Test with your own app.',
      it: 'Delega effettiva nella modalità scelta. La revoca riguarda anche chiavi e notifiche dell’app. Prova con la tua app.',
    },
  },
  {
    ids: ['listAppInstallations', 'retrieveAppInstallation'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Check owner and expiry on a dedicated test installation.',
      it: 'Controlla titolare e scadenza su un’installazione dedicata ai test.',
    },
  },
  {
    ids: ['listUsage'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Check the Rome month and installation filter. Test records contribute zero units. No charge.',
      it: 'Controlla mese di Roma e filtro per installazione. Le prove contano zero unità. Nessun addebito.',
    },
  },
  {
    ids: ['listApiKeys', 'retrieveApiKey'], partition: 'shared', test_effect: 'read',
    exercise: {
      en: 'Actual credential metadata. Check owner, key kind, mode and expiry independently.',
      it: 'Metadati delle credenziali effettive. Verifica separatamente titolare, tipo, modalità e scadenza.',
    },
  },
  {
    ids: ['createApiKey', 'revokeApiKey', 'rollApiKey'], partition: 'shared', test_effect: 'shared',
    exercise: {
      en: 'Changes real access. Explicitly target a short-lived operational test credential. Management keys can affect other modes.',
      it: 'Modifica gli accessi effettivi. Scegli una chiave operativa di test breve. Le chiavi di gestione possono influire su altre modalità.',
    },
  },
  {
    ids: ['createCompany'], partition: 'conditional', test_effect: 'shared',
    exercise: {
      en: 'Use sandbox_only with a preset. This creates a persistent workspace and membership. Ordinary companies require session or live account credentials.',
      it: 'Usa sandbox_only con un modello. Crea uno spazio persistente e un’appartenenza. Per le attività ordinarie serve una sessione o una chiave di account di produzione.',
    },
  },
  {
    ids: ['listCompanies', 'retrieveCompany', 'retrieveCurrentCompany'], partition: 'shared', test_effect: 'read',
    exercise: {
      en: 'Company metadata is shared. Check the selected ID, account and sandbox_only flag.',
      it: 'I metadati dell’attività sono condivisi. Verifica ID selezionato, account e indicatore sandbox_only.',
    },
  },
  {
    ids: ['updateCompany', 'updateCurrentCompany'], partition: 'conditional', test_effect: 'shared',
    exercise: {
      en: 'Settings persist. A test credential may change only a sandbox-only company. A live credential cannot change a sandbox.',
      it: 'Le impostazioni restano salvate. Una chiave di test modifica soltanto una sandbox. Una chiave di produzione non può modificarla.',
    },
  },
  {
    ids: ['retrieveFiscalProfile'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Request the test copy explicitly. An ordinary company’s copy can contain real details.',
      it: 'Chiedi esplicitamente la copia di test. Per un’attività ordinaria può contenere dati reali.',
    },
  },
  {
    ids: ['updateFiscalProfile'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Edit only the test copy with its current ETag. Check a stale change returns 412.',
      it: 'Modifica solo la copia di test con il suo ETag aggiornato. Controlla che un dato superato dia 412.',
    },
  },
  {
    ids: ['resetTestProfileFromLive'], partition: 'live_only', test_effect: 'unavailable',
    exercise: {
      en: 'Requires live access and overwrites the test profile with real data. No live source exists in a developer sandbox.',
      it: 'Richiede accesso alla produzione e sovrascrive il profilo di test con dati reali. La sandbox sviluppatori non ha un profilo di produzione.',
    },
  },
  {
    ids: ['listCustomers', 'retrieveCustomer', 'listProducts', 'retrieveProduct'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Look up a synthetic record in the selected company and mode.',
      it: 'Cerca un dato fittizio nell’attività e nella modalità selezionate.',
    },
  },
  {
    ids: ['createCustomer', 'updateCustomer', 'deleteCustomer', 'createProduct', 'updateProduct', 'deleteProduct'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Create, change or remove a fictional record. Check the invoice keeps its snapshot.',
      it: 'Crea, modifica o elimina un dato fittizio. Verifica che la fattura mantenga i dati originali.',
    },
  },
  {
    ids: ['previewInvoiceSubmission'], partition: 'per_mode', test_effect: 'compute',
    exercise: {
      en: 'Use marked test XML. Check the supplier, history, numbering and hashes. Preview cannot release an external document.',
      it: 'Usa XML con indicatore di test. Controlla fornitore, storico, numerazione e hash. L’anteprima non invia il documento esterno.',
    },
  },
  {
    ids: ['listTransmissionExceptions', 'retrieveTransmissionException'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Inspect a rejected, undelivered or delayed attempt with the original ID.',
      it: 'Esamina un tentativo scartato, non consegnato o in ritardo con l’ID originale.',
    },
  },
  {
    ids: ['acknowledgeTransmissionException'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Claim the exact invoice and attempt versions. Check a stale claim. This never resends.',
      it: 'Prendi in carico le versioni esatte di fattura e tentativo. Prova con una versione superata. Nessun nuovo invio.',
    },
  },
  {
    ids: ['listEvents', 'retrieveEvent'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Read changes with the corresponding resource permissions. Resume using a cursor and deduplicate by event ID.',
      it: 'Leggi le modifiche con i permessi della risorsa. Riprendi dal cursore ed elimina i duplicati per ID evento.',
    },
  },
  {
    ids: ['listWebhookEndpoints', 'retrieveWebhookEndpoint', 'listWebhookDeliveries', 'retrieveWebhookDelivery'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Inspect your endpoint, attempts and next retry in this mode. Signing secrets are omitted.',
      it: 'Controlla destinazione, tentativi e prossimo invio nella modalità scelta. I segreti di firma sono omessi.',
    },
  },
  {
    ids: ['createWebhookEndpoint', 'updateWebhookEndpoint'], partition: 'per_mode', test_effect: 'external',
    exercise: {
      en: 'Destination checks and later notifications may use real networks. Use a receiver you control and fictional payloads.',
      it: 'Verifiche sulla destinazione e notifiche successive possono usare la rete reale. Usa un ricevitore sotto il tuo controllo e dati fittizi.',
    },
  },
  {
    ids: ['deleteWebhookEndpoint', 'rollWebhookSecret'], partition: 'per_mode', test_effect: 'shared',
    exercise: {
      en: 'Changes real notification delivery or verification for this endpoint. Exercise on a dedicated test receiver.',
      it: 'Cambia la consegna o la verifica effettiva delle notifiche per la destinazione. Usa un ricevitore dedicato alle prove.',
    },
  },
  {
    ids: ['testWebhookEndpoint', 'replayWebhookDelivery', 'redeliverEvent'], partition: 'per_mode', test_effect: 'external',
    exercise: {
      en: 'A signed HTTP request can reach the registered URL in either mode. A replay can repeat downstream actions.',
      it: 'Una richiesta HTTP firmata può raggiungere l’URL registrato in entrambe le modalità. La ripetizione può riattivare azioni esterne.',
    },
  },
  {
    ids: ['listNumberingSeries'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Inspect one year and book. A read reserves no number.',
      it: 'Controlla un anno e un sezionale. La lettura non prenota numeri.',
    },
  },
  {
    ids: ['createNumberingSeries'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Open a unique test register with a known next number. Repeating the code cannot reset it.',
      it: 'Apri un sezionale di test univoco con il prossimo numero noto. Ripetere il codice non lo azzera.',
    },
  },
  {
    ids: ['listReceivedInvoices', 'downloadReceivedInvoice'], partition: 'live_only', test_effect: 'unavailable',
    exercise: {
      en: 'Live routed files only. In test use the received invoice helpers and the detail file route.',
      it: 'Solo file instradati in produzione. In test usa gli strumenti per le fatture ricevute e i file del dettaglio.',
    },
  },
  {
    ids: ['downloadTransmissionFile'], partition: 'live_only', test_effect: 'unavailable',
    exercise: {
      en: 'Requires a direct attempt reconciled with an actual receipt. Use local signed fixtures for the archive.',
      it: 'Serve un tentativo diretto riconciliato con una ricevuta effettiva. Per l’archivio usa esempi firmati in locale.',
    },
  },
  {
    ids: ['simulateReceivedInvoice', 'listSimulatedReceivedInvoices'], partition: 'test_only', test_effect: 'simulated',
    exercise: {
      en: 'Use the domestic sample or synthetic files. Try missing or mismatched metadata. No incoming SdI traffic.',
      it: 'Usa l’esempio nazionale o file fittizi. Prova metadati mancanti o discordanti. Nessun traffico SdI in entrata.',
    },
  },
  {
    ids: ['retrieveReceivedInvoice', 'retrieveReceivedFile', 'listPurchaseReviews', 'listPurchases', 'retrievePurchase'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Inspect a simulated incoming file, its metadata and each body. A purchase requires an approval.',
      it: 'Esamina una ricezione simulata, i metadati e ciascun corpo. L’acquisto richiede l’approvazione.',
    },
  },
  {
    ids: ['reviewReceivedInvoice'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Hold, reopen and approve a synthetic body once. No reply is sent to SdI.',
      it: 'Sospendi, riapri e approva una sola volta un corpo fittizio. Nessuna risposta allo SdI.',
    },
  },
  {
    ids: ['createInvoiceImport'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Import the same synthetic evidence twice. Check for one historical revision and no new issue, number or transmission.',
      it: 'Importa due volte le stesse prove fittizie. Verifica una sola revisione storica senza emissioni, numeri o invii.',
    },
  },
  {
    ids: ['listInvoiceImports', 'retrieveInvoiceImport', 'retrieveInvoiceImportFile', 'retrieveHistoryExport'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Check the history manifest, evidence hashes and missing files separately from issued documents.',
      it: 'Controlla indice dello storico, hash e file mancanti separatamente dai documenti emessi.',
    },
  },
  {
    ids: ['createHistoryExport'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Capture a history snapshot. Modify the journal and verify the old manifest stays unchanged.',
      it: 'Salva una versione dello storico. Aggiorna il registro e verifica che il vecchio indice resti invariato.',
    },
  },
  {
    ids: ['createPeriodExport'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Prepare a synthetic month. Verify totals independently and keep the digest outside the download.',
      it: 'Prepara un mese fittizio. Verifica i totali in autonomia e conserva l’impronta separatamente dal file.',
    },
  },
  {
    ids: ['listPeriodExports', 'retrievePeriodExport'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Compare successive reports after a reversal. Review the evidence known at each export.',
      it: 'Confronta due rendiconti dopo uno storno. Verifica le prove disponibili a ogni esportazione.',
    },
  },
  {
    ids: ['createCreditNote', 'createDebitNote'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Create an adjustment draft against a confirmed RC or MC. Finalization and sending are separate.',
      it: 'Crea una bozza di variazione su una fattura con RC o MC confermata. Finalizzazione e invio sono separati.',
    },
  },
  {
    ids: ['createInvoice', 'updateInvoice', 'deleteInvoice'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Work with a synthetic draft. Creation alone does not number or send it.',
      it: 'Usa una bozza fittizia. La sola creazione non assegna il numero e non invia.',
    },
  },
  {
    ids: ['listInvoices', 'retrieveInvoice', 'summarizeInvoices', 'listInvoiceTransmissions'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Look up a test reference and follow its status and attempts, including late receipts.',
      it: 'Cerca un riferimento di prova e controlla stato e tentativi anche dopo ricevute tardive.',
    },
  },
  {
    ids: ['previewInvoice', 'validateInvoice'], partition: 'per_mode', test_effect: 'compute',
    exercise: {
      en: 'Check totals, validation and review data with synthetic inputs. No number is reserved.',
      it: 'Verifica totali, controlli e dati di revisione con valori fittizi. Nessun numero prenotato.',
    },
  },
  {
    ids: ['finalizeInvoice'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Assign a test number. Live finalization affects the real register and requires activation.',
      it: 'Assegna un numero di prova. In produzione la finalizzazione modifica il registro effettivo e richiede l’attivazione.',
    },
  },
  {
    ids: ['sendInvoice'], partition: 'per_mode', test_effect: 'simulated',
    exercise: {
      en: 'Simulate RC, MC or NS. Live release can transmit to SdI and requires activation. Check the final outcome separately.',
      it: 'Simula RC, MC o NS. In produzione l’invio può raggiungere lo SdI e richiede l’attivazione. Controlla l’esito separatamente.',
    },
  },
  {
    ids: ['fireSdiNotification'], partition: 'test_only', test_effect: 'simulated',
    exercise: {
      en: 'Inject a result for an open simulated transmission. A closed attempt cannot be notified again with this helper.',
      it: 'Simula un esito su un tentativo aperto. Questo strumento non può notificare di nuovo un tentativo chiuso.',
    },
  },
  {
    ids: ['reopenInvoice', 'voidInvoice'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Try an unsent test document. Reopening retains its number. Voiding can release only the eligible highest number.',
      it: 'Prova un documento di test non inviato. La riapertura mantiene il numero. Si può liberare solo l’ultimo numero ammesso.',
    },
  },
  {
    ids: ['retrieveInvoiceXml'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Read a marked test XML. The first live XML download can fix the number and date as issued.',
      it: 'Leggi un XML con indicatore di test. Il primo scaricamento dell’XML in produzione può fissare numero e data di emissione.',
    },
  },
  {
    ids: ['retrieveInvoicePdf', 'retrieveInvoiceProforma'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Inspect a courtesy PDF or a draft pro forma. Test files have no fiscal value.',
      it: 'Controlla la copia di cortesia o la pro forma di una bozza. I file di test non hanno valore fiscale.',
    },
  },
  {
    ids: ['listNumberingOpenings', 'retrieveNumberingOpening'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Check the review hash, status and evidence digests on the test proposal.',
      it: 'Verifica hash di revisione, stato e impronte delle prove sulla proposta di test.',
    },
  },
  {
    ids: ['proposeNumberingOpening', 'approveNumberingOpening'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Use a fictional annual register. The counter is held until owner approval. Approval permanently sets the opening for that year.',
      it: 'Usa un sezionale annuale fittizio. Il progressivo resta sospeso fino all’approvazione del titolare. L’apertura approvata è definitiva per l’anno.',
    },
  },
  {
    ids: ['retrieveReceivingRoute'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Check the simulated buyer. The channel code and live observations remain hidden.',
      it: 'Verifica l’acquirente di prova. Codice e verifiche in produzione restano nascosti.',
    },
  },
  {
    ids: ['listReceivingRegistrations', 'recordReceivingRegistration'], partition: 'live_only', test_effect: 'unavailable',
    exercise: {
      en: 'Use an authorized live session after an independent portal check. Test mode cannot access portal evidence.',
      it: 'Usa una sessione autorizzata in produzione dopo aver controllato il portale. Le prove sono inaccessibili in modalità test.',
    },
  },
  {
    ids: ['retrievePreservation', 'retrievePreservationItem', 'listPreservationRecords'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Inspect the isolated coverage and digest chain of a simulated supplier file or issued sale.',
      it: 'Controlla la copertura e la catena delle impronte per una fattura simulata ricevuta o emessa.',
    },
  },
  {
    ids: ['retrievePreservationHandoff'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Read a simulated incoming XML file before and after the owner records a synthetic external agreement. Neither mode contacts a provider.',
      it: 'Controlla un XML ricevuto in prova prima e dopo la registrazione di un accordo esterno fittizio da parte del titolare. Nessuna modalità contatta il conservatore.',
    },
  },
  {
    ids: ['recordPreservationPolicy', 'recordPreservationObservation'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Use synthetic agreement, report and package digests. No provider is contacted in either mode.',
      it: 'Usa impronte fittizie di accordo, rapporto e pacchetto. Nessuna modalità contatta il conservatore.',
    },
  },
  {
    ids: ['previewCommunication'], partition: 'per_mode', test_effect: 'compute',
    exercise: {
      en: 'Preview a confirmed test invoice with an email and courtesy_copy enabled. Inspect blocked before preparing.',
      it: 'Verifica una fattura di prova con esito, email e courtesy_copy attivo. Controlla blocked prima di preparare.',
    },
  },
  {
    ids: ['prepareCommunication', 'observeCommunication'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Capture one message. Simulate an observation with a synthetic digest and retry the same version. No email leaves the test inbox.',
      it: 'Salva un messaggio e simula un esito con una prova sintetica. Ripeti la stessa versione. Nessuna email esce dalla posta di test.',
    },
  },
  {
    ids: ['listCommunications'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Read the history by message kind. A reminder needs separate access to the balance.',
      it: 'Leggi la cronologia per tipo di messaggio. Per i promemoria serve anche l’accesso al saldo.',
    },
  },
  {
    ids: ['listTestMail'], partition: 'test_only', test_effect: 'read',
    exercise: {
      en: 'Read test messages for this company with synthetic recipients. No dispatch.',
      it: 'Consulta i messaggi di prova per questa attività con destinatari sintetici. Nessun invio.',
    },
  },
  {
    ids: ['retrieveCommunicationDraft'], partition: 'live_only', test_effect: 'unavailable',
    exercise: {
      en: 'Test mode provides an in-app mailbox. Unsent email files are available only in the live workspace.',
      it: 'In prova usa la posta interna. Le bozze email da scaricare sono disponibili solo in produzione.',
    },
  },
  {
    ids: ['retrieveHistoricalCreditBasis', 'listHistoricalCreditReviews'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Inspect a synthetic TD01 and its earlier credits with separate RC or MC XML for each file.',
      it: 'Controlla un TD01 simulato e gli storni precedenti con un file XML RC o MC per ogni originale.',
    },
  },
  {
    ids: ['recordHistoricalCreditReview'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'As the owner, reconcile a complete simulated ledger. Withdraw the decision using its digest.',
      it: 'Come titolare, riconcilia un registro simulato completo. Ritira la verifica con la sua impronta.',
    },
  },
  {
    ids: ['createHistoricalCreditNote'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Use a reconciled test sale, a checked buyer and positive lines with the original VAT. Inspect the remaining balance before and after numbering.',
      it: 'Usa una vendita di prova riconciliata, cliente verificato e righe positive con la stessa IVA. Controlla il residuo prima e dopo la numerazione.',
    },
  },
  {
    ids: ['retrieveAccessReport'], partition: 'conditional', test_effect: 'read',
    exercise: {
      en: 'Use an administrator session to compare company and inherited access. Test mode includes shared team and management grants. It excludes live keys, apps and webhooks.',
      it: 'Con una sessione amministrativa confronta gli accessi diretti e quelli ereditati. In prova trovi anche il team e le deleghe di gestione condivise. Restano esclusi chiavi operative, app e webhook di produzione.',
    },
  },
  {
    ids: ['retrieveLiveWorkspace'], partition: 'live_only', test_effect: 'unavailable',
    exercise: {
      en: 'A test selection or sandbox cannot open production. Use a synthetic active direct binding only in isolated tests.',
      it: 'La modalità di prova e le sandbox non consentono l’accesso alla produzione. Nei test isolati usa un collegamento diretto attivo simulato.',
    },
  },
  {
    ids: ['listPurchaseClassifications'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Follow a purchase from the latest cost allocation back to its first classification.',
      it: 'Verifica la categoria di un acquisto fino alla prima assegnazione.',
    },
  },
  {
    ids: ['classifyPurchase'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Reopen a sample category after export and check the new version without changing the payable.',
      it: 'Riapri una categoria dopo l’esportazione e verifica che il debito resti invariato.',
    },
  },
  {
    ids: ['searchPurchaseInbox'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Find a synthetic body by supplier, date and source. Follow the cursor even after an empty filtered page.',
      it: 'Cerca un corpo di prova per fornitore, data e origine. Segui il cursore anche dopo una pagina senza risultati.',
    },
  },
  {
    ids: ['getPurchaseInboxSummary'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Simulate two supplier files, hold one and follow both pages at limit 1. Compare counts with inbox search.',
      it: 'Simula due file ricevuti, sospendi il controllo di uno e percorri le pagine con limite 1. Confronta i conteggi con la ricerca.',
    },
  },
  {
    ids: ['getTransmissionExceptionSummary'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Simulate a rejection. Check the open count, acknowledge the attempt and compare the reason and owner counts.',
      it: 'Simula uno scarto. Verifica il conteggio, prendi in carico il caso e confronta i conteggi per motivo e assegnazione.',
    },
  },
  {
    ids: ['listCustomerNotices'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Simulate MC, follow the exact attempt and compare the latest journal version before recording a contact.',
      it: 'Simula una mancata consegna, apri il tentativo corretto e confronta l’ultima versione prima di registrare un avviso.',
    },
  },
  {
    ids: ['recordCustomerNotice'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Use the digest of synthetic evidence. Record, retry and withdraw an MC contact report. The issued invoice stays unchanged.',
      it: 'Usa l’impronta di una prova fittizia. Registra, ripeti e ritira la dichiarazione dopo una mancata consegna. La fattura emessa resta invariata.',
    },
  },
  {
    ids: ['listStatementMovements', 'retrieveStatementMovement'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'List synthetic entries by account and month. Follow a cursor even after an empty filtered page.',
      it: 'Elenca i movimenti fittizi per conto e mese. Segui il cursore anche dopo una pagina filtrata vuota.',
    },
  },
  {
    ids: ['importStatementMovement'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Use a fictional entry ID. Repeat the booking, then change only the amount to check the conflict.',
      it: 'Usa un identificativo fittizio. Ripeti il movimento, poi cambia solo l’importo per verificare il conflitto.',
    },
  },
  {
    ids: ['listStatementAdjustments', 'retrievePaymentReconciliation'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Inspect the matching history on both the payment and the statement. Check the reverse order of each journal.',
      it: 'Controlla lo storico sia sul pagamento sia sul movimento. Verifica l’ordine decrescente di entrambe le versioni.',
    },
  },
  {
    ids: ['adjustStatementMovement'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Allocate part of a fictional transfer, release it and verify that the original payment remains unchanged.',
      it: 'Abbina una parte di un bonifico fittizio, annulla l’abbinamento e controlla che il pagamento resti invariato.',
    },
  },
  {
    ids: ['listPaymentReconciliations'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'List unallocated cash, make a partial synthetic match and check the remaining amount.',
      it: 'Cerca gli incassi da abbinare, simula un abbinamento parziale e rileggi il residuo.',
    },
  },
  {
    ids: ['createStatementExport'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Use a test monthly report and its digest. Repeat the request before and after releasing a test match.',
      it: 'Usa un prospetto mensile di prova e la sua impronta. Ripeti la richiesta prima e dopo aver annullato un abbinamento.',
    },
  },
  {
    ids: ['listStatementExports', 'retrieveStatementExport'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Compare two saved test histories for the same close and verify the source digest.',
      it: 'Confronta due riconciliazioni di prova dello stesso prospetto e verifica l’impronta della fonte.',
    },
  },
  {
    ids: ['retrieveUsageSummary'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Check daily activity against all usage pages. Test units and charges stay at zero.',
      it: 'Confronta i totali giornalieri con tutte le pagine dei consumi. Le unità di test e gli addebiti restano a zero.',
    },
  },
  {
    ids: ['listQuotes', 'retrieveQuote'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Read a synthetic offer before and after acceptance. Follow filtered pages through the final cursor.',
      it: 'Apri un preventivo di prova prima e dopo l’accettazione. Scorri le pagine filtrate fino all’ultimo cursore.',
    },
  },
  {
    ids: ['createQuote'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Preview a test sale for today and save its review hash with a unique reference. Retry without changing the offer.',
      it: 'Prepara una vendita di prova per oggi e salva il suo hash con un riferimento univoco. Riprova senza modificare l’offerta.',
    },
  },
  {
    ids: ['recordQuoteDecision', 'convertQuote'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Record synthetic acceptance evidence. Convert the accepted total twice and check that both responses link to one unnumbered draft.',
      it: 'Registra una prova fittizia di accettazione. Converti due volte lo stesso importo e verifica che le risposte rimandino a un’unica bozza senza numero.',
    },
  },
  {
    ids: ['retrieveQuotePdf'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Save a synthetic offer, download its test PDF and compare the printed reference and digest with the original terms.',
      it: 'Scarica il PDF di un preventivo di prova e confronta riferimento e impronta con le condizioni originali.',
    },
  },
  {
    ids: ['listDeliveryNotes', 'retrieveDeliveryNote'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Review the draft and issued note in the same test company. Compare its order reference and remaining units.',
      it: 'Controlla la bozza e il DDT emesso nella stessa azienda di prova. Confronta il riferimento e le quantità residue.',
    },
  },
  {
    ids: ['registerDeliveryNote', 'reviseDeliveryNote', 'cancelDeliveryDraft'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Prepare and revise an RF01 delivery with a synthetic business customer. Cancel a second draft.',
      it: 'Prepara e modifica un DDT RF01 con un cliente aziendale fittizio. Annulla una seconda bozza.',
    },
  },
  {
    ids: ['issueDeliveryNote', 'recordDeliveryDispatch'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Confirm the test DDT number, then report a synthetic departure. Keep one issued note unused and cancel it.',
      it: 'Conferma il numero DDT di prova e registra una partenza simulata. Annulla un DDT emesso e mai usato.',
    },
  },
  {
    ids: ['previewDeliveryBilling', 'retrieveDeliveryBilling', 'listDeliveryBillings'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Inspect each allocation and compare remaining quantities with the two simulated notes.',
      it: 'Controlla gli utilizzi e confronta le quantità residue sui due DDT di prova.',
    },
  },
  {
    ids: ['createDeliveryBilling'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Combine two test deliveries. Retry, inspect one draft, then delete it and verify restored balances.',
      it: 'Riunisci due DDT di prova. Riprova, verifica che esista una sola bozza, eliminala e controlla i residui.',
    },
  },
  {
    ids: ['retrieveDeliveryNotePdf'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Download an issued test DDT in both languages and verify the revision, goods and test marks. A stale version must fail with 412.',
      it: 'Scarica un DDT di prova emesso in entrambe le lingue. Verifica revisione, merce e filigrana di test. Una versione superata restituisce 412.',
    },
  },
  {
    ids: ['previewRecurringInvoice', 'listRecurringInvoices', 'retrieveRecurringInvoice'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Simulate delivery to a saved customer, inspect the calendar and compare short month and weekend policies.',
      it: 'Simula la consegna a un cliente salvato, controlla il calendario e confronta le regole per mesi brevi e fine settimana.',
    },
  },
  {
    ids: ['createRecurringInvoice', 'changeRecurringInvoice', 'draftRecurringInvoice'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Confirm a test schedule. Pause and resume, skip a cycle and repeat an eligible draft request to recover the same occurrence.',
      it: 'Conferma un piano di prova. Sospendi e riprendi, salta un ciclo e ripeti una richiesta valida per recuperare la stessa bozza.',
    },
  },
  {
    ids: ['retrieveRecurringInvoiceAutomation'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'As the company owner check availability in the chosen mode. Without a configured worker the plan stays manual.',
      it: 'Come titolare verifica la disponibilità nella modalità scelta. In assenza del servizio il piano resta manuale.',
    },
  },
  {
    ids: ['setRecurringInvoiceAutomation'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Authorize drafts on a test schedule then turn them off. Confirm no invoice is numbered or sent.',
      it: 'Autorizza le bozze su un piano di prova e poi disattivale. Verifica che nessuna fattura sia numerata o inviata.',
    },
  },
  {
    ids: ['previewForeignPurchase'], partition: 'per_mode', test_effect: 'compute',
    exercise: {
      en: 'Review one EUR service and compare its date with a goods acquisition. Both use a marked example.',
      it: 'Verifica un servizio in euro e confronta la data con un acquisto di beni. Entrambi usano un facsimile di prova.',
    },
  },
  {
    ids: ['createForeignPurchase'], partition: 'per_mode', test_effect: 'isolated',
    exercise: {
      en: 'Replay the same confirmation. Expect one source, at most one draft and no sales revenue.',
      it: 'Ripeti la stessa conferma. Verifica una fonte, al massimo una bozza e nessun ricavo.',
    },
  },
  {
    ids: ['listForeignPurchases', 'retrieveForeignPurchase', 'listSelfInvoices', 'retrieveSelfInvoice'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Follow a purchase to its draft and reconcile the VAT summaries. Confirm a small non-territorial purchase has no draft.',
      it: 'Apri la bozza dall’acquisto e confronta i riepiloghi IVA. Verifica che un piccolo acquisto non territoriale sia senza bozza.',
    },
  },
  {
    ids: ['simulateSelfInvoice'], partition: 'test_only', test_effect: 'simulated',
    exercise: {
      en: 'Choose a rejection for the first attempt. Retry the identical request and confirm that the sandbox number stays the same.',
      it: 'Scegli uno scarto per il primo tentativo. Ripeti la stessa richiesta e verifica che il numero di prova non cambi.',
    },
  },
  {
    ids: ['listSelfInvoiceSimulations', 'downloadSelfInvoiceSimulation'], partition: 'test_only', test_effect: 'read',
    exercise: {
      en: 'Download the marked XML for one test. Check its hash against the selected attempt and confirm that the draft has no number.',
      it: 'Scarica il file XML di prova. Verifica l’impronta del tentativo selezionato e controlla che la bozza sia senza numero.',
    },
  },
  {
    ids: ['simulateInvoiceSubmission'], partition: 'test_only', test_effect: 'simulated',
    exercise: {
      en: 'Rehearse a rejection for one marked ERP document. Repeat the same request and verify that the register moved only once.',
      it: 'Simula uno scarto per un file di prova del gestionale. Ripeti la richiesta e verifica che il sezionale sia avanzato una sola volta.',
    },
  },
  {
    ids: ['listInvoiceSubmissionSimulations', 'retrieveInvoiceSubmissionSimulation', 'downloadInvoiceSubmissionSimulation'], partition: 'test_only', test_effect: 'read',
    exercise: {
      en: 'Follow an ERP correction to its first attempt. Decode the original and compare both digests with the same bytes.',
      it: 'Risali dalla correzione al primo tentativo del gestionale. Decodifica il file originale e confronta entrambe le impronte con gli stessi byte.',
    },
  },
  {
    ids: ['listRequestLogs', 'retrieveRequestLog'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Call /v1/me with a test company key and OpenFatture-Trace: record. As an administrator find that Request-Id in test and verify it is absent in live.',
      it: 'Chiama /v1/me con una chiave aziendale di test e OpenFatture-Trace: record. Come amministratore trova quel Request-Id in test e verifica che sia assente in produzione.',
    },
  },
  {
    ids: ['retrieveWebhookNotification'], partition: 'per_mode', test_effect: 'read',
    exercise: {
      en: 'Use an owner session. Compare your two preferences without exposing an address.',
      it: 'Con una sessione da titolare confronta le preferenze dei due ambienti senza mostrare indirizzi.',
    },
  },
  {
    ids: ['setWebhookNotification'], partition: 'per_mode', test_effect: 'external',
    exercise: {
      en: 'Even test mode may send a real email to your verified address. Opt in only on a company you control.',
      it: 'Anche in prova puoi ricevere una vera email al tuo indirizzo verificato. Attiva gli avvisi solo in un’azienda che controlli.',
    },
  },
];

export function testingGuide(operationIds: string[]): Map<string, Testing> {
  const guide = new Map<string, Testing>();
  const missing = new Set(operationIds);
  if (missing.size !== operationIds.length) throw Error('Repeated OpenAPI operation ID');
  for (const { ids, ...coverage } of groups) {
    for (const id of ids) {
      if (!missing.delete(id)) throw Error('Obsolete or duplicate testing entry ' + id);
      // Avoid aliases in YAML so one operation can be consumed on its own.
      guide.set(id, { ...coverage, exercise: { ...coverage.exercise } });
    }
  }
  if (missing.size) throw Error('Missing API testing guidance for ' + [...missing].join(', '));
  return guide;
}
