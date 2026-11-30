# @openfatture/domain

[English](README.md)

Il vocabolario fiscale di OpenFatture: TypeScript puro senza I/O, utilizzabile nel browser e in Node. Questa pagina descrive il nucleo di dominio (PR-03), i soggetti, le forme giuridiche, i profili fiscali, i preset per sviluppatori e il sanitizzatore (PR-08), e il motore delle fatture, i rule pack e il registro delle incertezze (PR-09). Le funzioni di fattura precedenti, basate sui centesimi, ora si trovano in `src/legacy.ts`. Servono ancora l'attuale `/api` e la demo, sono riesportate invariate dalla radice del pacchetto e sono marcate `@deprecated`.

## Liste di codici (`src/codes`)

TipoDocumento, Natura, RegimeFiscale, TipoCassa, TipoRitenuta, CausalePagamento, ModalitaPagamento, CondizioniPagamento, EsigibilitaIVA, SocioUnico, StatoLiquidazione e i valori di `TipoDato` di AltriDatiGestionali che hanno un significato normativo. Ogni lista offre:

- `xxxAllCodes`: tutti i codici noti, compresi quelli dismessi, per leggere i documenti esistenti;
- `xxxCodes` e `xxxSchema` (un enum Zod): i codici che qualunque emittente può usare senza altro contesto. Escludono i codici dismessi e quelli soggetti a una data di decorrenza o riservati a un tipo di emittente (RF21);
- `xxxList`: le voci con etichette IT/EN, la documentazione XSD testuale e i campi `status`, `retired`, `available_from` e `restricted_to`;
- `codeLists`: tutte le liste per id, per `GET /v1/meta/codes/{list}`.

AltriDatiGestionali non ha `xxxSchema`: nella XSD `TipoDato` è un testo libero (`String10Type`), quindi la lista documenta i valori che hanno un significato normativo, e gli altri valori restano validi.

`issuableCodes(list, context)` e `issuableCodeSchema(list, context)` ricevono un `IssueContext`: `reception_date` (la data prevista di ricezione da parte di SdI, validata), `third_sector_entity` (predefinito `false`) e `max_xsd_version` (la versione XSD più recente che l'adapter di destinazione emette). Gli schemi riportano come messaggio `code_retired`, `code_not_issuable` o `invalid_code`; `findCode` fornisce l'errore SdI e il motivo di un codice dismesso.

Regole di prodotto incluse nei dati:

- I codici Natura generici N2, N3 e N6 sono dismessi. SdI li scarta con l'errore 00445.
- La CausalePagamento `Z` è dismessa (dal 2021 si usa `ZO`). Le descrizioni delle CausalePagamento sono marcate `label_confidence: 'U'`.
- RF21 proviene dalla XSD 1.2.4. Non è in `regimeFiscaleCodes` né in `regimeFiscaleSchema`. Si può emettere solo con un contesto in cui SdI riceve il documento dall'11 gennaio 2027 in poi, l'emittente è un ente del Terzo settore e l'adapter emette la XSD 1.2.4 o successiva. Non è mai il regime forfettario, che è RF19.

I file sono **generati**. Non vanno modificati a mano: si modifica `scripts/code-lists.source.ts`, poi si esegue `npm run codes:gen`. Il generatore confronta lo sha256 di `docs/references/fatturapa/Schema_VFPR12_v1.2.3.xsd` con `sources.json`. Si ferma se un valore della XSD non ha etichette, o se un'etichetta appartiene a un codice sconosciuto. `npm run codes:check` e i test unitari falliscono se i file committati non corrispondono più alla XSD.

## Importi (`src/money.ts`)

Solo stringhe decimali. I numeri JSON sono rifiutati con `invalid_decimal`. I formati accettati:

| Tipo | Formato | Scala interna |
| --- | --- | --- |
| `amount` (importo) | `^-?\d{1,11}\.\d{2}$` | 1e2 |
| `unit_price` (prezzo unitario) | `^-?\d{1,11}(\.\d{1,8})?$` | 1e8 |
| `quantity` (quantità) | `^\d{1,12}(\.\d{1,8})?$` | 1e8 |
| `percentage` (percentuale) | `^\d{1,3}\.\d{2}$`, al massimo `100.00` | 1e2 |

- **Forma canonica.** `canonicalizeDecimal` toglie gli zeri iniziali e lo zero negativo, e mantiene almeno due decimali senza zeri finali oltre il secondo. Quindi `"1500"`, `"1500.0"` e `"1500.00"` diventano tutti `"1500.00"`.
- **Calcoli.** Tutti i calcoli usano BigInt. `rescale`, `roundToAmount` e `applyPercentage` arrotondano al centesimo con la regola del mezzo lontano dallo zero: 0,005 diventa 0,01 e −0,005 diventa −0,01.
- **Validazione.** `parseDecimal` è il parser rigoroso dei valori in ingresso all'API. I motivi di errore sono `not_a_string`, `pattern`, `too_many_decimals` e `out_of_range`. `isValidDecimal` accetta ogni forma valida. `isDecimal` è vero solo per la forma canonica, quindi per l'impronta si usa sempre `canonicalizeDecimal(valore)`.
- **Visualizzazione e inserimento.** `formatDecimal` e `formatEuro` mostrano i valori (`1.500,00` in italiano, `1,500.00` in inglese). `parseLocalizedDecimal` è il parser tollerante per la web app, e rilegge ciò che scrive `formatEuro`, compresi i valori negativi. Non arrotonda mai: troppi decimali sono un errore. Le regole sui separatori, per l'italiano (in inglese `.` e `,` si scambiano):
  - gli spazi e un solo `€` o `EUR` prima o dopo il segno, oppure in fondo, vengono ignorati;
  - il separatore delle migliaia richiede un primo gruppo di 1–3 cifre che non inizia con `0`, poi gruppi di tre. Quindi `0.500` vale sempre 0,5, e `0.500,00` è un errore;
  - con la virgola decimale, i punti possono solo raggruppare la parte intera (`1.500,25`);
  - senza virgola, due o più gruppi sono migliaia (`1.234.567`), e ogni altro punto singolo è un separatore decimale (`1.5`, `1500.25`);
  - un gruppo singolo come `1.500` vale 1500 per importi e percentuali. Per prezzi unitari e quantità, che possono avere tre decimali, è `ambiguous`: il risultato contiene le due letture in `candidates` (`1500.00` e `1.50`), così l'editor può chiedere all'utente;
  - un testo più lungo di 64 caratteri è `too_long`.

## Identificativi (`src/identifiers.ts`)

I controlli sono solo sintattici: l'esistenza in Anagrafe Tributaria la verifica SdI (errori 00305 e 00306).

- **Partita IVA e codice fiscale numerico a 11 cifre:** la cifra di controllo.
- **Codice fiscale a 16 caratteri:** il carattere di controllo, con l'omocodia. Il risultato decodifica sesso, data di nascita e codice Belfiore.
- **IBAN:** il mod-97, più il CIN per gli IBAN IT e SM.
- **CAP e provincia:** il CAP e il formato della provincia sono bloccanti. L'elenco delle province è solo indicativo.

Il segnaposto `00000000000`, che ha una cifra di controllo corretta (matricola `0000000`, mai assegnata), è rifiutato con il motivo `placeholder`.

`createSyntheticIdentifiers(seed)` genera valori deterministici e con controllo corretto per i fixture e le sandbox degli sviluppatori. Ogni valore porta un marcatore sintetico:

- i codici fiscali delle persone iniziano con `XXX`, che nessun cognome reale produce;
- la Partita IVA e il codice fiscale numerico a 11 cifre usano il codice ufficio `199` (`SYNTHETIC_PIVA_OFFICE`). L'AdE assegna solo 001–100, 120, 121, 888 e 999, quindi un numero sintetico non può essere uno registrato. `isSyntheticPartitaIva` verifica il marcatore.

Le identità sintetiche restano comunque in modalità test.

## Date civili (`src/civil-date.ts`)

Le date fiscali sono `AAAA-MM-GG` nel fuso Europe/Rome. Si usa `todayInRome(now)`, mai `new Date().toISOString().slice(0, 10)`: la data UTC è ancora "ieri" tra le 00:00 e l'01:00 ora italiana (le 02:00 in estate). `addDays`, `addMonths` e `daysBetween` fanno aritmetica di calendario, indipendente dal fuso orario della macchina.

## Soggetti (`src/parties.ts`)

`partySchema` è un'unione Zod su `type`, per i clienti e le altre controparti:

| `type` | Identità | Recapito | Valore predefinito di `is_withholding_agent` |
| --- | --- | --- | --- |
| `it_business` | `name`, `vat_number` (cifra di controllo, senza prefisso `IT`), `tax_code` facoltativo | esattamente uno tra `{ recipient_code }` (7 caratteri), `{ pec }` e `{ none: true }` (predefinito, `0000000`) | `true` |
| `it_entity` | `name`, `tax_code` numerico a 11 cifre, nessuna Partita IVA (condominio, associazione, altro ente) | come sopra | `true` |
| `it_individual` | `first_name`, `last_name`, `tax_code` a 16 caratteri | `0000000`; `courtesy_copy` è `true` per impostazione predefinita | `false` (nessun campo) |
| `foreign_business` | `name`, `country` (diverso da `IT`), `tax_id` (al massimo 28 caratteri; una partita IVA UE senza il prefisso del paese) | `XXXXXXX` | `false` (nessun campo) |
| `foreign_individual` | `first_name`, `last_name`, `country`, `tax_id` **facoltativo** | `XXXXXXX` | `false` (nessun campo) |
| `public_administration` | `name`, `tax_code` dell'ente, `office_code` di 6 caratteri, `cig` e `cup` facoltativi | ufficio IPA | `true` |

- `isWithholdingAgent(party)` restituisce il valore del soggetto, altrimenti `WITHHOLDING_AGENT_DEFAULTS[type]`. Si può impostare a `false`, per esempio per un cliente forfettario, che non opera ritenute.
- Un consumatore estero senza `tax_id` è valido. La derivazione usa al suo posto il `foreign_consumer_placeholder` dell'azienda e mostra un avviso (U-22). Il `tax_id` va in IdCodice; il CodiceFiscale del consumatore lo ripete solo se rientra in `CodiceFiscaleType` (`[A-Z0-9]{11,16}`), come indica `foreignConsumerCodiceFiscale(valore)`. Il segnaposto stesso deve rientrarvi.
- Ogni soggetto, tranne la pubblica amministrazione, può avere una `email` e l'indicatore `courtesy_copy`. `courtesyCopyEnabled(party)` restituisce l'indicatore, altrimenti `true` quando lo SdI non può raggiungere un canale del cliente (`{ none: true }`, un privato, un soggetto estero).
- Gli identificativi sono normalizzati (senza spazi, in maiuscolo) e non vengono mai accorciati. Il codice destinatario `0000000` o `XXXXXXX` è rifiutato: si usa `{ none: true }` oppure un soggetto estero. Una partita IVA UE che ripete il prefisso del paese (`DE123…` per il paese DE) è rifiutata con motivo `country_prefix`.
- Una PEC deve rientrare in `EmailType` dell'XSD (lettere ASCII, cifre e i simboli ammessi, senza punti doppi o finali, al massimo 256 caratteri); una casella del Sistema di Interscambio (`sdiXX@pec.fatturapa.it`, comunque scritta) è rifiutata (00330). Un'email di contatto rientra in `EmailContattiType` (da 7 a 256 caratteri).
- Ogni campo segnala il proprio problema con il suo puntatore: una PEC errata dà `invalid_pec` su `/delivery/pec`, e `invalid_delivery` vale solo per nessun canale o per più canali.
- I campi di testo accettano qualunque carattere Unicode, ma devono rientrare nel loro elemento FatturaPA **dopo** il sanitizzatore: un nome si confronta con Denominazione (80 caratteri), Nome e Cognome (60), Indirizzo e Comune (60), NumeroCivico (8). Un testo che perderebbe lettere senza equivalente latino (cirillico, greco, cinese) è rifiutato con `text_unmappable`: va scritto in caratteri latini. Lo schema conserva il testo come è stato scritto; `sanitizeParty(party)` restituisce il soggetto proiettato e il resoconto delle modifiche, con puntatori come `/address/street`.
- `italianAddressSchema` e `foreignAddressSchema` sono le forme degli indirizzi. I nomi `Address` e `Company` restano alle esportazioni precedenti.
- Ogni oggetto è rigoroso: una chiave sconosciuta come `vatNumber` è un errore.

## Forme giuridiche (`src/legal-forms.ts`)

`legalFormList` descrive le undici forme giuridiche con etichette IT/EN e quattro indicatori: `natural_person`, `registro_imprese` (REA e PEC obbligatori), `professional_allowed` (ritenuta e cassa ammesse) e `professional_only`. Le forme iscritte al Registro delle Imprese sono SRL, SRLS, SPA, SAPA, SNC, SAS e cooperativa. Uno studio associato è professionale e non ha REA; un'associazione o un altro ente non ha l'obbligo del REA.

## Profilo fiscale dell'azienda (`src/profile.ts`)

Il profilo ha due livelli (UX-01):

- **dati per la fattura** (`invoiceCriticalProfileSchema`, campi in `INVOICE_CRITICAL_FIELDS`): segmento, forma giuridica, regime, `activity_kind` (`professional` o `business`), identità, sede, REA, contatti, conti bancari, previdenza, le impostazioni `forfettario` oppure `ordinario`, e `health_professional` (U-18: decide se lo SdI si può usare per i pazienti privati). L'onboarding raccoglie solo questi, e pone la domanda sull'attività sanitaria nella schermata 2 quando `healthQuestionPending(profile)` (una cassa sanitaria senza risposta);
- **dati per il cruscotto** (`cockpit`, campi in `COCKPIT_FIELDS`): codici ATECO e coefficiente, data di inizio e aliquota di avvio (`5.00`, `15.00` o `unknown`) con la relativa attestazione, aliquota della Gestione separata oppure aliquota della cassa, soggetti collegati, requisiti, incassi dell'anno, fornitori esteri e VIES. `pendingCockpitCards(profile)` elenca le schede del cruscotto ancora da completare.

`companyFiscalProfileSchema` valida entrambi i livelli, come vengono salvati. **Le API leggono le richieste con `companyFiscalProfileRequestSchema`**: lì l'attestazione di avvio contiene solo le risposte (`answers`), e il gestore salva `attestStartupConditions(answers, { attested_by, attested_at, rules_version })` con l'utente della sessione e il pacchetto di regole attivo, così un client non può mai attestare per un altro né retrodatare. Tutti gli schemi applicano i vincoli di segmento di `profileIssues(profile)`, e il codice di ogni problema è il messaggio della issue Zod:

- forfettario ⇒ RF19 e persona fisica; ordinario ⇒ persona fisica; società ⇒ qualunque altra forma giuridica;
- RF02 è riconosciuto e rifiutato con `regime.rf02.not_supported`. Gli altri regimi danno `regime.not_supported`, e RF21 non è accettato;
- REA e PEC sono obbligatori solo per le forme iscritte al Registro delle Imprese;
- uno studio associato è professionale: ritenuta e blocco cassa sono ammessi. La ritenuta predefinita del profilo, il blocco cassa e la rivalsa INPS del 4% sono rifiutati per le imprese, in entrambi i regimi (la ritenuta sulle provvigioni degli agenti, art. 25-bis DPR 600/1973, si gestisce sulla singola fattura);
- la ritenuta di una persona fisica è RT01, mai RT02 (uno studio associato può usare entrambe);
- il tipo di cassa segue la gestione previdenziale: TC22 per la Gestione separata (la rivalsa INPS del 4%, esattamente `4.00`), oppure la cassa di iscrizione. La rivalsa INPS del forfettario richiede la Gestione separata;
- l'aliquota di avvio del 5% è rifiutata se una delle condizioni attestate ha risposta negativa;
- persone fisiche e studi associati indicano la gestione previdenziale (`unknown` è ammesso); con almeno un conto bancario, esattamente uno deve essere indicato come predefinito.

Le impostazioni [U] non hanno valori predefiniti nascosti:

- `forfettarioSettings(partial)` completa le impostazioni del forfettario ed elenca ogni valore predefinito applicato come voce `defaults_applied` (`pointer`, `rule` in IT/EN, `source_url`, `confidence`, più il `value` e l'ID del registro): U-05 `eu_services_nature`, U-19 `recharge_in_social_security_base`, U-20 `eu_services_reverse_charge_note`, U-23 `c67_on_business_invoices`;
- `profileUncertainSettings(profile)` elenca ogni impostazione [U] in vigore, compresi U-03 (bollo a carico dell'emittente), U-13 (causale della ritenuta), U-18 (attività sanitaria) e U-22 (`foreign_consumer_placeholder`, che non ha un valore predefinito).
- `sanitizeProfileText(profile)` proietta il nome e la sede dell'emittente (CedentePrestatore) come `sanitizeParty`, con puntatori come `/identity/name/denomination`.

## Preset per sviluppatori (`src/presets.ts`)

`developerPresets` elenca i quattro preset sandbox del percorso sviluppatore, con etichette IT/EN: forfettario professionista, forfettario commerciante, SRL, e professionista RF01 con RT01. `createPresetProfile(id, { seed })` restituisce un profilo validato con un'identità sintetica: la Partita IVA ha il codice ufficio sintetico, un codice fiscale personale inizia con `XXX`, i nomi contengono "Sandbox" e le email finiscono in `.invalid`. `isSyntheticProfile` verifica il marcatore.

## Sanitizzatore (`src/sanitize.ts`)

`sanitizeText(valore, campo, { pointer, truncate, allow_unmappable })` proietta un testo sull'insieme di caratteri di un elemento FatturaPA: BasicLatin, oppure BasicLatin più Latin-1 per gli elementi `String*LatinType`. `FATTURAPA_TEXT_FIELDS` elenca gli elementi con i loro limiti. `sanitizeFields(valore, percorsi)` fa lo stesso per più campi di un oggetto.

- `’` → `'`, `“”` → `"`, `€` → `EUR`, `–—` → `-`, `…` → `...`, lo spazio unificatore e gli altri spazi Unicode → spazio, un accento scomposto viene ricomposto (NFC), le lettere fuori dall'insieme perdono i segni diacritici (`ś` → `s`, `Ł` → `L`), emoji e caratteri di controllo o invisibili vengono rimossi. Il testo viene ripulito dagli spazi iniziali e finali, e gli spazi ripetuti diventano uno.
- Ogni modifica ha una voce nel resoconto: puntatore, posizione nel testo come è stato scritto, testo originale, sostituzione, code point e motivo. `changed` è vero esattamente quando c'è almeno una voce.
- Le lettere senza equivalente latino (cirillico, greco, cinese) danno `text_unmappable`, a meno che `allow_unmappable: true` registri che l'utente ne ha accettato la rimozione.
- **Non accorcia mai da solo.** Un testo ancora troppo lungo dà `text_too_long` (con `expanded: true` quando la conversione lo ha allungato, come `€` → `EUR`); `truncate: true`, impostato dopo la conferma dell'utente, lo taglia al confine di un carattere con una voce `truncated`.
- **Gli identificativi non vengono mai modificati** (Numero, NumeroREA, IdCodice): vengono solo controllati.
- È idempotente: una proprietà fast-check verifica che `sanitize(sanitize(x)) = sanitize(x)` e che il risultato rientri sempre nell'insieme di caratteri.

## Fatture (`src/invoice`)

Il motore che conosce il regime fiscale, usato da bozze, anteprime e finalizzazione (PR-09). È puro e deterministico: l'API, l'anteprima dell'SDK, la CLI e la demo nel browser eseguono lo stesso codice.

### Modello (`model.ts`)

- `invoiceInputSchema` è ciò che inviano i client:
  - `type` (`invoice`, `credit_note`, `debit_note`) e `document_type` (TD01, TD24, TD04, TD05);
  - il cliente (un `cus_…` salvato o un soggetto completo), `date` e `lines`;
  - le scelte per singola fattura `stamp_duty.charge_customer` e `social_security.recharge`;
  - `expected_total`, `payment`, `notes`, `related_document`, i blocchi tipizzati `references` e `altri_dati_gestionali`;
  - `fatturapa_overrides`, un elenco chiuso: ogni altro blocco è `override_path_not_allowed`.
- Gli importi sono stringhe decimali. `unit_price` può essere negativo (detrazione di un acconto o riga di sconto). Una riga con aliquota zero richiede la Natura (00400), e un'aliquota positiva la esclude (00401).
- Limiti: al massimo 500 righe e 256 KB di JSON, altrimenti `invoice_too_large`.
- `Invoice` è il documento derivato.
  - Ogni riga ha il suo `PrezzoTotale` (`amount`), `vat_source` e `counts_as_revenue`. Le righe aggiunte automaticamente hanno `derived: true` e `derived_by`.
  - La fattura ha anche `social_security[]`, `stamp_duty`, `notes[]` (elementi Causale di al massimo 200 caratteri), `vat_summary[]`, `totals` con il `revenue_effect` con segno, `delivery`, `customer_tax_ids`, `sdi_blocked`, `rules_version` e `derivation_fingerprint`.
- `invoiceToInput(invoice)` restituisce un input che produce di nuovo la stessa fattura. Serve per i giri di andata e ritorno con JSON Merge Patch: le righe e le note derivate tornano con `derived: true`, e `derive()` le toglie con l'avviso `line.derived_stripped`.

### Totali (`totals.ts`)

Sono gli algoritmi SdI, con tolleranza zero:

- `lineTotal` applica i blocchi di sconto in ordine sul prezzo unitario progressivo. Un importo si sottrae, una percentuale si applica a cascata, e un blocco con entrambi conta solo l'importo. Il calcolo è esatto in BigInt e il risultato si arrotonda una sola volta, lontano dallo zero. Riproduce i tre esempi svolti dell'Elenco controlli 2.1.
- `summarizeVat` raggruppa per (aliquota, Natura, esigibilità) e calcola l'Imposta.
- `invoiceTotals` somma il bollo una sola volta (con la sua riga derivata) e non sottrae mai la ritenuta dal totale.

### Derivazione (`derive.ts`)

`derive(input, { profile, customer, rules, today, settings, adapter, series })` restituisce `{ invoice, defaults_applied, warnings, errors }`. Segue un ordine di calcolo fisso:

1. righe e relativi totali;
2. contributi previdenziali sulle righe;
3. la soglia del bollo, a cui si sommano i contributi del passo 2 quando U-04 li include;
4. la riga di rimborso del bollo;
5. i contributi finali, che includono la riga di rimborso quando lo prevede U-19;
6. riepilogo e totali;
7. ritenuta;
8. il controllo di `expected_total` (`total_mismatch`, con il dettaglio).

Che cosa deriva:

- **Forfettario (RF19):** ogni riga ha aliquota 0% e Natura N2.2.
  - N2.1 e N1 sono accettate se indicate esplicitamente. Un'aliquota IVA positiva è `regime.rf19.vat_forbidden`, e qualunque ritenuta è `regime.rf19.withholding_forbidden`.
  - Le diciture vengono dal rule pack secondo la data della fattura. La dicitura del c. 67 va sulle fatture dei professionisti, e anche su quelle d'impresa salvo U-23 disattivato. Dal 1° gennaio 2027 la scelta U-01 mantiene per impostazione predefinita la dicitura 2026, con un unico avviso per azienda.
  - La rivalsa INPS 4% è un blocco cassa TC22, oppure una riga con U-06. Il contributo integrativo di una cassa usa l'aliquota del profilo.
  - Il bollo: una riga di rimborso in N2.2 (N1 con U-02), oppure a carico dell'emittente (U-03: non incluso nel totale).
  - I rimborsi spese analitici restano fuori dalla base della rivalsa. Se pagati con mezzi tracciabili, restano fuori anche dai ricavi.
  - Un professionista sanitario che fattura a un privato ottiene `sdi_blocked` (`paper_health`).
  - Un consumatore estero senza codice fiscale riceve il segnaposto U-22 dell'azienda.
  - Codici destinatario: il codice del canale, `0000000` oppure `XXXXXXX`.
- **RF01:** aliquota ed esigibilità predefinite del profilo, Natura sulle righe ad aliquota zero, e bollo a carico dell'emittente salvo addebito sulla fattura (riga di rimborso in N1). Ritenuta e cassa dei professionisti arrivano con PR-17. Fino ad allora una fattura che ne ha bisogno riceve `derivation.feature_pending`.
- Il totale di un TD01 o di un TD24 deve essere maggiore di 0 (`total_not_positive`).
- `solveTargetTotal(input, contesto, totale)` calcola il prezzo unitario di una bozza con una sola riga (il calcolo dal totale). Altrimenti restituisce `target_total_unreachable` con i totali più vicini.
- `isDerivationStale(invoice, contesto)` è vero quando profilo, cliente, rule pack o scelte del registro sono cambiati dopo la derivazione.

### Avvisi e spiegazioni (`validate-l3.ts`, `explain.ts`)

- `validateL3` dà errori per una data futura (00403), una data in un anno diverso da quello della serie, e una nota di credito o di debito senza fattura collegata. Dà avvisi per:
  - `numbering.date_order` (U-24);
  - le scadenze di trasmissione, contate da oggi più il tempo del canale di invio;
  - un bollo a carico dell'emittente, o dovuto solo per i contributi previdenziali;
  - le righe N1;
  - le soglie del forfettario (permanenza e uscita immediata);
  - il blocco sanitario;
  - l'avviso delle diciture 2027;
  - ogni altro valore predefinito [U], finché il commercialista non lo segna come verificato.
- Ogni voce di `defaults_applied` ha `pointer`, `rule`, una spiegazione IT/EN (`explanation`), `source_url` e `confidence`. Un valore predefinito [U] ha anche l'ID del registro e l'impostazione in vigore (`setting`: `value`, `is_default`, `verified_by_accountant`). `explainDefaults(voci, lingua)` le stampa.

### Registro delle incertezze (`uncertainty.ts`)

`UNCERTAINTY_REGISTER` è il §3.9 del piano come dati: da U-01 a U-25. Ogni voce ha titolo, valore predefinito e misura di tutela in IT/EN, l'impostazione, chi può decidere e le fonti.

- Un'impostazione si trova nel profilo fiscale (per esempio U-19 in `/forfettario/recharge_in_social_security_base`) oppure nelle scelte del registro dell'azienda (U-01, U-02, U-04, U-06, U-07, U-10, U-14, U-24).
- `uncertaintyChoicesSchema` convalida le scelte e gli interruttori "verificato dal commercialista". `resolveRegisterSetting` restituisce il valore in vigore.

## Rule pack (`rules/IT`, `src/rule-pack.ts`)

`IT_2026` e `IT_2027` sono dati tipizzati. Ogni parametro ha `value`, `effective_from`, `effective_to`, `source_url`, `confidence` (V, S, U, oppure P per le norme in attesa) e `last_reviewed`. `rulePackFor(data)` sceglie il pack secondo la data della fattura.

- I pack contengono:
  - soglie, aliquote dell'imposta sostitutiva, gruppi di coefficienti ATECO 2007 (`coefficientGroupFor`) e codici F24 del forfettario;
  - aliquote e importi INPS 2026;
  - il bollo: 2 euro oltre 77,47 euro, le nature che contano per la soglia, i tipi documento esclusi, le scadenze trimestrali, il rinvio sotto 5.000 euro e i codici F24;
  - le diciture per data;
  - regole SdI e XSD secondo la data di ricezione attesa (`sdiRuleSetFor`: 1.8.5 e XSD 1.2.4 dall'11 gennaio 2027);
  - i tempi dei canali di invio (Aruba 2 giorni, PEC 1, invio manuale 0);
  - il calendario delle scadenze.
- Il pack 2027 contiene la legge in vigore: il tetto dei redditi di lavoro dipendente a 30.000 euro e i riferimenti al TUIR. I valori del DDL Bilancio 2027 sono **assenti**: sono elencati in `pending` (U-16) senza alcun valore, fino alla pubblicazione in Gazzetta Ufficiale. Gli importi INPS 2027 mancano finché l'INPS non li pubblica.
- Una modifica a un pack passa da una PR dedicata, mai da una correzione urgente (ADR-0014).

## Messaggi dei problemi (`src/issues.ts`)

`DOMAIN_ISSUES` contiene un messaggio IT e uno EN per ogni codice di regola sollevato da soggetti, profili e sanitizzatore, con la fonte e l'errore SdI quando esiste, più codici generici per i problemi di struttura (`required`, `unknown_field`, `invalid_option`, `invalid_type`, …) i codici di PR-03 (`invalid_decimal`, `invalid_code`, `code_not_issuable`, `code_retired`, `invalid_date`) e quelli del motore delle fatture (PR-09). Alcuni codici hanno un messaggio più preciso per `params.reason`. `toDomainIssue(issueZod)` trasforma qualunque problema di questi schemi in `{ code, pointer, message, params, source_url, sdi_code }`, così nessun testo grezzo di Zod arriva all'utente; `domainIssueMessage(codice, lingua, motivo)` restituisce un messaggio.

## Test

Si eseguono con `npm test -w @openfatture/domain`. La suite usa vitest, più le proprietà fast-check su andata e ritorno degli importi, idempotenza della forma canonica, simmetria dell'arrotondamento, identificativi sintetici, regola europea dell'ora legale, idempotenza del sanitizzatore e preset per sviluppatori. Il motore delle fatture ha tabelle con i casi di accettazione del piano, uno snapshot di `defaults_applied` e proprietà fast-check sull'idempotenza della derivazione (`derive(derive(x)) = derive(x)`), sulle somme del riepilogo (00421/00422) e sulla simmetria dell'arrotondamento delle righe negative.
