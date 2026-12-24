/**
 * The `/v1` problem catalogue (plan §2.2 "Errors", API-08). Every problem `code` the API can return is listed here,
 * with its HTTP status, whether a retry can succeed, and a bilingual title and detail. A problem's `type` is the docs
 * page generated from this catalogue (`https://openfatture.com/docs/errors/<code>`, plan §6).
 *
 * Codes are API contract: add new ones, never rename or repurpose one. `409` is used only for state conflicts, and
 * the API-08 statuses are fixed here (`403 live_mode_not_activated`, `503 provider_unavailable` with `Retry-After`,
 * `400 company_required`). Entries marked "edge" are also returned by API Gateway itself (infra/src/api-v1.ts), in
 * English only, because a gateway response cannot read `Accept-Language`.
 */
export type Locale = 'en' | 'it';
export interface BilingualText { readonly en: string; readonly it: string }
export interface CatalogEntry {
  readonly status: number;
  /** True when the same request can succeed later without changes, including an in-flight duplicate. */
  readonly retryable: boolean;
  readonly title: BilingualText;
  readonly detail: BilingualText;
}

export const PROBLEM_TYPE_BASE = 'https://openfatture.com/docs/errors/';

export const PROBLEM_CATALOG = {
  invalid_request: {
    status: 400, retryable: false,
    title: { en: 'Invalid request', it: 'Richiesta non valida' },
    detail: { en: 'The request is not valid. Check the parameters listed in errors.', it: 'La richiesta non è valida. Controlla i parametri elencati in errors.' },
  },
  invalid_json: {
    status: 400, retryable: false,
    title: { en: 'Malformed JSON body', it: 'Corpo JSON non valido' },
    detail: { en: 'The request body is not valid JSON.', it: 'Il corpo della richiesta non è un JSON valido.' },
  },
  invalid_cursor: {
    status: 400, retryable: false,
    title: { en: 'Invalid cursor', it: 'Cursore non valido' },
    detail: { en: 'The cursor is not valid for this request: it was changed, is no longer valid, or was issued for another list, other filters, or another company or mode. Send it with the same filters and headers as the request that returned it, or start again from the first page without a cursor.', it: 'Il cursore non è valido per questa richiesta: è stato modificato, non è più valido oppure è stato emesso per un altro elenco, con altri filtri o per un’altra azienda o modalità. Invialo con gli stessi filtri e le stesse intestazioni della richiesta che lo ha restituito, oppure ricomincia dalla prima pagina senza cursore.' },
  },
  unsupported_version: {
    status: 400, retryable: false,
    title: { en: 'Unsupported API version', it: 'Versione dell’API non supportata' },
    detail: { en: 'The OpenFatture-Version header names a version this API does not support. Omit the header or send {supported}.', it: 'L’intestazione OpenFatture-Version indica una versione non supportata. Ometti l’intestazione oppure invia {supported}.' },
  },
  api_key_in_query: {
    status: 400, retryable: false,
    title: { en: 'API key in the URL', it: 'Chiave API nell’URL' },
    detail: { en: 'API keys are accepted only in the Authorization header. Remove the key from the URL and roll it: URLs end up in logs and browser history.', it: 'Le chiavi API sono accettate solo nell’intestazione Authorization. Togli la chiave dall’URL e rigenerala: gli URL finiscono nei log e nella cronologia del browser.' },
  },
  company_required: {
    status: 400, retryable: false,
    title: { en: 'Company required', it: 'Azienda obbligatoria' },
    detail: { en: 'Send the OpenFatture-Company header with the ID (cmp_…) of the company this request is for. There is no default company.', it: 'Invia l’intestazione OpenFatture-Company con l’ID (cmp_…) dell’azienda a cui si riferisce la richiesta. Non esiste un’azienda predefinita.' },
  },
  mode_required: {
    status: 400, retryable: false,
    title: { en: 'Mode required', it: 'Modalità obbligatoria' },
    detail: { en: 'Send the OpenFatture-Mode header, test or live, with every request about a company. There is no default mode.', it: 'Invia l’intestazione OpenFatture-Mode, test o live, con ogni richiesta che riguarda un’azienda. Non esiste una modalità predefinita.' },
  },
  mode_mismatch: {
    status: 400, retryable: false,
    title: { en: 'Mode mismatch', it: 'Modalità non corrispondente' },
    detail: { en: 'An operational API key fixes the mode. Omit OpenFatture-Mode with management keys.', it: 'La modalità è definita dalla chiave operativa. Ometti OpenFatture-Mode con le chiavi di gestione.' },
  },
  account_required: {
    status: 400, retryable: false,
    title: { en: 'Account required', it: 'Account obbligatorio' },
    detail: { en: 'You hold a role in several accounts: name the one this request is for with account (acct_…), in the body of POST /v1/companies or the query of GET /v1/companies.', it: 'Hai un ruolo in più account: indica quello della richiesta con account (acct_…), nel corpo di POST /v1/companies o nella query di GET /v1/companies.' },
  },
  idempotency_key_required: {
    status: 400, retryable: false,
    title: { en: 'Idempotency key required', it: 'Chiave di idempotenza obbligatoria' },
    detail: { en: 'Send an Idempotency-Key header (1 to 255 characters) with this request in live mode, and reuse it when you retry.', it: 'Invia un’intestazione Idempotency-Key (da 1 a 255 caratteri) con questa richiesta in modalità live, e riusala se ripeti la richiesta.' },
  },
  sign_in_code_invalid: {
    status: 400, retryable: false,
    title: { en: 'Invalid authorization code', it: 'Codice di autorizzazione non valido' },
    detail: { en: 'The authorization code of the sign-in is not valid, has expired or was already used, or the code verifier does not match it. Start the sign-in again.', it: 'Il codice di autorizzazione dell’accesso non è valido, è scaduto o è già stato usato, oppure il code verifier non corrisponde. Ricomincia l’accesso.' },
  },
  authentication_required: {
    status: 401, retryable: false,
    title: { en: 'Authentication required', it: 'Autenticazione richiesta' },
    detail: { en: 'Send a session access token or an API key in the Authorization header.', it: 'Invia un token di accesso della sessione o una chiave API nell’intestazione Authorization.' },
  },
  invalid_token: {
    status: 401, retryable: false,
    title: { en: 'Invalid or expired token', it: 'Token non valido o scaduto' },
    detail: { en: 'The access token is not valid or has expired. Sign in again or refresh the session.', it: 'Il token di accesso non è valido o è scaduto. Accedi di nuovo o rinnova la sessione.' },
  },
  api_key_malformed: {
    status: 401, retryable: false,
    title: { en: 'Malformed API key', it: 'Chiave API malformata' },
    detail: { en: 'The API key does not have the of_test_…, of_live_… or of_manage_… format, or its checksum does not match. Check that it was copied in full.', it: 'La chiave API non ha il formato of_test_…, of_live_… o of_manage_…, oppure il suo codice di controllo non corrisponde. Verifica di averla copiata per intero.' },
  },
  api_key_invalid: {
    status: 401, retryable: false,
    title: { en: 'Invalid API key', it: 'Chiave API non valida' },
    detail: { en: 'The API key is unknown, revoked or expired.', it: 'La chiave API è sconosciuta, revocata o scaduta.' },
  },
  session_expired: {
    status: 401, retryable: false,
    title: { en: 'No active session', it: 'Nessuna sessione attiva' },
    detail: { en: 'This browser has no session, or it expired or was ended. Sign in again.', it: 'Questo browser non ha una sessione, oppure è scaduta o è stata chiusa. Accedi di nuovo.' },
  },
  verified_email_required: {
    status: 403, retryable: false,
    title: { en: 'Verified email required', it: 'Email verificata necessaria' },
    detail: { en: 'Verify this account’s email address before continuing.', it: 'Verifica l’indirizzo email di questo account prima di continuare.' },
  },
  permission_denied: {
    status: 403, retryable: false,
    title: { en: 'Permission denied', it: 'Permesso negato' },
    detail: { en: 'This credential does not allow the action.', it: 'Questa credenziale non consente l’operazione.' },
  },
  csrf_check_failed: {
    status: 403, retryable: false,
    title: { en: 'Cross-site request refused', it: 'Richiesta da un altro sito rifiutata' },
    detail: { en: 'The session routes accept only requests from the OpenFatture web app: they need the OpenFatture-CSRF: 1 header and the app’s Origin.', it: 'I percorsi della sessione accettano solo richieste dall’app web di OpenFatture: servono l’intestazione OpenFatture-CSRF: 1 e l’Origin dell’app.' },
  },
  live_mode_not_activated: {
    status: 403, retryable: false,
    title: { en: 'Live mode not activated', it: 'Modalità live non attivata' },
    detail: { en: 'This company has not activated live mode yet. Use test mode, or complete the live activation first.', it: 'Questa azienda non ha ancora attivato la modalità live. Usa la modalità test oppure completa prima l’attivazione live.' },
  },
  approval_required: {
    status: 403, retryable: false,
    title: { en: 'Approval required', it: 'Approvazione necessaria' },
    detail: { en: 'An agent API key needs a person’s approval to send an invoice, and approvals are not available yet. Send it from the web app, or with a key that is not an agent key.', it: 'Una chiave API di un agente richiede l’approvazione di una persona per inviare una fattura, e le approvazioni non sono ancora disponibili. Inviala dall’app web, oppure con una chiave che non sia di un agente.' },
  },
  company_mismatch: {
    status: 403, retryable: false,
    title: { en: 'Company mismatch', it: 'Azienda non corrispondente' },
    detail: { en: 'This API key belongs to a different company from the one named in OpenFatture-Company. Send no header, or the key’s own company ID.', it: 'Questa chiave API appartiene a un’azienda diversa da quella indicata in OpenFatture-Company. Non inviare l’intestazione, oppure indica l’azienda della chiave.' },
  },
  live_credentials_required: {
    status: 403, retryable: false,
    title: { en: 'Live credentials required', it: 'Credenziali live necessarie' },
    detail: { en: 'Test credentials never read or change live data, such as the live fiscal profile, and never create a real company. Use a live API key, or a session (with OpenFatture-Mode: live on company calls).', it: 'Le credenziali di test non leggono né modificano mai i dati live, come il profilo fiscale live, e non creano aziende reali. Usa una chiave API live, oppure una sessione (con OpenFatture-Mode: live nelle chiamate su un’azienda).' },
  },
  sandbox_only: {
    status: 403, retryable: false,
    title: { en: 'Test mode only', it: 'Solo modalità test' },
    detail: { en: 'Developer sandboxes have test mode only and never go live. Use test mode for a sandbox (a test API key, or a session in test mode), or create a real company to go live.', it: 'Le sandbox per sviluppatori hanno solo la modalità test e non vanno mai in live. Per una sandbox usa la modalità test (una chiave API di test, o una sessione in modalità test), oppure crea un’azienda reale per andare in live.' },
  },
  request_blocked: {
    status: 403, retryable: true,
    title: { en: 'Request blocked', it: 'Richiesta bloccata' },
    detail: { en: 'The API firewall blocked the request: too many requests from this IP address, or an address with a poor reputation. Wait a few minutes and slow down.', it: 'Il firewall dell’API ha bloccato la richiesta: troppe richieste da questo indirizzo IP, oppure un indirizzo con cattiva reputazione. Attendi qualche minuto e riduci la frequenza.' },
  },
  route_not_found: {
    status: 404, retryable: false,
    title: { en: 'Route not found', it: 'Percorso non trovato' },
    detail: { en: 'No API route matches this method and path.', it: 'Nessun percorso dell’API corrisponde a questo metodo e percorso.' },
  },
  resource_not_found: {
    status: 404, retryable: false,
    title: { en: 'Resource not found', it: 'Risorsa non trovata' },
    detail: { en: 'The requested resource does not exist, or this credential cannot see it.', it: 'La risorsa richiesta non esiste oppure questa credenziale non può vederla.' },
  },
  secret_already_issued: {
    status: 409, retryable: false,
    title: { en: 'Secret already issued', it: 'Segreto già emesso' },
    detail: { en: 'This request already issued a secret. Check the key list and rotate if you lost it. Secrets cannot be retrieved again.', it: 'Questa richiesta ha già emesso un segreto. Controlla l’elenco delle chiavi e rigenera quella interessata se lo hai perso. I segreti non si possono rileggere.' },
  },
  api_key_inactive: {
    status: 409, retryable: false,
    title: { en: 'Inactive key', it: 'Chiave inattiva' },
    detail: { en: 'An expired, disabled or revoked key cannot be rotated. Create a replacement with an active grant.', it: 'Una chiave scaduta, disabilitata o revocata non si può rigenerare. Creane una nuova con permessi attivi.' },
  },
  invitation_pending: {
    status: 409, retryable: false,
    title: { en: 'Invitation already pending', it: 'Invito già in sospeso' },
    detail: { en: 'This company already invited that address. Revoke the pending invitation before sending a new one.', it: 'L’azienda ha già invitato questo indirizzo. Revoca l’invito in sospeso prima di inviarne uno nuovo.' },
  },
  access_report_too_large: {
    status: 422, retryable: false,
    title: { en: 'Too many grants for one report', it: 'Troppi accessi per un unico rapporto' },
    detail: { en: 'No partial report was returned. Review each paginated access list separately.', it: 'Nessun rapporto parziale. Controlla separatamente tutte le pagine di ogni elenco di accessi.' },
  },
  access_changed: {
    status: 409, retryable: false,
    title: { en: 'Access changed', it: 'Accesso modificato' },
    detail: { en: 'The invitation, membership or authorizing grant changed, or the person already has access. Refresh before continuing.', it: 'L’invito, il ruolo o i permessi sono cambiati, oppure la persona ha già accesso. Aggiorna la pagina prima di continuare.' },
  },
  legal_version_outdated: {
    status: 409, retryable: false,
    title: { en: 'Legal text version not in force', it: 'Versione del testo legale non in vigore' },
    detail: { en: 'A legal text changed: only its version in force can be accepted. Read the current versions with GET /v1/me/consents, show those texts and send their versions.', it: 'Un testo legale è cambiato: si può accettare solo la versione in vigore. Leggi le versioni attuali con GET /v1/me/consents, mostra quei testi e invia le loro versioni.' },
  },
  invoice_not_adjustable: {
    status: 409, retryable: false,
    title: { en: 'Invoice cannot be adjusted', it: 'Fattura non rettificabile' },
    detail: {
      en: 'Select an original invoice issued through this company with a confirmed RC or MC outcome, matching issuer and no unresolved transmission.',
      it: 'Scegli una fattura originale emessa da questa società con esito RC o MC confermato, emittente corrispondente e nessuna trasmissione da chiarire.',
    },
  },
  invoice_not_draft: {
    status: 409, retryable: false,
    title: { en: 'Not a draft', it: 'Non è una bozza' },
    detail: { en: 'Only a draft can be changed, deleted or finalized, and this invoice is not a draft: it may have been finalized already. Read it to see its status.', it: 'Si può modificare, eliminare o finalizzare solo una bozza, e questa fattura non lo è: potrebbe essere già stata finalizzata. Leggila per vederne lo stato.' },
  },
  invoice_number_held: {
    status: 409, retryable: false,
    title: { en: 'The draft holds a number', it: 'La bozza ha già un numero' },
    detail: { en: 'This draft was finalized and reopened: it keeps its number, so it cannot be deleted. Finalize it again, or void it if it holds the highest number of its series and year and, in live mode, its file was never downloaded.', it: 'Questa bozza è stata finalizzata e riaperta: mantiene il suo numero, quindi non si può eliminare. Finalizzala di nuovo, oppure annullala se ha il numero più alto della sua serie e del suo anno e, in modalità live, il suo file non è mai stato scaricato.' },
  },
  invoice_not_finalized: {
    status: 409, retryable: false,
    title: { en: 'Not finalized', it: 'Non è finalizzata' },
    detail: { en: 'This action needs a finalized invoice. A draft has no XML file and nothing to reopen, and a voided invoice neither; only a reopened draft that keeps its number can still be voided.', it: 'Questa operazione richiede una fattura finalizzata. Una bozza non ha un file XML né nulla da riaprire, e nemmeno una fattura annullata; solo una bozza riaperta che mantiene il numero si può ancora annullare.' },
  },
  void_not_highest: {
    status: 409, retryable: false,
    title: { en: 'Not the highest number', it: 'Non è il numero più alto' },
    detail: { en: 'Only the invoice with the highest number of its series and year can be voided, and a later number exists: voiding this one would leave a gap. Correct it instead (reopen it first if it is finalized), then finalize it again under its number.', it: 'Si può annullare solo la fattura con il numero più alto della sua serie e del suo anno, e ne esiste uno successivo: annullare questa lascerebbe un buco nella numerazione. Correggila invece (se è finalizzata, prima riaprila), poi finalizzala di nuovo con il suo numero.' },
  },
  invoice_exported: {
    status: 409, retryable: false,
    title: { en: 'The file was downloaded', it: 'Il file è stato scaricato' },
    detail: { en: 'The XML file of this live invoice was downloaded, so it may already have been sent to SdI: its number counts as issued, and the invoice cannot be voided. If SdI rejected that file, it was never issued: correct it (a finalized invoice reopens with `reason: sdi_rejected`), finalize it again and send it again, preferably under the same number and date within five days of the rejection notice. Once SdI has delivered it, only a credit note corrects it.', it: 'Il file XML di questa fattura live è stato scaricato, quindi potrebbe essere già stato inviato allo SdI: il suo numero conta come emesso e la fattura non si può annullare. Se lo SdI ha scartato quel file, la fattura non è mai stata emessa: correggila (una fattura finalizzata si riapre con `reason: sdi_rejected`), finalizzala di nuovo e inviala di nuovo, preferibilmente con lo stesso numero e la stessa data entro cinque giorni dalla notifica di scarto. Dopo la consegna da parte dello SdI, la corregge solo una nota di credito.' },
  },
  usage_changed: {
    status: 409, retryable: false,
    title: { en: 'Usage changed during review', it: 'Consumi cambiati durante la verifica' },
    detail: { en: 'Refresh the usage month and verify its records again. Sending and receipt processing continue.', it: 'Aggiorna il mese dei consumi e ricontrolla le voci. Gli invii e la ricezione proseguono.' },
  },
  period_changed: {
    status: 409, retryable: false,
    title: { en: 'The ledger changed', it: 'I registri sono cambiati' },
    detail: { en: 'Check the monthly report and its digest. A posting, matching history or date may have changed. Refresh the balances and prepare a new close if needed.', it: 'Verifica il prospetto mensile e la sua impronta. Potrebbero essere cambiati una registrazione, gli abbinamenti o la data. Aggiorna i saldi e prepara un nuovo prospetto se necessario.' },
  },
  period_too_large: {
    status: 422, retryable: false,
    title: { en: 'The ledger exceeds this export’s limits', it: 'I registri superano i limiti di questa esportazione' },
    detail: { en: 'No partial report was published. Use paginated source lists or contact support for a larger export.', it: 'Nessun prospetto parziale pubblicato. Usa gli elenchi delle fonti con paginazione o contatta l’assistenza per un’esportazione più ampia.' },
  },
  period_future: {
    status: 422, retryable: false,
    title: { en: 'Choose an available period', it: 'Scegli un periodo disponibile' },
    detail: { en: 'Choose the current month or an earlier month in Rome.', it: 'Scegli il mese corrente o un mese precedente in base alla data di Roma.' },
  },
  communication_changed: {
    status: 409, retryable: false,
    title: { en: 'Review the message again', it: 'Ricontrolla il messaggio' },
    detail: { en: 'Refresh the message history and check the recipient, current invoice, payment status and daily limit before continuing.', it: 'Aggiorna la cronologia e verifica il destinatario, la fattura, i pagamenti e il limite giornaliero prima di continuare.' },
  },
  delivery_note_conflict: {
    status: 409, retryable: false,
    title: { en: 'Check the delivery note', it: 'Verifica il DDT' },
    detail: { en: 'Reload the note. Check the original reference, status, date, parties, next number and quantities before retrying.', it: 'Ricarica il DDT. Ricontrolla riferimento, stato, data, soggetti, prossimo numero e quantità prima di riprovare.' },
  },
  invoice_submission_conflict: {
    status: 409, retryable: false,
    title: { en: 'Check the ERP file and register', it: 'Verifica il file del gestionale e il sezionale' },
    detail: {
      en: 'Repeat the comparison. Check the original file, company, previous test outcome and next number before retrying.',
      it: 'Ripeti il confronto. Prima di riprovare, controlla il file originale, l’azienda, l’esito di prova precedente e il prossimo numero.',
    },
  },
  self_invoice_simulation_conflict: {
    status: 409, retryable: false,
    title: { en: 'Check the test history', it: 'Verifica le simulazioni' },
    detail: {
      en: 'Refresh the trial history and review the buyer profile, draft and next test attempt before retrying.',
      it: 'Ricarica le simulazioni e controlla il profilo di chi acquista, la bozza e il prossimo tentativo di prova.',
    },
  },
  foreign_purchase_conflict: {
    status: 409, retryable: false,
    title: { en: 'Review the foreign purchase', it: 'Verifica l’acquisto estero' },
    detail: {
      en: 'Check the file, supplier reference and buyer profile. Look for an existing purchase before requesting a fresh preview.',
      it: 'Controlla il file, il riferimento del fornitore e il profilo di chi acquista. Cerca un acquisto già registrato prima di ripetere la verifica.',
    },
  },
  recurrence_conflict: {
    status: 409, retryable: false,
    title: { en: 'Review the recurring invoice', it: 'Verifica la fattura ricorrente' },
    detail: { en: 'Refresh the schedule and check the original invoice, dates and current customer and issuer. Check for an existing draft before retrying.', it: 'Aggiorna il piano e controlla la fattura di origine, le date e i dati attuali del cliente e del cedente. Verifica se esiste già una bozza prima di riprovare.' },
  },
  quote_conflict: {
    status: 409, retryable: false,
    title: { en: 'Check the quote', it: 'Verifica il preventivo' },
    detail: { en: 'Refresh the quote and check its reference, dates, terms and decision. Look for an existing conversion before trying again.', it: 'Aggiorna il preventivo e verifica riferimento, date, condizioni ed esito. Controlla se è già stato convertito prima di riprovare.' },
  },
  statement_conflict: {
    status: 409, retryable: false,
    title: { en: 'Review the statement entry', it: 'Verifica il movimento' },
    detail: { en: 'Check the booking date and the existing entry for this account and statement reference. Refresh balances before trying again.', it: 'Controlla la data contabile e il movimento già presente per questo conto e riferimento. Aggiorna i saldi prima di riprovare.' },
  },
  collection_conflict: {
    status: 409, retryable: false,
    title: { en: 'Check the open balance', it: 'Verifica il saldo della partita' },
    detail: { en: 'Refresh the document. Verify credits, amount, date, any reversal and the unique reference before recording another payment.', it: 'Aggiorna il documento. Prima di registrare un altro pagamento verifica note di credito, importo, data, eventuali storni e riferimento univoco.' },
  },
  installation_conflict: {
    status: 409, retryable: false,
    title: { en: 'App reference already used', it: 'Riferimento dell’app già usato' },
    detail: { en: 'This reference belongs to a different grant. Check the existing installation. Use a fresh reference to authorize a new grant.', it: 'Questo riferimento appartiene a un’altra autorizzazione. Controlla l’app esistente. Per una nuova autorizzazione scegli un altro riferimento.' },
  },
  received_file_conflict: {
    status: 409, retryable: false,
    title: { en: 'Delivery already exists', it: 'Consegna già presente' },
    detail: { en: 'The delivery ID is already bound to different evidence. Inspect the existing original.', it: 'L’identificativo della consegna è già associato a prove diverse. Controlla l’originale presente.' },
  },
  purchase_review_conflict: {
    status: 409, retryable: false,
    title: { en: 'Review needs attention', it: 'Controllo da ripetere' },
    detail: { en: 'Check the latest decision, buyer, source, payable amount and possible duplicate before proceeding.', it: 'Controlla l’ultima decisione, il cliente, l’originale, l’importo dovuto e gli eventuali duplicati prima di procedere.' },
  },
  history_conflict: {
    status: 409, retryable: false,
    title: { en: 'Historical evidence conflicts', it: 'Conflitto nello storico' },
    detail: { en: 'This source, original or SdI identifier already belongs to a different import. Check the latest revision and keep the original evidence.', it: 'La fonte, l’originale o l’identificativo SdI appartengono già a un’altra importazione. Verifica l’ultima revisione e conserva le prove originali.' },
  },
  evidence_unavailable: {
    status: 410, retryable: false,
    title: { en: 'Evidence unavailable', it: 'File storico non disponibile' },
    detail: { en: 'This working copy is missing or fails the recorded integrity check. Retrieve the independently retained original and check its digest before restoring.', it: 'La copia di lavoro manca o non supera il controllo di integrità. Recupera l’originale conservato separatamente e verifica l’impronta prima del ripristino.' },
  },
  artifact_unavailable: {
    status: 410, retryable: false,
    title: { en: 'File no longer kept', it: 'File non più conservato' },
    detail: { en: 'The XML file of this invoice is no longer kept: test-mode files are kept for 90 days, working copies of live ones for 400 days (OpenFatture is not a legal archive: keep your own copy). A test-mode invoice can be reopened and finalized again to render it again.', it: 'Il file XML di questa fattura non è più conservato: i file in modalità test si conservano per 90 giorni, le copie di lavoro di quelli in modalità live per 400 giorni (OpenFatture non è un sistema di conservazione a norma: tieni una tua copia). Una fattura in modalità test si può riaprire e finalizzare di nuovo per generarlo di nuovo.' },
  },
  transmission_in_progress: {
    status: 409, retryable: false,
    title: { en: 'Transmission in progress', it: 'Trasmissione in corso' },
    detail: { en: 'This invoice was sent and SdI has not answered yet. Wait for its outcome: a new attempt is possible only after a rejection or a transmission failure.', it: 'Questa fattura è stata inviata e lo SdI non ha ancora risposto. Attendi l’esito: un nuovo tentativo è possibile solo dopo uno scarto o una trasmissione non riuscita.' },
  },
  invoice_already_issued: {
    status: 409, retryable: false,
    title: { en: 'Already issued', it: 'Già emessa' },
    detail: { en: 'SdI delivered this invoice, or made it available to the customer: it is issued and is never sent again. Correct it with a credit note.', it: 'Lo SdI ha consegnato questa fattura, oppure l’ha messa a disposizione del cliente: è emessa e non si invia di nuovo. Correggila con una nota di credito.' },
  },
  transmission_awaiting_operator: {
    status: 409, retryable: false,
    title: { en: 'Waiting for an OpenFatture operator', it: 'In attesa di un operatore di OpenFatture' },
    detail: { en: 'A send of this invoice was stopped (the file did not match the invoice, or the provider\'s answer could not be reconciled): an OpenFatture operator has been alerted and must decide before it is sent again.', it: 'Un invio di questa fattura è stato fermato (il file non corrispondeva alla fattura, oppure la risposta del provider non è stata riconciliata): un operatore di OpenFatture è stato avvisato e deve decidere prima di un nuovo invio.' },
  },
  transmission_attempts_exhausted: {
    status: 409, retryable: false,
    title: { en: 'Too many attempts', it: 'Troppi tentativi' },
    detail: { en: 'This invoice reached the maximum number of transmission attempts. Contact support.', it: 'Questa fattura ha raggiunto il numero massimo di tentativi di trasmissione. Contatta l’assistenza.' },
  },
  invoice_sent: {
    status: 409, retryable: false,
    title: { en: 'Sent to SdI', it: 'Inviata allo SdI' },
    detail: { en: 'This invoice was sent to SdI, so its number counts as given: it is never voided. If SdI rejected it, reopen it, correct it and send it again under the same number and date.', it: 'Questa fattura è stata inviata allo SdI, quindi il suo numero è assegnato: non si annulla mai. Se lo SdI l’ha scartata, riaprila, correggila e inviala di nuovo con lo stesso numero e la stessa data.' },
  },
  transmission_not_open: {
    status: 409, retryable: false,
    title: { en: 'No transmission awaiting SdI', it: 'Nessuna trasmissione in attesa dello SdI' },
    detail: { en: 'A notification can be fired only for an invoice that is not issued and whose latest attempt is with the simulated SdI without an outcome (status submitted, or submitting while in flight). Send it with a delayed test_scenario or the recipient code SL00000 first.', it: 'Si può simulare una notifica solo per una fattura non emessa il cui ultimo tentativo è presso lo SdI simulato senza un esito (stato submitted, oppure submitting mentre è in corso). Inviala prima con un test_scenario con ritardo o con il codice destinatario SL00000.' },
  },
  live_transmission_unavailable: {
    status: 409, retryable: false,
    title: { en: 'Live sending unavailable', it: 'Invio live non disponibile' },
    detail: { en: 'Live sending needs a verified company and an active connection to the production SdI channel.', it: 'Per inviare fatture in modalità live servono un’azienda verificata e un collegamento attivo al canale SdI di produzione.' },
  },
  review_changed: {
    status: 409, retryable: false,
    title: { en: 'Review changed', it: 'Verifica cambiata' },
    detail: { en: 'Check the current profile and review status before continuing.', it: 'Controlla il profilo e lo stato della verifica prima di proseguire.' },
  },
  precondition_failed: {
    status: 412, retryable: false,
    title: { en: 'Changed since you read it', it: 'Modificato dopo la lettura' },
    detail: { en: 'The If-Match header names a version that is no longer current: someone changed the resource since you read it. Read it again, apply your change and retry.', it: 'L’intestazione If-Match indica una versione non più attuale: la risorsa è stata modificata dopo la tua lettura. Rileggila, applica la modifica e riprova.' },
  },
  payload_too_large: {
    status: 413, retryable: false,
    title: { en: 'Request body too large', it: 'Corpo della richiesta troppo grande' },
    detail: { en: 'The request body exceeds the size limit.', it: 'Il corpo della richiesta supera il limite di dimensione.' },
  },
  historical_credit_changed: {
    status: 409, retryable: false,
    title: { en: 'Review the prior sale', it: 'Ricontrolla la vendita precedente' },
    detail: { en: 'Read the latest basis. Reconcile the original, receipts, prior credits and remaining VAT amounts before continuing.', it: 'Ricarica il riepilogo. Verifica originale, ricevute, note precedenti e importi residui per aliquota prima di proseguire.' },
  },
  preservation_changed: {
    status: 409, retryable: false,
    title: { en: 'Review preservation evidence', it: 'Ricontrolla le prove di conservazione' },
    detail: { en: 'The source, coverage or evidence does not match this step. Read the current record before recording another observation.', it: 'La fonte, la copertura o le prove non corrispondono a questo passaggio. Rileggi lo stato prima di annotare un altro esito.' },
  },
  receiving_route_changed: {
    status: 409, retryable: false,
    title: { en: 'Review the receiving route', it: 'Ricontrolla il canale di ricezione' },
    detail: { en: 'Reload the route, verify the current VAT number, recipient code and latest observation, then check the portal again.', it: 'Ricarica il canale, verifica partita IVA, codice destinatario e ultima osservazione, poi ricontrolla il portale.' },
  },
  numbering_review_pending: {
    status: 409, retryable: false,
    title: { en: 'Register on hold', it: 'Sezionale sospeso' },
    detail: { en: 'An opening is awaiting owner approval. Do not assign a number in this register and year.', it: 'Un’apertura attende l’approvazione del titolare. Non assegnare numeri in questo sezionale e anno.' },
  },
  numbering_opening_conflict: {
    status: 409, retryable: false,
    title: { en: 'Reconcile the opening again', it: 'Riconcilia di nuovo l’apertura' },
    detail: { en: 'The register is in use, or the proposal, evidence or profile changed. Review the current opening before continuing.', it: 'Il sezionale è in uso oppure sono cambiati proposta, documenti o profilo. Controlla l’apertura corrente prima di continuare.' },
  },
  numbering_history_conflict: {
    status: 409, retryable: false,
    title: { en: 'Check the prior register', it: 'Controlla il registro precedente' },
    detail: { en: 'Imported history may already contain this number or conflicts with the transfer. Reconcile the original and the prior provider before proceeding.', it: 'Lo storico importato può già contenere questo numero o non coincide con il passaggio. Riconcilia l’originale e i dati del gestore precedente prima di procedere.' },
  },
  numbering_series_exists: {
    status: 409, retryable: false,
    title: { en: 'Series code in use', it: 'Codice sezionale già usato' },
    detail: { en: 'A series in this company and mode already uses this code. Retrieve its counter before continuing.', it: 'Il codice è già in uso per questa azienda e modalità. Controlla il progressivo del sezionale prima di continuare.' },
  },
  duplicate_client_reference: {
    status: 409, retryable: false,
    title: { en: 'Duplicate client_reference_id', it: 'client_reference_id già usato' },
    detail: { en: 'Another object of this type, company and mode already has this client_reference_id. Find it with GET /v1/customers?client_reference_id=… (or /v1/invoices), or use another value.', it: 'Un altro oggetto dello stesso tipo, della stessa azienda e modalità, ha già questo client_reference_id. Trovalo con GET /v1/customers?client_reference_id=… (o /v1/invoices), oppure usa un altro valore.' },
  },
  concurrent_modification: {
    status: 409, retryable: true,
    title: { en: 'Changed at the same time', it: 'Modificato nello stesso momento' },
    detail: { en: 'Another request changed this resource at the same time. Read it again and retry.', it: 'Un’altra richiesta ha modificato questa risorsa nello stesso momento. Rileggila e riprova.' },
  },
  unsupported_media_type: {
    status: 415, retryable: false,
    title: { en: 'Unsupported media type', it: 'Tipo di contenuto non supportato' },
    detail: { en: 'Send the request body as application/json.', it: 'Invia il corpo della richiesta come application/json.' },
  },
  validation_failed: {
    status: 422, retryable: false,
    title: { en: 'Validation failed', it: 'Validazione non superata' },
    detail: { en: 'Some fields of the request body are not valid; they are listed in errors.', it: 'Alcuni campi del corpo della richiesta non sono validi; sono elencati in errors.' },
  },
  webhook_endpoint_exists: {
    status: 409, retryable: false,
    title: { en: 'Endpoint already registered', it: 'Endpoint già registrato' },
    detail: { en: 'This URL is already registered for the company and mode.', it: 'Questo URL è già registrato per questa attività e modalità.' },
  },
  webhook_alerts_unavailable: {
    status: 409, retryable: false,
    title: { en: 'Webhook alerts unavailable', it: 'Avvisi webhook non disponibili' },
    detail: { en: 'This deployment does not send webhook alerts. You can still turn off an existing preference.', it: 'Il servizio non invia avvisi webhook via email. Puoi comunque disattivare una preferenza esistente.' },
  },
  webhook_endpoint_inactive: {
    status: 409, retryable: false,
    title: { en: 'Endpoint inactive', it: 'Endpoint inattivo' },
    detail: { en: 'Enable this endpoint before sending events.', it: 'Attiva questo endpoint prima di inviare eventi.' },
  },
  webhook_endpoint_limit: {
    status: 409, retryable: false,
    title: { en: 'Endpoint limit reached', it: 'Limite di endpoint raggiunto' },
    detail: { en: 'Remove an endpoint before adding another. The limit is 16 per company and mode.',
      it: 'Elimina un endpoint prima di aggiungerne un altro. Il limite è di 16 per attività e modalità.' },
  },
  webhook_destination_invalid: {
    status: 422, retryable: false,
    title: { en: 'Unusable webhook destination', it: 'Destinazione webhook non valida' },
    detail: { en: 'Use a public HTTPS hostname on port 443, without credentials, query or fragment.',
      it: 'Usa un dominio HTTPS pubblico sulla porta 443, senza credenziali, parametri o frammenti.' },
  },
  idempotency_request_in_progress: {
    status: 409, retryable: true,
    title: { en: 'Request in progress', it: 'Richiesta in corso' },
    detail: { en: 'A request with this key is still in progress. Retry with the same key and request after the indicated delay.',
      it: 'Una richiesta con questa chiave è ancora in corso. Ripeti la stessa richiesta con la stessa chiave dopo il tempo indicato.' },
  },
  idempotency_key_reused: {
    status: 422, retryable: false,
    title: { en: 'Idempotency key reused', it: 'Chiave di idempotenza già usata' },
    detail: { en: 'This Idempotency-Key was used with a different request body or If-Match header. Use a new key for a new request.', it: 'Questa Idempotency-Key è stata usata con un corpo della richiesta o un’intestazione If-Match diversi. Usa una nuova chiave per una nuova richiesta.' },
  },
  rate_limited: {
    status: 429, retryable: true,
    title: { en: 'Too many requests', it: 'Troppe richieste' },
    detail: { en: 'Slow down, then retry after the number of seconds in the Retry-After header.', it: 'Riduci la frequenza, poi riprova dopo i secondi indicati nell’intestazione Retry-After.' },
  },
  internal_error: {
    status: 500, retryable: true,
    title: { en: 'Internal error', it: 'Errore interno' },
    detail: { en: 'The request could not be completed. Retry later; if the problem persists, contact support with the request_id.', it: 'Non è stato possibile completare la richiesta. Riprova più tardi; se il problema persiste, contatta l’assistenza indicando il request_id.' },
  },
  bad_gateway: {
    status: 502, retryable: true,
    title: { en: 'Bad gateway', it: 'Errore del gateway' },
    detail: { en: 'The API gateway received an invalid response from the service. Retry later.', it: 'Il gateway dell’API ha ricevuto una risposta non valida dal servizio. Riprova più tardi.' },
  },
  provider_unavailable: {
    status: 503, retryable: true,
    title: { en: 'Provider unavailable', it: 'Servizio di trasmissione non disponibile' },
    detail: { en: 'The transmission provider is temporarily unavailable. Retry after the number of seconds in the Retry-After header.', it: 'Il servizio di trasmissione (intermediario SdI) è temporaneamente non disponibile. Riprova dopo i secondi indicati nell’intestazione Retry-After.' },
  },
  service_unavailable: {
    status: 503, retryable: true,
    title: { en: 'Service unavailable', it: 'Servizio non disponibile' },
    detail: { en: 'The service is busy or temporarily unavailable. Retry after the number of seconds in the Retry-After header.', it: 'Il servizio è occupato o temporaneamente non disponibile. Riprova dopo i secondi indicati nell’intestazione Retry-After.' },
  },
  gateway_timeout: {
    status: 504, retryable: true,
    title: { en: 'Gateway timeout', it: 'Timeout del gateway' },
    detail: { en: 'The service did not answer in time. Check whether a write took effect before retrying. For company creation, reuse the original Idempotency-Key and body.', it: 'Il servizio non ha risposto in tempo. Prima di ripetere una scrittura verifica se ha avuto effetto. Per creare un’attività riusa l’Idempotency-Key e il corpo originali.' },
  },
} as const satisfies Record<string, CatalogEntry>;

export type ProblemCode = keyof typeof PROBLEM_CATALOG;
export const problemType = (code: ProblemCode) => `${PROBLEM_TYPE_BASE}${code}`;

/** Replaces `{name}` placeholders; values are trusted strings chosen by the API, never request input. */
export function fill(text: string, params: Readonly<Record<string, string>> = {}): string {
  return text.replace(/\{([a-z_]+)\}/g, (match, name: string) => params[name] ?? match);
}
