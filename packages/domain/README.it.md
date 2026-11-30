# @openfatture/domain

[English](README.md)

Il vocabolario fiscale di OpenFatture: TypeScript puro senza I/O, utilizzabile nel browser e in Node. Questa pagina descrive il nucleo di dominio introdotto con la PR-03. Le funzioni di fattura precedenti in `src/index.ts` servono ancora l'attuale `/api` e restano invariate.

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

## Test

Si eseguono con `npm test -w @openfatture/domain`. La suite usa vitest, più le proprietà fast-check su andata e ritorno degli importi, idempotenza della forma canonica, simmetria dell'arrotondamento, identificativi sintetici e regola europea dell'ora legale.
