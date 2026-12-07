# @openfatture/providers

[English](README.md)

Il contratto dei provider (SPI), il modello dei tentativi di trasmissione, il budget delle chiamate e la coda di invio, la matrice degli ambienti e l'adapter **sandbox**: il simulatore dello SdI, in processo, di ogni modalità test (PR-22). È una libreria. Il core (PR-35) salva i record che restituisce ed esegue i worker. Gli adapter `manual`, `aruba` e `pec` arrivano con PR-43, PR-27 e PR-56.

Nessun modulo apre connessioni di rete.

## Moduli

| Modulo | Cosa fa |
| --- | --- |
| `contract.ts` | Il contratto che ogni adapter implementa (piano §4.2.1): `prepare` (riscrive solo `DatiTrasmissione`), `submit` (`accepted`, `validated`, `duplicate`, `rejected`, `deferred`, `unknown`), `reconcile`, `poll`. Definisce anche le capacità dichiarate (con la **tolleranza di latenza**, confrontata con il rule pack da `assertLatencyAllowance`), i `ProviderEvent` con chiavi di deduplica stabili, il `ProviderContext` fornito dal core e `ArchivePort`. La chiave di idempotenza è `invoiceId:attempt`. |
| `attempts.ts` | Il record del tentativo `TX#<inv>#<n>` e le transizioni, funzioni pure. `deriveTransmission` ricava lo stato della fattura dal **tentativo migliore** (consegnata > non consegnata > inviata > in corso > scartata > fallita), con `fiscal_issuance`, la classificazione del duplicato NS 00404 e la regola `reconciling`. |
| `budget.ts` | Token bucket (continui, e per giorno o anno solare in Europe/Rome), i bucket Aruba della D-07, lo stop dopo un 429 del provider, l'ordine di smaltimento (priorità, poi scadenza di legge, poi `Data` più vecchia), l'equità tra aziende e la stima `scheduled_for` alla base di `429 sdi_deadline_at_risk`. |
| `env-matrix.ts` | Il controllo (stage, modalità, host) (SEC-07), con la tabella tipizzata degli host Aruba. |
| `sandbox/` | Codici destinatario e identificativi magici, `test_scenario`, l'orologio del sandbox, ricevute valide secondo lo schema con identificativi deterministici, l'adapter e `sandboxReference()` (esportato in `catalogue/sandbox.json`). |

## Tentativi e stato derivato

- Ogni `send` crea un tentativo. Il core applica la risposta di `submit()` con `applySubmitOutcome`, ogni evento con `applyEvent` quando l'orologio raggiunge il suo `occurred_at`, una riconciliazione con `applyReconcile` e una scelta dell'operatore con `applyOperatorDecision`.
- `deriveTransmission(attempts)` restituisce `status` (`submitting` con `phase` `queued`, `in_flight` o `reconciling`; `submitted`; `delivered`; `not_delivered`; `rejected`; `transmission_failed`), `fiscal_issuance` (`issued` per RC e MC B2B, `pending` in corso, altrimenti `not_issued`), il tentativo migliore, i duplicati e l'allarme operatore. Il risultato non dipende dall'ordine dei tentativi.
- **Uno scarto (NS) non prevale mai su una RC o una MC di un altro tentativo.** Un NS 00404 su un nuovo invio è `duplicate_of_earlier_attempt` quando un tentativo precedente può essere arrivato allo SdI. Il controllo di unicità dello SdI ignora i file scartati, e un file rifiutato dal provider non è mai arrivato allo SdI. Un duplicato non porta la fattura a `rejected`. Se l'esito del tentativo precedente non è noto, il suo numero compare in `lookup`.
- **`reconciling`** (SEC-06): `unknown` e un `duplicate` del provider (Aruba 0034) impongono un `reconcile()`. Se non trova nulla, il tentativo resta `reconciling` con `operator_alarm`. `nextAction` risponde allora `await_operator`, mai `submit`. L'operatore reinvia gli stessi byte con la stessa chiave, oppure segna il tentativo come fallito.
- L'esito dello SdI è definitivo per un file. Un riscontro dello SdI (per esempio una RC) prevale comunque su un errore lato provider.
- `canSendAgain` consente un nuovo tentativo solo dopo uno scarto o una trasmissione fallita.

## Coda di invio e budget

L'invio non viene mai rifiutato per il budget: entra in coda (API-06, ADR-0007). `compareQueueItems` smaltisce per classe di priorità, poi per scadenza di legge (`transmissionDeadline` di `@openfatture/domain`: TD01 e TD05 entro 12 giorni, TD24 entro il 15 del mese successivo), poi per `Data` più vecchia. `planDrain` limita un'azienda al 20% del budget orario mentre altre aspettano, salvo che il suo documento sia in scadenza. `estimateSend` fa passare la posizione in coda attraverso ogni bucket consumato. Restituisce `at_risk` quando la ricezione attesa, più la tolleranza dell'adapter, supererebbe la scadenza. È l'unico caso in cui l'invio viene rifiutato (`429 sdi_deadline_at_risk`, da non ritentare). Dopo un HTTP 429 di Aruba, `stopBucket` svuota il bucket per un'intera finestra. Le richieste non vengono mai ritentate con backoff.

## Matrice degli ambienti

| Stage | Modalità test | Modalità live |
| --- | --- | --- |
| `prod` | sandbox | `manual`; Aruba produzione con `arubaEnabled` |
| `dev` | sandbox | Aruba DEMO con `arubaDemo` |
| `ci` | nessuno | Aruba DEMO (la suite di contratto) |
| `selfhost` | sandbox | `manual`, `pec` |

`assertEnvironment({ stage, mode, host, flags })` lancia `EnvironmentMatrixError` per ogni altra combinazione, per esempio (prod, live, host DEMO) e (dev, live, host di produzione). Gli host devono corrispondere esattamente alla tabella, in https sulla porta predefinita.

## Il sandbox

Il sandbox usa **lo stesso validatore della modalità live** (`validateInvoiceXml`, con lo schema della data di ricezione) e risponde con codici SdI reali. Sceglie l'esito in quest'ordine:

1. uno scenario `TF` o `TF00000`: il provider rifiuta subito, e nulla arriva allo SdI;
2. il validatore: ciò che lo SdI scarterebbe viene scartato con gli stessi codici. Un errore L0 riporta solo i codici L0, perché lo SdI si ferma lì. Altrimenti vengono riportati tutti i codici L1 e L2, più le verifiche in anagrafe degli identificativi magici. Il 00404 usa il registro dei file accettati dallo SdI simulato;
3. il `test_scenario` dell'invio, poi un codice destinatario magico;
4. altrimenti RC.

| Valore | Dove | Esito |
| --- | --- | --- |
| `RC00000` | codice destinatario | consegnata (RC) |
| `MC00000` | codice destinatario | non consegnata (MC): emessa, nell'area riservata del cliente |
| `NS` + un codice SdI ufficiale, es. `NS00423` | codice destinatario | scartata con quel codice e la descrizione dello SdI |
| `TF00000` | codice destinatario | trasmissione fallita presso il provider |
| `SL00000` | codice destinatario | consegnata dopo 48 ore di orologio sandbox |
| `00305001984` | partita IVA del cliente | NS 00305 |
| `XXXSBX80A01H501Y` | codice fiscale del cliente | NS 00306 (00324 se c'è anche una partita IVA) |
| `UNKNOWN` | codice destinatario | NS 00311 |

- `NS` con un codice che lo SdI non usa (`NS99999`) è un normale codice destinatario. Il sandbox non inventa mai un codice.
- Gli identificativi magici hanno il carattere di controllo corretto, come un numero reale non registrato. Il codice ufficio 198 e il codice nome `SBX` non sono assegnati né dall'AdE né dal generatore di identità sintetiche.
- **In modalità live nessuno di questi valori ha un significato speciale** (`sandboxMeaning('live', …)`). OpenFatture non li rifiuta né li modifica.
- `test_scenario`: `{ "outcome": "RC" | "MC" | "NS" | "TF", "errors": [...], "delay": "PT2H" }`, solo in modalità test (`parseTestScenario`). `errors` contiene da 1 a 200 codici ufficiali, solo con NS. `delay` è una durata ISO 8601 di al massimo `P30D`, non ammessa con TF.
- **Velocità**: `instant` (predefinita) o `realistic`: NS in 1–30 minuti, RC e MC in 5 minuti–6 ore, determinati dal tentativo.
- **Orologio**: uno scostamento per azienda che va solo avanti (`advanceSandboxClock` con `by` o `to`). I ritardi e `SL00000` seguono questo orologio.
- **Ricevute**: B2B `MessaggiFatturaTypes_v1.0`, valide secondo lo schema. `Hash` è lo SHA-256 del file trasmesso, e gli orari sono in Europe/Rome. L'IdSdI è di 12 cifre ricavate da SHA-256 di `invoiceId:attempt`. Le ricevute si chiamano `<file fattura>_RC_001.xml`. Il nome del file fattura viene da una sequenza determinata dal tentativo ed è riservato nel registro della partizione test, mai nella guardia `FNAME#` della modalità live. La `ds:Signature` richiesta dallo schema è un segnaposto (`urn:openfatture:sandbox:unsigned`) che nessun verificatore accetta, e `Note` dichiara che la ricevuta è simulata.
- L'adapter non ha stato. `submit` restituisce gli eventi programmati e registra le chiavi delle fatture accettate nel `SandboxRegistry` del core (partizione test), così un file successivo con lo stesso numero riceve un vero 00404. Reinviare lo stesso tentativo dà la stessa risposta. L'adapter rifiuta di funzionare fuori dalla modalità test.

`catalogue/sandbox.json` raccoglie tutto questo in IT e EN per la documentazione (PR-60) e per `GET /v1/meta/sandbox` (PR-35). Si rigenera con `npm run catalogue:gen -w @openfatture/providers`; un test fallisce se non è aggiornato.

## Fonti

- Codici e descrizioni: Elenco controlli 2.1 (https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf), in `@openfatture/fatturapa` `sdi-codes.ts`.
- Ricevute: MessaggiFatturaTypes v1.0 (incluso in `@openfatture/fatturapa`), specifiche SdI 1.8.5 All. B-1 (nomi delle ricevute).
- Limiti e host Aruba: https://fatturazioneelettronica.aruba.it/apidoc/v2/docs_EN.html [R:aruba-api §3, §5].
