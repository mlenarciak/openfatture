# @openfatture/providers

[English](README.md)

Il contratto dei provider (SPI), il modello dei tentativi di trasmissione, il budget delle chiamate e la coda di invio, la matrice degli ambienti e l'adattatore **sandbox**: il simulatore dello SdI integrato, usato dalla modalità test in ogni ambiente (PR-22). È una libreria. Il core (PR-35) salva i record che restituisce ed esegue i worker.

Nessun modulo apre connessioni di rete.

## Moduli

| Modulo | Cosa fa |
| --- | --- |
| `contract.ts` | Il contratto che ogni adattatore implementa (piano §4.2.1): `prepare` (riscrive solo `DatiTrasmissione`), `submit` (`accepted`, `validated`, `duplicate`, `rejected` (un rifiuto del provider prima dello SdI, non uno scarto), `deferred`, `unknown`), `reconcile`, `poll`. Le capacità dichiarate, con la **tolleranza di latenza** confrontata con il rule pack (`assertLatencyAllowance`, FISC-10). I `ProviderEvent` con chiavi di deduplica stabili, gli `SdiError` strutturati, il `ProviderContext` fornito dal core, `ArchivePort` e `assertSubmitOptions`. La chiave di idempotenza è `invoiceId:attempt`. |
| `attempts.ts` | Il record del tentativo `TX#<inv>#<n>` e le sue transizioni, funzioni pure. `deriveTransmission` ricava lo stato della fattura dal **tentativo migliore**, con `fiscal_issuance`, la classificazione del duplicato NS 00404 e la regola `reconciling`. `canSendAgain` dice se può partire un nuovo tentativo. |
| `budget.ts` | Token bucket (a finestra mobile, e per giorno o anno solare in Europe/Rome), i bucket Aruba della D-07, lo stop dopo un 429 del provider, l'ordine di smaltimento, l'equità tra aziende e la stima `scheduled_for` alla base di `429 sdi_deadline_at_risk`. |
| `env-matrix.ts` | Il controllo (stage, modalità, host) (SEC-07), con la tabella tipizzata degli host Aruba. |
| `sandbox/` | Codici destinatario e identificativi magici, `test_scenario`, l'orologio della sandbox, ricevute valide secondo lo schema con identificativi deterministici, l'adattatore e `sandboxReference()` (esportato in `catalogue/sandbox.json`). |

## Uso

Il core gestisce un tentativo così (salvataggio, coda e orologio sono compito del core):

```ts
import { applyEvent, applySubmitOutcome, deriveTransmission, idempotencyKey, newAttempt, sandboxProvider, type TransmissionAttempt } from '@openfatture/providers';

const ctx = { mode: 'test', clock: () => new Date(), artifacts, sandbox: { company: 'cmp_01J…', registry } } as const;
const file = await sandboxProvider.prepare({ invoice_id, attempt: 1, canonical }, ctx);
const prepared = await artifacts.put(file.bytes, 'application/xml');
const submission = { invoice_id, attempt: 1, idempotency_key: idempotencyKey(invoice_id, 1), prepared, file_name: file.file_name };

let attempt: TransmissionAttempt = { ...newAttempt({ invoice_id, number: 1, adapter: 'sandbox', now: new Date() }), prepared };
const outcome = await sandboxProvider.submit(submission, {}, ctx);
attempt = applySubmitOutcome(attempt, outcome, new Date());
// Ogni evento si applica quando l'orologio (della sandbox) raggiunge il suo occurred_at.
for (const event of outcome.kind === 'accepted' ? outcome.events ?? [] : []) attempt = applyEvent(attempt, event);

deriveTransmission([attempt]); // { status: 'delivered', fiscal_issuance: 'issued', … }
```

## Tentativi e stato derivato

- Ogni `send` crea un tentativo. Il core applica l'esito di `submit()` con `applySubmitOutcome`, ogni evento con `applyEvent` quando l'orologio raggiunge il suo `occurred_at`, una riconciliazione con `applyReconcile` e una scelta dell'operatore con `applyOperatorDecision`. `nextAction(attempt, now)` dice al worker cosa fare: `submit`, `wait` (fino a `retry_at`), `reconcile`, `await_operator`, `await_events` o `none`.
- Ogni evento indica il proprio file. `applyEvent` rifiuta con `AttemptEventMismatchError` un evento che non indica un file o che appartiene a un altro (adattatore, nome file, IdSdI, nome della ricevuta). Una ricevuta con un `Hash` diverso da quello del file preparato viene conservata ma segnalata (`hash_mismatch`, con l'allarme operatore finché l'operatore non la prende in carico, §3.7). Il controllo non si applica a un provider che firma il file (`provider_signs`): le sue ricevute riportano l'hash del `.p7m` firmato.
- `deriveTransmission(attempts)` restituisce:
  - `status`: `submitting` (con `phase` `queued`, `in_flight` o `reconciling`), `submitted`, `delivered`, `not_delivered`, `rejected` o `transmission_failed`;
  - `fiscal_issuance`: `issued` per RC e MC B2B, `pending` mentre è in corso, altrimenti `not_issued`;
  - il tentativo migliore, i duplicati, i tentativi da verificare, l'allarme operatore, e gli `errors` dello SdI o gli `issues` del provider.

  Il risultato non dipende dall'ordine dei tentativi.
- **Uno scarto (NS) non prevale mai su una RC o una MC di un altro tentativo.** Un NS 00404 su un nuovo invio è `duplicate_of_earlier_attempt` quando un tentativo precedente può essere arrivato allo SdI. Il controllo di unicità dello SdI ignora i file scartati, e un file rifiutato subito dal provider non è mai arrivato allo SdI. Un duplicato non porta la fattura a `rejected`.
- **Quando nessun tentativo precedente risulta presso lo SdI**, ogni tentativo precedente fallito che può essere l'originale compare in `lookup`, per una sola riconciliazione ciascuno. Se nessuno viene trovato, l'allarme operatore resta acceso. L'operatore importa allora la ricevuta dell'originale, che `applyEvent` accetta su un tentativo fallito, oppure qualifica il 00404 come un normale scarto (`dismiss_duplicate`). `operatorChoices(attempts)` elenca le decisioni che la console offre in ogni momento; `applyOperatorDecision`, ricevuti i tentativi della fattura, accetta solo quelle. Un NS 00404 sul tentativo 1 è un normale scarto: il codice dice all'utente che il numero è già presso lo SdI.
- **`reconciling`** (SEC-06): `unknown` e un `duplicate` del provider (Aruba 0034) impongono un `reconcile()`. Una corrispondenza certa riprende il tentativo, con il nome file assegnato dal provider. Una corrispondenza probabile aspetta l'operatore (`confirm_candidate`, `reject_candidate`). Se non trova nulla, il tentativo resta `reconciling` con l'allarme operatore acceso e non viene mai reinviato in automatico. L'operatore reinvia gli stessi byte con la stessa chiave, oppure segna il tentativo come fallito.
- I rinvii che l'attesa non risolve (`binding_inactive`, `storage_full`, `quota_exhausted`) accendono l'allarme operatore e aspettano l'operatore (`resume`). Un'interruzione del provider o dell'autenticazione senza `retry_after` attende 15 minuti (`DEFAULT_OUTAGE_WAIT_MS`).
- L'esito dello SdI è definitivo per un file. I cambi di stato successivi vengono ignorati, ma le notifiche che non cambiano lo stato vengono conservate. Un riscontro dello SdI (per esempio una RC) prevale comunque su un errore lato provider. Un errore che il provider segnala dopo aver accettato il file (`provider_failed`, "Errore elaborazione" di Aruba) può essere arrivato allo SdI.
- `canSendAgain(attempts, { mode, test_scenario })` restituisce `{ ok: true }` dopo uno scarto o una trasmissione fallita. Altrimenti restituisce un motivo: `open_attempt`, `awaiting_operator` o `already_issued`. In modalità test una fattura emessa si può inviare di nuovo con un `test_scenario`, per provare un nuovo invio (il "reinvio con test_scenario NS 00404" della guida rapida). Lo SdI simulato risponde allora 00404, qualunque cosa chieda lo scenario, salvo uno scenario TF, che il provider rifiuta prima dello SdI.
- Solo B2B. Gli esiti PA (EC01, EC02, DT, AT, e l'emissione `contested`) arrivano con la v1.1.

## Coda di invio e budget

- **L'invio non viene mai rifiutato per il budget: entra in coda** (API-06, ADR-0007).
- **Ordine di smaltimento** (`queueOrder(today)`): prima la classe di priorità, poi la scadenza di legge (`transmissionDeadline` di `@openfatture/domain`: TD01 e TD05 entro 12 giorni, TD24 entro il 15 del mese successivo), poi la `Data` più vecchia.
  - Prima le scadenze da oggi in poi, dalla più vicina. La tolleranza dell'adattatore è un caso peggiore per gli avvisi (`late`, `at_risk`), non un motivo per inviare una fattura che scade oggi dopo una che scade più tardi.
  - Poi quelle già passate, che quindi non scavalcano la coda.
  - Per ultimi i documenti senza scadenza. Una priorità non valida finisce in fondo invece di bloccare la coda.
- **Reinvio dopo uno scarto:** se il file scartato era stato inviato in tempo, la scadenza è la più lontana tra quella di legge e i 5 giorni dallo scarto ammessi dalla circolare 13/E/2018 (`rejected: { sent_on, rejected_on }`).
- **Autofatture** (TD17, TD18, TD19): ricevono una scadenza con la PR-49, che le introduce.
- **Equità** (`planDrain`), in tre passaggi, con un costo lineare nella coda dopo l'ordinamento:
  1. Prima i documenti in scadenza entro `due_by`, giorno per giorno. Nello stesso giorno le aziende si alternano, a partire da quella servita meno in quest'ora, così ciò che scade oggi non aspetta mai ciò che scade dopo.
  2. Poi, classe per classe, un'azienda che ha raggiunto il 20% del budget orario aspetta mentre un'altra azienda della stessa classe è in attesa; la classe usa ciò che resta prima della classe successiva.
  3. Il budget che nessun altro può usare subito non resta inutilizzato.
- **La stima** (`estimateSend`) trova il posto del documento nello smaltimento (`planDrain` con le opzioni `drain` del worker; altrimenti l'ordine di smaltimento) e calcola quando tutti i bucket consumati da un invio avranno insieme gettoni sufficienti. Restituisce `scheduled_for` e `expected_by`, cioè `scheduled_for` più la tolleranza dell'adattatore.
  - `at_risk` vale `true` quando un invio che oggi può essere in tempo supererebbe la scadenza di legge alla data `expected_by`. È l'unico caso in cui l'invio viene rifiutato (`429 sdi_deadline_at_risk`, da non ritentare).
  - Un invio che non può più essere in tempo viene accettato con `late`, perché la coda non può peggiorarlo.
- **429 del provider:** dopo un HTTP 429 di Aruba, `stopBucket` svuota il bucket per un'intera finestra. Le richieste non vengono mai ritentate con backoff.
- **Robustezza:** i bucket rifiutano un limite inferiore a 1, e un record danneggiato non ha gettoni. Uno stato scritto da un orologio in anticipo non li blocca, e un periodo di calendario non torna mai indietro. Un budget che non è un numero non smaltisce nulla.
- **Ipotesi dove Aruba non è chiara** (la lettura più prudente):
  - 50 MB di download al giorno, in megabyte decimali;
  - la quota annua segue l'anno solare (Q-1).

## Matrice degli ambienti

| Stage | Modalità test | Modalità live |
| --- | --- | --- |
| `prod` | sandbox | `manual`; Aruba produzione con `arubaEnabled` |
| `dev` | sandbox | Aruba DEMO con `arubaDemo` |
| `ci` | nessuno | Aruba DEMO (la suite di contratto) |
| `selfhost` | sandbox | `manual`, `pec` |

- **`assertEnvironment`:** `assertEnvironment({ stage, mode, host, flags })` lancia `EnvironmentMatrixError` per ogni altra combinazione, per esempio (prod, live, host DEMO) o (dev, live, host di produzione). Rifiuta anche uno stage o una modalità sconosciuti (`unknown_environment`), e considera solo i flag che sono proprietà proprie dell'oggetto.
- **Destinazioni ammesse:** una destinazione deve essere un semplice `https://host/percorso` sulla porta predefinita, senza credenziali e senza nulla che solo un parser URL permissivo accetterebbe. Gli host devono corrispondere esattamente alla tabella.
- **Gli errori** riportano solo il nome dell'host, mai la destinazione completa.
- **`assertArubaEndpoints`** verifica insieme gli endpoint auth e ws di un client, ciascuno nel proprio ruolo.
- **Creazione del client:** si crea da `ARUBA_HOSTS`, mai dalla stringa verificata.
- **`assertSubmitOptions(mode, host, options)`** rifiuta un `test_scenario` fuori dalla modalità test e qualsiasi prova a vuoto (dry run) verso Aruba produzione. Nessun caricamento sintetico arriva mai in produzione.

## La sandbox

La sandbox usa **lo stesso validatore della modalità live** (`validateInvoiceXml`, con lo schema della data di ricezione) e risponde con codici SdI reali. Sceglie l'esito in quest'ordine:

1. un `test_scenario` con esito TF, o `TF00000` in un invio senza `test_scenario`: il provider rifiuta subito, e nulla arriva allo SdI;
2. il validatore: ciò che lo SdI scarterebbe viene scartato con gli stessi codici, qualunque sia lo scenario. Un errore L0 riporta solo i codici L0, perché lo SdI si ferma lì. Altrimenti vengono riportati tutti i codici L1 e L2, più le verifiche in anagrafe degli identificativi magici. Il 00404 usa la memoria dello SdI simulato sui file dell'azienda (per anno, o per data completa quando il nuovo file ha Art73; un TD04 solo rispetto a un TD04);
3. il `test_scenario` dell'invio, poi un codice destinatario magico;
4. altrimenti l'instradamento dello SdI [Allegato A 1.10 §1.5.5]: `0000000` senza PEC dà MC (la fattura è nell'area riservata del cliente, come per la maggior parte dei consumatori in produzione), ogni altro codice dà RC.

| Valore | Campo | Esito |
| --- | --- | --- |
| `RC00000` | `customer.delivery.recipient_code` | consegnata (RC) |
| `MC00000` | `customer.delivery.recipient_code` | non consegnata (MC): emessa, nell'area riservata del cliente |
| `NS` + un codice SdI ufficiale, es. `NS00423` | `customer.delivery.recipient_code` | scartata con quel codice e la descrizione dello SdI |
| `TF00000` | `customer.delivery.recipient_code` | trasmissione fallita presso il provider, a ogni invio senza `test_scenario` |
| `SL00000` | `customer.delivery.recipient_code` | consegnata dopo 48 ore sull'orologio della sandbox |
| `UNKNOWN` | `customer.delivery.recipient_code` | NS 00311 |
| `00305001984` | `customer.vat_number` | NS 00305 |
| `XXXSBX80A01H501Y` | `customer.tax_code` | NS 00306 (00324 se c'è anche una partita IVA italiana) |

- I codici destinatario valgono per i clienti che ne hanno uno (`it_business`, `it_entity`). Un consumatore (`it_individual`) non ne ha: la sandbox dà MC, come lo SdI, e un `test_scenario` sceglie qualsiasi altro esito. `catalogue/sandbox.json` indica per ogni valore i tipi di cliente a cui si applica.
- Un valore che somiglia a un codice magico ma non lo è (`NS99999`, `RC00001`) è un normale codice destinatario, e la sandbox lo consegna. `sandboxMeaning` lo indica come `look_alike`, così l'API può avvisare. La sandbox non inventa mai un codice SdI.
- Gli identificativi magici hanno il carattere di controllo corretto, come un numero reale non registrato. Nessun cognome reale produce il codice cognome `XXX`. Il codice nome `SBX` e il codice ufficio 198 li distinguono dai valori del generatore di identità sintetiche.
- **In modalità live nessuno di questi valori ha un significato speciale** (`sandboxMeaning('live', …)`). OpenFatture non li rifiuta né li modifica. `looksLikeSandboxValue` permette all'API di aggiungere un avviso.
- **`test_scenario`**: `{ "outcome": "RC" | "MC" | "NS" | "TF", "errors": [...], "delay": "PT2H" }`, accettato solo in modalità test (`parseTestScenario`).
  - `errors` contiene da 1 a 200 codici ufficiali ed è ammesso solo con NS.
  - `delay` è una durata ISO 8601 di al massimo `P30D`, non ammessa con TF.
  - Un rifiuto riporta codici stabili (`test_scenario.delay_too_long`, …) con puntatori JSON, parametri e messaggi in italiano e in inglese. L'API risponde 422 con questi codici. `assertSubmitOptions` usa lo stesso codice, `test_scenario.not_allowed_in_live`.
- **Velocità**: `instant` (predefinita) o `realistic`. Con `realistic` uno scarto (NS) arriva da 1 a 30 minuti dopo l'invio, una consegna (RC) o una mancata consegna (MC) da 5 minuti a 6 ore dopo. Il ritardo è sempre uguale per la stessa fattura.
- **Orologio**: uno scostamento per azienda che va solo avanti, al massimo di 10 anni (`advanceSandboxClock` con una durata ISO 8601 `by` in settimane, giorni, ore, minuti o secondi, o un istante RFC 3339 `to` con una data reale; altrimenti `SandboxClockError`). I ritardi e `SL00000` seguono questo orologio. Il core scrive un nuovo scostamento solo se non è minore di quello salvato.
- **Ricevute**: B2B `MessaggiFatturaTypes_v1.0`, valide secondo lo schema.
  - `Hash` è lo SHA-256 del file trasmesso, e gli orari sono in Europe/Rome.
  - L'IdSdI è di 12 cifre ricavate da SHA-256 di `invoiceId:attempt`.
  - Le ricevute si chiamano `<file fattura>_RC_001.xml`.
  - `Descrizione` riporta la descrizione dello SdI, il dettaglio e il percorso FatturaPA, mai un valore del file. `Suggerimento` è il suggerimento in italiano.
  - La `ds:Signature` richiesta dallo schema è un segnaposto (`urn:openfatture:sandbox:unsigned`) che nessun verificatore accetta. `Note` dichiara, in italiano e in inglese, che la ricevuta è simulata. `isSandboxReceipt` riconosce il metodo o la nota, così l'importazione delle ricevute live la rifiuta; una ricevuta live deve anche avere una firma valida dello SdI (PR-23).
- **Errori** strutturati (`SdiError`): codice, descrizione dello SdI, sintesi in italiano e in inglese, dettaglio, percorso FatturaPA, suggerimento in italiano e in inglese, e `origin`. `origin` dice se l'errore viene dai controlli dello SdI o da un esito simulato, nel qual caso il file in sé potrebbe essere valido. La sandbox non conosce i puntatori del render: il core ricava il campo della fattura da `fatturapa_path`.
- **Assenza di stato e determinismo**: l'adattatore non ha stato. `submit` restituisce gli eventi programmati e tiene la memoria dello SdI simulato nel `SandboxRegistry` per azienda del core. Lo SdI decide un file alla volta: un file accettato viene registrato con il metodo `record`, atomico e versionato, così di due file concorrenti con lo stesso numero il secondo a essere registrato riceve 00404. La prima risposta a un tentativo viene conservata, così reinviarlo dà la stessa risposta, byte della ricevuta compresi.
- **Nomi file**: il nome del file fattura viene da una sequenza determinata dal tentativo. La sandbox non scrive mai una guardia `FNAME#` e non genera mai da sé il 00002 (`NS00002` lo simula comunque). Il core tiene IdSdI e nomi file della sandbox fuori dalle tabelle globali `SDIID#` e `PREF#`.
- **Isolamento**: l'adattatore rifiuta di funzionare fuori dalla modalità test, con una porta di rete o una guardia dei nomi file nel contesto, o su un file senza il marcatore della modalità test (SEC-02). Un lotto è una trasmissione fallita (`sandbox_batch_not_supported`).
- **Dati di riferimento**: `catalogue/sandbox.json` raccoglie, in italiano e in inglese, i dati per la documentazione (PR-60) e per `GET /v1/meta/sandbox` (PR-35): i valori magici con i loro campi API e tipi di cliente, l'ordine di scelta, i campi e i codici di rifiuto di `test_scenario`, le velocità, l'orologio, le origini degli errori, gli errori del provider simulati dalla sandbox, le convenzioni delle ricevute, e ogni codice SdI con descrizione ufficiale, sintesi, suggerimento, fonte e il valore della sandbox che lo riproduce. Si rigenera con `npm run catalogue:gen -w @openfatture/providers`; un test fallisce se non è aggiornato.

## Non ancora qui

- Salvataggio, worker del provider, scheduler, `send`, gli strumenti di test (qualsiasi notifica, fatture ricevute di esempio, avanzamento dell'orologio, azzeramento) e `GET /v1/meta/sandbox`: PR-35.
- Gli adattatori `manual` (PR-43), `aruba` (PR-27, con l'elenco degli host ammessi nella porta `http`) e `pec` (PR-56).
- Le fatture alla PA e i loro esiti: v1.1.

## Fonti

- Codici e descrizioni: [Elenco controlli 2.1](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf) e [Allegato A 1.10](https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_) (instradamento, §1.5.5), in `@openfatture/fatturapa` `sdi-codes.ts`.
- Ricevute: MessaggiFatturaTypes v1.0 (incluso in `@openfatture/fatturapa`), specifiche SdI 1.8.5 All. B-1 (nomi delle ricevute).
- Reinvio dopo uno scarto: [circolare AdE 13/E/2018](https://www.agenziaentrate.gov.it/portale/documents/20143/297470/Circolare+n+13+del+02+luglio+2018_Circolare_13_02072018.pdf/da0b0db7-64eb-ac7b-c925-4fdbc776279d), domanda 1.6.
- Limiti e host Aruba: [documentazione API di Aruba](https://fatturazioneelettronica.aruba.it/apidoc/v2/docs_EN.html) [R:aruba-api §3, §5].
