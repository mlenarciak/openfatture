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
- REA e PEC sono obbligatori solo per le forme iscritte al Registro delle Imprese, e uno studio associato non ha REA (`profile.rea.not_applicable`);
- uno studio associato è professionale: ritenuta e blocco cassa sono ammessi. La ritenuta predefinita del profilo, il blocco cassa e la rivalsa INPS del 4% sono rifiutati per le imprese, in entrambi i regimi (la ritenuta sulle provvigioni degli agenti, art. 25-bis DPR 600/1973, si gestisce sulla singola fattura);
- la ritenuta di una persona fisica è RT01, mai RT02 (uno studio associato può usare entrambe);
- il tipo di cassa segue la gestione previdenziale: TC22 per la Gestione separata (la rivalsa INPS del 4%, esattamente `4.00`), oppure la cassa di iscrizione. La rivalsa INPS del forfettario richiede la Gestione separata;
- l'aliquota di avvio del 5% è rifiutata se una delle condizioni attestate ha risposta negativa;
- persone fisiche e studi associati indicano la gestione previdenziale (`unknown` è ammesso); con almeno un conto bancario, esattamente uno deve essere indicato come predefinito.

Le impostazioni [U] non hanno valori predefiniti nascosti:

- `forfettarioSettings(partial)` completa le impostazioni del forfettario ed elenca ogni valore predefinito applicato come voce `defaults_applied`, nell'unica forma `DefaultApplied` del pacchetto (`pointer`, un ID stabile in `rule` come `profile.forfettario.eu_services_nature`, la spiegazione IT/EN in `explanation`, `source_url`, `confidence`, più il `value` e l'ID del registro): U-05 `eu_services_nature`, U-19 `recharge_in_social_security_base`, U-20 `eu_services_reverse_charge_note`, U-23 `c67_on_business_invoices`;
- `profileUncertainSettings(profile)` elenca ogni impostazione [U] in vigore, compresi U-03 (bollo a carico dell'emittente, forfettario od ordinario), U-13 (causale della ritenuta), U-18 (attività sanitaria) e U-22 (`foreign_consumer_placeholder`, che non ha un valore predefinito).
- Le impostazioni del regime ordinario hanno un `stamp_duty_policy` facoltativo (`absorb` per impostazione predefinita, oppure `charge_customer` per una riga di rimborso in N1 sulle operazioni esenti).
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

Il motore che conosce il regime fiscale, usato da bozze, anteprime e finalizzazione (PR-09, PR-17). È puro e deterministico: l'API, l'anteprima dell'SDK, la CLI e la demo nel browser eseguono lo stesso codice.

### Modello (`model.ts`)

- `invoiceInputSchema` è l'**input canonico**, ciò che scrive un client (e ciò che restituisce `invoiceToInput`). È rigido, e dal suo JSON Schema vengono i tipi di richiesta di OpenAPI e degli SDK. Il corpo della richiesta può essere anche una `Invoice` rimandata indietro (vedi Andata e ritorno): `derive()` toglie i campi solo in uscita prima di applicare lo schema, quindi un handler dell'API passa il corpo così com'è a `derive()` e non lo valida mai da sé con `invoiceInputSchema`. L'input canonico ha:
  - `type` (`invoice`, `credit_note`, `debit_note`) e `document_type` (TD01, TD24, TD04, TD05);
  - il cliente (un `cus_…` salvato o un soggetto completo), `date`, `series` (da 1 a 10 lettere, cifre, `_` o `-`) e `lines`;
  - le scelte per singola fattura in `overrides`: `stamp_duty.charge_customer`, `social_security.recharge` e una `withholding` esplicita (RF01: sostituisce la ritenuta predefinita del professionista, una voce per tipo; `[]` per nessuna), con la stessa forma di `Invoice.overrides`;
  - `expected_total` (un controllo della sola richiesta, mai salvato), `payment`, `notes`, `related_document`, i blocchi tipizzati `references` e `altri_dati_gestionali`;
  - `fatturapa_overrides`, un elenco chiuso (ogni altro blocco è `override_path_not_allowed`). I blocchi si tipizzano con la generazione dell'XML (PR-13); fino ad allora un blocco è rifiutato con `derivation.feature_pending`.
- Gli importi sono stringhe decimali. `unit_price` può essere negativo (detrazione di un acconto o riga di sconto). Una riga con aliquota zero richiede la Natura (00400), e un'aliquota positiva la esclude (00401).
- Limiti: al massimo 500 righe, e 256 KB di JSON per il documento (il suo input canonico), altrimenti `invoice_too_large`. Una richiesta oltre 512 KB è rifiutata prima della lettura.
- `Invoice` è il documento derivato.
  - Ogni riga ha il suo `PrezzoTotale` (`amount`), `vat_source`, `counts_as_revenue` e `withholding` (vero quando è nella base della ritenuta, DettaglioLinee/Ritenuta = SI; falso altrimenti, su ogni riga). Le righe aggiunte automaticamente hanno `derived: true` e `derived_by`.
  - `notes[]` contiene prima le diciture derivate, poi le note del cliente come scritte; ogni nota ha i suoi elementi `causale` (convertiti in Latin-1, al massimo 200 caratteri ciascuno).
  - La fattura ha anche `customer` (come indicato nell'input) e `customer_details`, `social_security[]`, `withholding_taxes[]` (tipo, aliquota, base, importo, causale), `stamp_duty`, `vat_summary[]`, `totals` con il `revenue_effect` con segno e `amount_payable` (ImportoPagamento = totale − ritenuta), `delivery`, `customer_tax_ids`, `sdi_blocked`, `issuer_rea`, `overrides`, `rules_version` e `derivation_fingerprint`.

#### Andata e ritorno (JSON Merge Patch, API-02)

- `invoiceToInput(invoice)` restituisce l'**input canonico**: solo ciò che scrive un client. Mancano le righe e le note derivate, un `vat` predefinito (così segue una modifica del profilo) e la data quando era quella di oggi. A questo si applica una Merge Patch.
- È accettata anche la stessa `Invoice` (la rappresentazione di una GET, o una Merge Patch applicata a essa). `derive()` toglie le righe e le note derivate con l'avviso `line.derived_stripped`, e ignora i campi solo in uscita (`INVOICE_OUTPUT_FIELDS`, `LINE_OUTPUT_FIELDS`, il `causale` di una nota, `payment.amount`). Un `amount`, un `counts_as_revenue` o un `withholding` di riga diverso da quello calcolato riceve `line.output_field_ignored`. La base della ritenuta non si modifica riga per riga: usa `overrides.withholding`.
- **Il valore che invii vince sempre.** Un `vat` o una `date` sono espliciti, salvo che il loro marcatore (`vat_source: 'default' | 'regime'`, `date_source: 'today'`) dica che erano predefiniti e siano ancora uguali al valore predefinito. Così un'aliquota o una data modificate non sono mai sostituite, e un'IVA rifiutata (per esempio il 22% su una riga del forfettario) resta, e viene rifiutata di nuovo.
  - Una riga del forfettario marcata `regime` resta predefinita quando la sua IVA è un'IVA del regime per il cliente per cui la rappresentazione è stata derivata (il suo `customer_details`) o per quello attuale: N2.2, e anche N2.1 per un'impresa UE (U-05). Così una bozza rinviata segue un cambio di cliente (Italia, UE, fuori UE) o di U-05, come l'input canonico. Per tenere un'altra Natura su una riga così, invia `vat_source: 'input'`.
- Le due strade danno la stessa fattura: `derive(derive(x)) = derive(x)`, verificato da una proprietà fast-check.
- **Salvo una data che segue oggi, in un giorno successivo.** Una bozza datata oggi (`date_source: 'today'`) segue la data del giorno solo finché la sua data è ancora quella di oggi. Rimandata in un giorno successivo, la rappresentazione tiene la sua vecchia data, ora fissa (`date_source: 'input'`), con l'avviso `date.pinned`, perché una vecchia data non toccata e una data modificata dal client non si distinguono. `invoiceToInput()` non include la data, quindi l'input canonico prende la data del nuovo giorno. Per una bozza che segue sempre la data del giorno, modifica l'input canonico, o togli `date` dalla rappresentazione.

### Totali (`totals.ts`)

Sono gli algoritmi SdI, con tolleranza zero:

- `lineTotal` applica i blocchi di sconto in ordine sul prezzo unitario progressivo. Un importo si sottrae, una percentuale si applica a cascata, e un blocco con entrambi conta solo l'importo. Il calcolo è esatto in BigInt e il risultato si arrotonda una sola volta, lontano dallo zero. Riproduce i tre esempi svolti dell'Elenco controlli 2.1.
- `summarizeVat` raggruppa per (aliquota, Natura, esigibilità) e calcola l'Imposta; un gruppo con Natura si divide anche per riferimento normativo. Un DatiRiepilogo ha un solo RiferimentoNormativo, che l'Allegato A richiede per le operazioni con Natura, quindi le righe della stessa Natura che citano norme diverse hanno un riepilogo ciascuna, e una riga del cliente senza norma non finisce mai sotto la norma di un'altra (il rimborso del bollo in N2.2 di un RF01, che non ha una norma propria, prende la prima norma citata da una riga del cliente della stessa Natura). I riferimenti si confrontano come li stampa l'XML (dopo la sanificazione). Lo SdI accetta più riepiloghi per aliquota: lo 00419 ne chiede almeno uno, e lo 00422 somma l'ImponibileImporto di tutti. Un'aliquota con imposta (senza Natura) resta in un solo riepilogo, così l'Imposta si arrotonda una volta per aliquota, con la prima norma indicata da una riga (`vat.legal_reference_not_in_summary` avvisa di un'altra). Un blocco cassa su compensi con norme diverse si ripartisce tra i loro riepiloghi in proporzione ai compensi (`prorate`, al centesimo).
- `invoiceTotals` somma il bollo una sola volta (con la sua riga derivata) e non sottrae mai la ritenuta dal totale.

### Derivazione (`derive.ts`)

`derive(input, { profile, customer, rules, today, settings, adapter, series })` restituisce `{ invoice, defaults_applied, warnings, errors }`. `rules` è `IT_RULE_PACKS` (o un solo pack): `derive()` usa il pack che copre la data che deriva. Segue un ordine di calcolo fisso:

1. righe e relativi totali;
2. contributi previdenziali sulle righe che sono ricavo (un rimborso analitico tracciabile non lo è);
3. la soglia del bollo. Una riga di rivalsa (U-06) conta sempre, come nell'elenco B dell'Agenzia; un blocco cassa conta quando U-04 lo include;
4. la riga di rimborso del bollo (mai per impostazione predefinita su una nota di credito: lì ogni importo è un accredito al cliente, quindi il bollo della nota resta all'emittente, U-14);
5. i contributi finali, che includono la riga di rimborso quando lo prevede U-19;
6. riepilogo e totali;
7. ritenuta (RF01);
8. il controllo di `expected_total` (`total_mismatch`, con il dettaglio).

Che cosa deriva:

- **Forfettario (RF19):** ogni riga ha aliquota 0% e Natura N2.2.
  - Una N1 esplicita (con il suo riferimento normativo) resta, e N2.1 per un cliente estero. N2.1 per un cliente italiano è `regime.rf19.nature_requires_foreign_customer`. Un'aliquota IVA positiva è `regime.rf19.vat_forbidden`, e qualunque ritenuta è `regime.rf19.withholding_forbidden`.
  - Le diciture vengono dal rule pack secondo la data della fattura. La dicitura del c. 67 va sulle fatture dei professionisti, e anche su quelle d'impresa salvo U-23 disattivato (registrato in entrambi i casi). Dal 1° gennaio 2027 la scelta U-01 mantiene per impostazione predefinita la dicitura 2026, con un unico avviso per azienda.
  - La rivalsa INPS 4% è un blocco cassa TC22, oppure una riga con U-06. Il contributo integrativo di una cassa usa l'aliquota del profilo.
  - Il bollo: una riga di rimborso in N2.2 (N1 con U-02), oppure a carico dell'emittente (U-03: non incluso nel totale).
  - I rimborsi spese analitici pagati con mezzi tracciabili restano fuori dai ricavi e dalla base della rivalsa.
  - Un professionista sanitario che fattura a un privato ottiene `sdi_blocked` (`paper_health`). Con una cassa sanitaria e la domanda sull'attività sanitaria senza risposta, una fattura a un privato è `delivery.health_question_pending` (U-18).
  - Un consumatore estero senza codice fiscale riceve il segnaposto U-22 dell'azienda.
  - Codici destinatario: il codice del canale, `0000000` oppure `XXXXXXX`.
  - La rivalsa o la cassa segue la Natura delle prestazioni su cui è calcolata: un blocco per Natura (N2.2, oppure N2.1), e una riga N1 esplicita conta nel blocco del regime, come prima.
  - **Servizi a un'impresa di un altro Paese UE** (`advisories-eu.ts`, FISC-04), resi da un professionista: ogni riga con il valore predefinito prende la `eu_services_nature` del profilo (N2.2 per impostazione predefinita, N2.1 selezionabile: U-05), e così la rivalsa o la cassa calcolata su quelle righe; anche un blocco nella Natura di U-05 la registra. La riga di rimborso del bollo mantiene la Natura di U-02 (N2.2 o N1) anche con U-05 a N2.1. Un riepilogo N2.1 cita l'art. 7-ter DPR 633/1972 (`eu_services_riferimento_normativo` del pacchetto di regole) al posto del regime. Una terza Causale "Inversione contabile" è stampata salvo `eu_services_reverse_charge_note` disattivato (U-20, non verificata dal revisore; registrata in entrambi i casi). `validateL3` aggiunge l'avviso sull'iscrizione al VIES (salvo `cockpit.vies_registered` vero; "iscriviti prima" quando è falso) e quello sugli elenchi Intrastat dei servizi. Un forfettario con attività d'impresa non riceve nulla di tutto questo: la sua fattura è rifiutata (sotto).
- **RF01** (`derive-rf01.ts`): aliquota ed esigibilità predefinite del profilo, Natura sulle righe ad aliquota zero, e bollo secondo lo `stamp_duty_policy` del profilo (a carico dell'emittente per impostazione predefinita; una riga di rimborso in N1 se addebitato). Inoltre (PR-17):
  - **Ritenuta d'acconto** (FISC-03) solo quando l'attività è professionale (uno studio associato lo è sempre) **e** il cliente è un sostituto d'imposta: il suo `is_withholding_agent`, altrimenti il valore predefinito del tipo (`it_business`, `it_entity` come un condominio, e PA sì; `it_individual` e soggetti esteri no). Tipo (RT01/RT02), aliquota e CausalePagamento vengono da `ordinario.withholding` (la causale è U-13, predefinita `A`). Una ditta individuale non ha mai una ritenuta predefinita. Un professionista che fattura a un sostituto d'imposta senza ritenuta nel profilo riceve `withholding.not_configured`.
  - La **base** sono i compensi: le righe del cliente che sono ricavi, senza le somme escluse (N1), i rimborsi analitici tracciabili e il rimborso del bollo, più un blocco cassa con Ritenuta = SI. Quelle righe hanno `withholding: true`. `ImportoTotaleDocumento` non si riduce; `totals.amount_payable` e `payment.amount` (ImportoPagamento) sono il totale meno la ritenuta. Senza compensi (solo somme N1 o rimborsi tracciabili) non ci sono DatiRitenuta né blocco cassa (`withholding.no_fees` in `defaults_applied`).
  - `overrides.withholding` sostituisce la ritenuta predefinita per una fattura: per esempio le provvigioni di un agente (l'aliquota di ogni voce si applica a tutta la base, quindi per una base ridotta indica l'aliquota effettiva), oppure `[]` per nessuna. Ogni aliquota è maggiore di 0 (`invalid_rate_zero`), una voce per tipo (`withholding.duplicate_type`). Il tipo deve corrispondere all'emittente (`withholding.type_mismatch`: RT01 per una persona fisica, RT02 per una società di capitali o una cooperativa; `withholding.type_unusual` per RT01 su una società di persone, un'associazione o un altro ente; uno studio associato può usare entrambi). Verso un cliente che non è sostituto d'imposta riceve `withholding.override_customer_not_agent`, senza compensi `withholding.no_fees`, e una ritenuta oltre il totale del documento è `withholding.exceeds_total`.
  - La **cassa del professionista** (`ordinario.cassa`, oppure TC22 per la rivalsa INPS 4%): un blocco DatiCassaPrevidenziale per aliquota IVA e Natura dei compensi, con l'aliquota del profilo. Con una ritenuta in fattura, `Ritenuta = SI` sul blocco: sempre per la rivalsa TC22, che fa parte del compenso; per il contributo integrativo di una cassa ordinistica solo con `withholding_on_cassa`. `overrides.social_security.recharge: false` la disattiva; `true` la richiede, e senza `ordinario.cassa` è `social_security.recharge_not_available` (`reason: 'rf01_profile'`, `profile_pointer: '/ordinario/cassa'`): aggiungi prima la cassa o la rivalsa INPS 4% nel profilo. A differenza di RF19, `true` non aggiunge mai una rivalsa che il profilo non ha.
  - **REA:** `issuer_rea` viene dal profilo; una forma giuridica iscritta nel Registro delle Imprese senza REA è `profile.rea.required`. Uno studio associato non lo riporta mai.
  - **Inversione contabile (N6.x):** solo verso un'impresa italiana (`it_business`), che integra la fattura con l'IVA; ogni altro cliente è `vat.reverse_charge_customer_not_taxable`. Il `legal_reference` della riga (la norma, per il RiferimentoNormativo del riepilogo) è obbligatorio (`vat.reverse_charge_reference_required`: la norma di esempio viene dal pacchetto di regole per data della fattura, e dal 2027 il messaggio non cita articoli del DPR 633/1972, `reason: 'tu_iva'`), e la fattura riceve la Causale "Inversione contabile", con il `source_url` del pacchetto di regole. Un gruppo N6.x con EsigibilitaIVA S è rifiutato (00420).
- **Non ancora derivato, rifiutato con `derivation.feature_pending`** (`params.feature`, `params.planned_in`: l'ID di una PR come `PR-13`, o una voce del backlog della roadmap §8.3 come `BL-01`):
  - la fattura di un forfettario con attività d'impresa a un'impresa UE (`rf19_eu_b2b_business`, BL-01: beni e servizi hanno annotazioni diverse, e il motore non sa ancora distinguerli);
  - una riga RF01 senza IVA verso un'impresa estera (`rf01_foreign_business_vat`, BL-02, in `/lines/{i}/vat`): i servizi sono di norma non soggetti (N2.1) e i beni a un'impresa UE non imponibili (N3.2), mai l'aliquota del profilo, quindi indica l'IVA della riga;
  - i `fatturapa_overrides` impostati direttamente (PR-13).
- Il totale di un TD01 o di un TD24 deve essere maggiore di 0 (`total_not_positive`). Un totale oltre le 11 cifre intere è `totals.amount_out_of_range`: `derive()` non lancia mai eccezioni su un input valido per lo schema.
- `solveTargetTotal(input, contesto, totale)` calcola il prezzo unitario di una bozza con una sola riga (il calcolo dal totale). Legge l'input una sola volta e prova solo i totali; `ok` è vero solo quando la fattura risolta non ha errori. Altrimenti restituisce `target_total_unreachable` con i totali più vicini, o il primo errore.
- `isDerivationStale(invoice, contesto)` è vero quando profilo, cliente, rule pack, scelte del registro o `rules_version` (le regole SdI di oggi più il tempo del canale di invio) sono cambiati dopo la derivazione, o quando una bozza con la data di oggi è letta in un giorno successivo.

#### Usare `derive()`

```ts
import { derive, invoiceToInput, IT_RULE_PACKS, todayInRome } from '@openfatture/domain';

const context = { profile, customer, rules: IT_RULE_PACKS, today: todayInRome(), settings, adapter: 'aruba' as const };
const { invoice, errors, warnings, defaults_applied } = derive(request, context);
if (errors.length > 0) { /* 422: errors[] con code, message {it, en}, pointer, target, params */ }
// Una modifica successiva: applica la Merge Patch all'input canonico (o alla fattura stessa) e deriva di nuovo.
const edited = derive(applyMergePatch(invoiceToInput(invoice!), patch), context);
```

- Ogni problema ha un `pointer` dentro `target`: `input` (la richiesta, con gli indici di righe e note del cliente, comprese quelle derivate), `invoice` (un dato derivato come `/stamp_duty/applies`) oppure `profile` (per esempio `/ordinario/withholding`). Un problema dell'input che si risolve nel profilo lo indica in `params.profile_pointer`. Le regole legate a un elemento FatturaPA hanno `fatturapa_path`.
- `display: 'company_banner'` (le diciture 2027, U-01) si mostra una sola volta per azienda e si può chiudere, mai su ogni fattura; ogni altro problema è `inline`.
- I puntatori di `defaults_applied` puntano dentro la fattura.

### Avvisi e spiegazioni (`validate-l3.ts`, `explain.ts`)

- `validateL3` dà errori per una data futura (00403), una data in un anno diverso da quello della serie, e una nota di credito o di debito senza fattura collegata. Dà avvisi per:
  - `numbering.date_order` (U-24);
  - le scadenze di trasmissione, contate da oggi più il tempo del canale di invio;
  - un bollo a carico dell'emittente, o dovuto solo per i contributi previdenziali;
  - le righe N1;
  - le soglie del forfettario (permanenza e uscita immediata);
  - i servizi di un forfettario a un'impresa UE: l'iscrizione al VIES e gli elenchi Intrastat dei servizi; anche una Natura (N2.2 o N2.1) indicata sulla riga solleva U-05 (`fiscal.uncertain_default` con `reason: 'line_choice'`, sulla Natura della riga), salvo che l'abbia già sollevato un valore predefinito; dopo la verifica di U-05, avvisa solo una riga che si discosta dalla Natura del profilo (`reason: 'line_differs'`);
  - il blocco sanitario;
  - l'avviso delle diciture 2027;
  - ogni altro valore predefinito [U] o scelta diversa da quella predefinita (per esempio U-01 `dual_citation` o U-04 `exclude`), finché il commercialista non la segna come verificata. Solo il valore predefinito di U-04, la cui tutela è la spiegazione, resta senza avviso salvo che decida l'esito;
  - le soglie dei ricavi contano il contributo integrativo secondo U-07;
  - le somme degli avvisi (la base del bollo sulle righe, i ricavi di questa fattura, gli incassi dell'anno) sono esatte e senza il limite di 11 cifre, perché non sono campi FatturaPA, quindi `validateL3` non lancia mai eccezioni su una fattura derivata. I loro `params` possono essere più lunghi di un importo.
- Ogni voce di `defaults_applied` ha `pointer`, `rule`, una spiegazione IT/EN (`explanation`), `source_url` e `confidence`. Un valore predefinito [U] ha anche l'ID del registro e l'impostazione in vigore (`setting`: `value`, `is_default`, `verified_by_accountant`), e la sua spiegazione è quella dell'opzione in vigore, così una scelta diversa da quella predefinita non è mai spiegata come predefinita. `explainDefaults(voci, lingua)` le stampa.

### Registro delle incertezze (`uncertainty.ts`)

`UNCERTAINTY_REGISTER` è il §3.9 del piano come dati: da U-01 a U-25. Ogni voce ha titolo, valore predefinito e misura di tutela in IT/EN, l'impostazione, chi può decidere e le fonti.

- Un'impostazione si trova nel profilo fiscale (per esempio U-19 in `/forfettario/recharge_in_social_security_base`) oppure nelle scelte del registro dell'azienda (U-01, U-02, U-03, U-04, U-06, U-07, U-10, U-14, U-24). U-03 chiede se un bollo a carico dell'emittente entra nel totale: è implementato solo `not_included`, e chi paga il bollo lo dice lo `stamp_duty_policy` del profilo.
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
