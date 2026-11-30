# @openfatture/domain

[English](README.md)

Il vocabolario fiscale di OpenFatture: TypeScript puro senza I/O, utilizzabile nel browser e in Node. Questa pagina descrive il nucleo di dominio (PR-03) e i soggetti, le forme giuridiche, i profili fiscali, i preset per sviluppatori e il sanitizzatore (PR-08). Le funzioni di fattura precedenti, basate sui centesimi, ora si trovano in `src/legacy.ts`. Servono ancora l'attuale `/api` e la demo, sono riesportate invariate dalla radice del pacchetto e sono marcate `@deprecated`.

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
| `it_business` | `name`, `vat_number` (cifra di controllo, senza prefisso `IT`), `tax_code` facoltativo | `{ recipient_code }` (7 caratteri), `{ pec }` oppure `{ none: true }` (predefinito, `0000000`) | `true` |
| `it_entity` | `name`, `tax_code` numerico a 11 cifre, nessuna Partita IVA (condominio, associazione, altro ente) | come sopra | `true` |
| `it_individual` | `first_name`, `last_name`, `tax_code` a 16 caratteri | `0000000`; `courtesy_copy` è `true` per impostazione predefinita | `false` (nessun campo) |
| `foreign_business` | `name`, `country` (diverso da `IT`), `tax_id` (al massimo 28 caratteri) | `XXXXXXX` | `false` (nessun campo) |
| `foreign_individual` | `first_name`, `last_name`, `country`, `tax_id` **facoltativo** | `XXXXXXX` | `false` (nessun campo) |
| `public_administration` | `name`, `tax_code` dell'ente, `office_code` di 6 caratteri, `cig` e `cup` facoltativi | ufficio IPA | `true` |

- `isWithholdingAgent(party)` restituisce il valore del soggetto, altrimenti `WITHHOLDING_AGENT_DEFAULTS[type]`. Si può impostare a `false`, per esempio per un cliente forfettario, che non opera ritenute.
- Un consumatore estero senza `tax_id` è valido. La derivazione usa al suo posto il `foreign_consumer_placeholder` dell'azienda e mostra un avviso (U-22).
- Gli identificativi sono normalizzati (senza spazi, in maiuscolo) e non vengono mai accorciati. Il codice destinatario `0000000` o `XXXXXXX` è rifiutato: si usa `{ none: true }` oppure un soggetto estero. Una PEC del Sistema di Interscambio (`sdiXX@pec.fatturapa.it`) è rifiutata (00330).
- I campi di testo accettano qualunque carattere Unicode, ma devono rientrare nel loro elemento FatturaPA **dopo** il sanitizzatore: un nome si confronta con Denominazione (80 caratteri), Nome e Cognome (60), Indirizzo e Comune (60), NumeroCivico (8). Lo schema conserva il testo come è stato scritto; `sanitizeParty(party)` restituisce il soggetto proiettato e il resoconto delle modifiche, con puntatori come `/address/street`.
- `italianAddressSchema` e `foreignAddressSchema` sono le forme degli indirizzi. I nomi `Address` e `Company` restano alle esportazioni precedenti.
- Ogni oggetto è rigoroso: una chiave sconosciuta come `vatNumber` è un errore.

## Forme giuridiche (`src/legal-forms.ts`)

`legalFormList` descrive le undici forme giuridiche con etichette IT/EN e quattro indicatori: `natural_person`, `registro_imprese` (REA e PEC obbligatori), `professional_allowed` (ritenuta e cassa ammesse) e `professional_only`. Le forme iscritte al Registro delle Imprese sono SRL, SRLS, SPA, SAPA, SNC, SAS e cooperativa. Uno studio associato è professionale e non ha REA; un'associazione o un altro ente non ha l'obbligo del REA.

## Profilo fiscale dell'azienda (`src/profile.ts`)

Il profilo ha due livelli (UX-01):

- **dati per la fattura** (`invoiceCriticalProfileSchema`, campi in `INVOICE_CRITICAL_FIELDS`): segmento, forma giuridica, regime, `activity_kind` (`professional` o `business`), identità, sede, REA, contatti, conti bancari, previdenza e le impostazioni `forfettario` oppure `ordinario`. L'onboarding raccoglie solo questi;
- **dati per il cruscotto** (`cockpit`, campi in `COCKPIT_FIELDS`): codici ATECO e coefficiente, data di inizio e aliquota di avvio con la relativa attestazione, aliquota della Gestione separata, attività sanitaria, soggetti collegati, requisiti, incassi dell'anno, fornitori esteri e VIES. `pendingCockpitCards(profile)` elenca le schede del cruscotto ancora da completare.

`companyFiscalProfileSchema` valida entrambi i livelli. Entrambi gli schemi applicano i vincoli di segmento di `profileIssues(profile)`, e il codice di ogni problema è il messaggio della issue Zod:

- forfettario ⇒ RF19 e persona fisica; ordinario ⇒ persona fisica; società ⇒ qualunque altra forma giuridica;
- RF02 è riconosciuto e rifiutato con `regime.rf02.not_supported`. Gli altri regimi danno `regime.not_supported`, e RF21 non è accettato;
- REA e PEC sono obbligatori solo per le forme iscritte al Registro delle Imprese;
- uno studio associato è professionale: ritenuta e blocco cassa sono ammessi. Ritenuta e blocco cassa sono rifiutati per le imprese;
- il tipo di cassa segue la gestione previdenziale: TC22 per la Gestione separata (la rivalsa INPS del 4%), oppure la cassa di iscrizione. La rivalsa INPS del forfettario richiede la Gestione separata;
- persone fisiche e studi associati indicano la gestione previdenziale (`unknown` è ammesso); con più conti bancari, esattamente uno è predefinito.

Le impostazioni [U] non hanno valori predefiniti nascosti:

- `forfettarioSettings(partial)` completa le impostazioni del forfettario ed elenca ogni valore predefinito applicato, con il suo ID del registro: U-05 `eu_services_nature`, U-19 `recharge_in_social_security_base`, U-20 `eu_services_reverse_charge_note`, U-23 `c67_on_business_invoices`;
- `profileUncertainSettings(profile)` elenca ogni impostazione [U] in vigore, compresi U-13 (causale della ritenuta) e U-22 (`foreign_consumer_placeholder`, che non ha un valore predefinito).

## Preset per sviluppatori (`src/presets.ts`)

`developerPresets` elenca i quattro preset sandbox del percorso sviluppatore, con etichette IT/EN: forfettario professionista, forfettario commerciante, SRL, e professionista RF01 con RT01. `createPresetProfile(id, { seed })` restituisce un profilo validato con un'identità sintetica: la Partita IVA ha il codice ufficio sintetico, un codice fiscale personale inizia con `XXX`, i nomi contengono "Sandbox" e le email finiscono in `.invalid`. `isSyntheticProfile` verifica il marcatore.

## Sanitizzatore (`src/sanitize.ts`)

`sanitizeText(valore, campo, { pointer, truncate })` proietta un testo sull'insieme di caratteri di un elemento FatturaPA: BasicLatin, oppure BasicLatin più Latin-1 per gli elementi `String*LatinType`. `FATTURAPA_TEXT_FIELDS` elenca gli elementi con i loro limiti.

- `’` → `'`, `“”` → `"`, `€` → `EUR`, `–—` → `-`, `…` → `...`, lo spazio unificatore e gli altri spazi Unicode → spazio, le lettere fuori dall'insieme perdono i segni diacritici (`ś` → `s`, `Ł` → `L`), emoji e caratteri di controllo o invisibili vengono rimossi. Il testo viene ripulito dagli spazi iniziali e finali, e gli spazi ripetuti diventano uno.
- Ogni modifica ha una voce nel resoconto: puntatore, posizione, testo originale, sostituzione, code point e motivo.
- **Non accorcia mai da solo.** Un testo ancora troppo lungo dà `text_too_long`; `truncate: true`, impostato dopo la conferma dell'utente, lo taglia con una voce `truncated`.
- **Gli identificativi non vengono mai modificati** (Numero, NumeroREA, IdCodice): vengono solo controllati.
- È idempotente: una proprietà fast-check verifica che `sanitize(sanitize(x)) = sanitize(x)` e che il risultato rientri sempre nell'insieme di caratteri.

## Messaggi dei problemi (`src/issues.ts`)

`DOMAIN_ISSUES` contiene un messaggio IT e uno EN per ogni codice di problema sollevato da soggetti, profili e sanitizzatore, con la fonte e l'errore SdI quando esiste. `domainIssueMessage(codice, lingua)` ne restituisce uno.

## Test

Si eseguono con `npm test -w @openfatture/domain`. La suite usa vitest, più le proprietà fast-check su andata e ritorno degli importi, idempotenza della forma canonica, simmetria dell'arrotondamento, identificativi sintetici, regola europea dell'ora legale, idempotenza del sanitizzatore e preset per sviluppatori.
