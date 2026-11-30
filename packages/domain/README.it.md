# @openfatture/domain

[English](README.md)

Il vocabolario fiscale di OpenFatture: TypeScript puro senza I/O, utilizzabile nel browser e in Node. Questa pagina descrive il nucleo di dominio introdotto con la PR-03. Le funzioni di fattura precedenti in `src/index.ts` servono ancora l'attuale `/api` e restano invariate.

## Liste di codici (`src/codes`)

TipoDocumento, Natura, RegimeFiscale, TipoCassa, TipoRitenuta, CausalePagamento, ModalitaPagamento, CondizioniPagamento, EsigibilitaIVA, SocioUnico, StatoLiquidazione e i valori di `TipoDato` di AltriDatiGestionali che hanno un significato normativo. Ogni lista offre:

- `xxxAllCodes`: tutti i codici noti, compresi quelli dismessi, per leggere i documenti esistenti;
- `xxxCodes` e `xxxSchema` (un enum Zod): i codici utilizzabili in emissione;
- `xxxList`: le voci con etichette IT/EN, la documentazione XSD testuale e i campi `status`, `retired`, `available_from` e `restricted_to`;
- `codeLists`: tutte le liste per id, per `GET /v1/meta/codes/{list}`.

Regole di prodotto incluse nei dati:

- I codici Natura generici N2, N3 e N6 sono dismessi. SdI li scarta con l'errore 00445.
- La CausalePagamento `Z` è dismessa (dal 2021 si usa `ZO`). Le descrizioni delle CausalePagamento sono marcate `label_confidence: 'U'`.
- RF21 proviene dalla XSD 1.2.4. È accettato solo per i documenti che SdI riceve dall'11 gennaio 2027 in poi (`isCodeIssuableOn`, `issuableCodes`) e solo per gli enti del Terzo settore. Non è mai il regime forfettario, che è RF19.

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
- **Calcoli.** Tutti i calcoli usano BigInt. `rescale`, `roundToAmount` e `applyPercentage` arrotondano per eccesso a metà per i valori positivi e in allontanamento dallo zero per i negativi, quindi `-0.005` diventa `-0.01`.
- **Visualizzazione e inserimento.** `formatDecimal` e `formatEuro` mostrano i valori (`1.500,00` in italiano, `1,500.00` in inglese). `parseLocalizedDecimal` è il parser tollerante per la web app. Non arrotonda mai: troppi decimali sono un errore.

## Identificativi (`src/identifiers.ts`)

I controlli sono solo sintattici: l'esistenza in Anagrafe Tributaria la verifica SdI (errori 00305 e 00306).

- **Partita IVA e codice fiscale numerico a 11 cifre:** la cifra di controllo.
- **Codice fiscale a 16 caratteri:** il carattere di controllo, con l'omocodia. Il risultato decodifica sesso, data di nascita e codice Belfiore.
- **IBAN:** il mod-97, più il CIN per gli IBAN IT e SM.
- **CAP e provincia:** il CAP e il formato della provincia sono bloccanti. L'elenco delle province è solo indicativo.

`createSyntheticIdentifiers(seed)` genera valori deterministici e con controllo corretto per i fixture e le sandbox degli sviluppatori. I codici fiscali sintetici iniziano con `XXX`, che nessun cognome reale produce. Una Partita IVA sintetica può coincidere con una registrata, quindi le identità sintetiche restano in modalità test.

## Date civili (`src/civil-date.ts`)

Le date fiscali sono `AAAA-MM-GG` nel fuso Europe/Rome. Si usa `todayInRome(now)`, mai `new Date().toISOString().slice(0, 10)`: la data UTC è ancora "ieri" tra le 00:00 e l'01:00 ora italiana (le 02:00 in estate). `addDays`, `addMonths` e `daysBetween` fanno aritmetica di calendario, indipendente dal fuso orario della macchina.

## Test

Si eseguono con `npm test -w @openfatture/domain`. La suite usa vitest, più le proprietà fast-check su andata e ritorno degli importi, idempotenza della forma canonica, simmetria dell'arrotondamento, identificativi sintetici e regola europea dell'ora legale.
