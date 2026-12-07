# @openfatture/storage

[English](README.md)

La porta di archiviazione chiave-valore di OpenFatture (roadmap PR-14, §4.5, [ADR-0006](../../docs/adr/0006-single-table-key-design.md); rilievo ARCH-06). La logica delle entità sta sopra, nel livello repository dell'API (`apps/api/src/repo`), quindi i back end implementano solo sette operazioni e non possono divergere:

| Operazione | Significato |
| --- | --- |
| `get(key)` | Lettura fortemente consistente di un elemento |
| `put(item, condition?)` | Scrive un elemento, eventualmente solo se una condizione è vera |
| `update(key, {set, remove, add}, condition?)` | Modifica attributi; crea l'elemento se manca (salvo condizione contraria); restituisce l'elemento salvato |
| `delete(key, condition?)` | Elimina un elemento |
| `query({pk, sk?, index?, order, limit, after, filter})` | Una pagina di una partizione, per prefisso o intervallo della chiave di ordinamento, sulla tabella o su `gsi1`/`gsi2` |
| `scan({filter, limit, after})` | Una pagina dell'intera tabella, filtrata: la usa solo lo sweep dello scheduler sugli elementi di outbox non smistati, finché GSI2 non esiste (PR-21, [ADR-0028](../../docs/adr/0028-events-outbox-stream-router-and-audit-archive.md)); la PR-35 la rimuove |
| `transact(ops)` | Fino a 100 put, update, delete e controlli, tutto o niente |

Implementazioni: `MemoryKV` (`@openfatture/storage`, Node e browser: test, sviluppo locale, demo nel browser) e `DynamoKV` (`@openfatture/storage/dynamo`, la tabella conservata `Ledger`). L'archivio SQLite della distribuzione self-host si aggiunge con la PR-52.

## Semantica

È quella di DynamoDB, messa per iscritto perché ogni back end la segua:

- **Elementi**: stringhe `pk`/`sk` più attributi di primo livello. I numeri sono interi sicuri; i decimali sono stringhe ([ADR-0013](../../docs/adr/0013-money-as-decimal-strings.md)). I valori `undefined` nelle mappe vengono scartati. Le stringhe sono Unicode ben formato (nessun surrogato isolato), le chiavi delle mappe non sono vuote e i documenti hanno al massimo 32 livelli. Un elemento pesa al massimo 400 KB; una transazione ha al massimo 100 operazioni, una per elemento, e 4 MB tra put e valori aggiornati. Le chiavi degli indici e i limiti delle query rispettano le dimensioni delle chiavi (partizione 2 KB, ordinamento 1 KB). Un'operazione ha un solo tipo (put, update, delete o check). Una condizione ha al massimo 50 termini e 8 livelli di annidamento, e un aggiornamento cambia al massimo 100 attributi, di cui al massimo 25 con `add`; ogni espressione viene anche resa come la riceverebbe DynamoDB e tenuta nei suoi limiti (4 KB, 300 operatori), così entrambi i back end rifiutano le stesse richieste. `add` mantiene un numero intero sicuro: su un attributo non numerico, o oltre l'intervallo sicuro, fallisce come condizione dell'operazione (i suoi termini di guardia non contano nei 50). Le chiavi delle mappe non sono mai `__proto__`, `-0` viene salvato come `0`, e le condizioni leggono solo gli attributi propri di un elemento (mai `constructor` o `toString` ereditati da un oggetto JavaScript).
- **Condizioni** (`when.itemAbsent`, `when.eq('version', 3)`, `when.and(…)`, …): un attributo mancante è assente, quindi `ne` è vero e ogni altro confronto falso. Valori di tipo diverso non sono mai uguali.
- **Chiavi di ordinamento**: ordinate per byte UTF-8, quindi `é` viene dopo `z`.
- **TTL.** Un elemento il cui `ttl` (secondi epoch) è passato diventa subito invisibile a `get`, alle query sulla tabella e a quelle su GSI1, anche se DynamoDB può eliminarlo giorni dopo. GSI2 proietta solo le chiavi, quindi una query su GSI2 restituisce le chiavi di un elemento scaduto fino all'eliminazione: rileggi l'elemento con `get`. Un elemento scaduto occupa ancora la sua chiave per le condizioni: chi riusa una chiave in scadenza scrive un elemento nuovo e completo (put) con `when.expiredOr(when.itemAbsent, now)`: un aggiornamento manterrebbe i vecchi attributi e il `ttl` passato.
- **Pagine.** Una pagina termina dopo `limit` elementi valutati. `next` è presente ogni volta che la pagina si è fermata al limite, anche se non segue nulla, e i filtri si applicano dopo il limite: si itera su `next`, mai sul numero di elementi.
- **Indici.** `LEDGER_INDEXES` definisce GSI1 (proiezione `ALL`: tutti gli attributi, modificata nella PR-18) e GSI2 (`KEYS_ONLY`). Una query su un indice restituisce solo gli attributi proiettati (su GSI1, tutti), filtra solo su quelli e non è mai fortemente consistente. Nessuna query filtra sugli attributi chiave che interroga (`pk`/`sk`, o quelli dell'indice), e una chiave di partenza deve soddisfare la condizione sulla chiave di ordinamento. Lo stack Data crea gli indici da questa definizione, uno per deploy: GSI1 con la PR-18, GSI2 con la PR-26 (`LEDGER_GSIS` in `infra/src/ledger-indexes.ts`).
- **Errori.** `ConditionFailedError` (con gli indici delle operazioni fallite), `TransactionConflictError` (nulla è stato scritto, dopo un conflitto o un annullamento per capacità: riprovare), `TransactionInProgressError` (la stessa transazione è ancora in corso e può confermarsi: rileggere lo stato, mai ripeterla), `InvalidRequestError` (una regola qui sopra è stata violata; non è stato scritto nulla). Ogni argomento è validato prima di qualunque I/O, dallo stesso codice per ogni back end.

## Suite di contratto

`test/contract.ts` è l'unica definizione del comportamento descritto sopra. `test/memory.test.ts` la esegue su `MemoryKV`; `test/dynamo.test.ts` su DynamoDB Local quando `OPENFATTURE_DYNAMODB_ENDPOINT` è impostata. La CI la imposta (un service container `amazon/dynamodb-local` in `.github/workflows/check.yml`) e fallisce se manca. In locale:

```bash
docker run -d --rm -p 127.0.0.1:8000:8000 amazon/dynamodb-local:3.3.2
OPENFATTURE_DYNAMODB_ENDPOINT=http://127.0.0.1:8000 npm test -w @openfatture/storage
```

`createLocalLedger(endpoint)` (`@openfatture/storage/dynamo-local`) crea una tabella usa e getta con la forma del Ledger, entrambi gli indici compresi; la usano anche i test del repository dell'API.

## Da dove vengono le chiavi

Non da questo pacchetto: salva le chiavi che riceve. Il disegno delle chiavi del §4.5 sta in `apps/api/src/repo/keys.ts`, e una regola ESLint in `apps/api` rifiuta letterali di chiave, attributi chiave, scan e accessi diretti a DynamoDB in ogni altro punto dell'API.
