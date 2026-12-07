# @openfatture/storage

[Italiano](README.it.md)

The key-value storage port of OpenFatture (roadmap PR-14, §4.5, [ADR-0006](../../docs/adr/0006-single-table-key-design.md); review finding ARCH-06). Entity logic lives above it, in the API's repository layer (`apps/api/src/repo`), so the back ends implement only seven operations and cannot drift:

| Operation | Meaning |
| --- | --- |
| `get(key)` | Strongly consistent read of one item |
| `put(item, condition?)` | Write an item, optionally only when a condition holds |
| `update(key, {set, remove, add}, condition?)` | Change attributes; creates the item when absent (unless the condition says otherwise); returns the stored item |
| `delete(key, condition?)` | Remove an item |
| `query({pk, sk?, index?, order, limit, after, filter})` | One page of a partition, by sort-key prefix or range, on the table or on `gsi1`/`gsi2` |
| `scan({filter, limit, after})` | One page of the whole table, filtered: only the scheduler's sweep of undispatched outbox items uses it, until GSI2 exists (PR-21, [ADR-0028](../../docs/adr/0028-events-outbox-stream-router-and-audit-archive.md)); removed by PR-35 |
| `transact(ops)` | Up to 100 puts, updates, deletes and checks, all or nothing |

Implementations: `MemoryKV` (`@openfatture/storage`, Node and browser: tests, local development, the in-browser demo) and `DynamoKV` (`@openfatture/storage/dynamo`, the retained `Ledger` table). The SQLite store of the self-host distribution joins in PR-52.

## Semantics

They are DynamoDB's, written down so that every back end follows them:

- **Items** are `pk`/`sk` strings plus top-level attributes. Numbers are safe integers; decimals are strings ([ADR-0013](../../docs/adr/0013-money-as-decimal-strings.md)). `undefined` map values are dropped. Strings are well-formed Unicode (no lone surrogate), map keys are non-empty, and documents nest at most 32 levels. An item is at most 400 KB, a transaction 100 operations, at most one per item, and 4 MB of puts and update values. Index keys and query bounds follow the key sizes (partition 2 KB, sort 1 KB). An operation has exactly one kind (put, update, delete or check). A condition has at most 50 terms and nests at most 8 levels, and an update changes at most 100 attributes, at most 25 of them by `add`; every expression is also rendered as DynamoDB receives it and held to its limits (4 KB, 300 operators), so both back ends refuse the same requests. `add` keeps a number a safe integer: on a non-numeric attribute, or past the safe range, it fails as the operation's condition (its guard terms do not count against the 50). Map keys are never `__proto__`, `-0` is stored as `0`, and conditions read an item's own attributes only (never `constructor` or `toString` inherited by a JavaScript object).
- **Conditions** (`when.itemAbsent`, `when.eq('version', 3)`, `when.and(…)`, …) see a missing attribute as absent: `ne` is true and every other comparison false. Values of different types are never equal.
- **Sort keys** order by UTF-8 bytes, so `é` sorts after `z`.
- **TTL.** An item whose `ttl` (epoch seconds) has passed is hidden at once from `get`, table queries and GSI1 queries, though DynamoDB may delete it days later. GSI2 projects keys only, so a GSI2 query returns an expired item's keys until the deletion: read the item back with `get`. An expired item still holds its key for conditions: a writer that reuses an expiring key puts a whole new item on `when.expiredOr(when.itemAbsent, now)` (an update would keep the old attributes and the past `ttl`).
- **Pages.** A page ends after `limit` evaluated items. `next` is set whenever a page stopped at the limit, even if nothing follows, and filters apply after the limit: loop on `next`, never on the item count.
- **Indexes.** `LEDGER_INDEXES` defines GSI1 (an `ALL` projection: every attribute, amended in PR-18) and GSI2 (`KEYS_ONLY`). An index query returns only projected attributes (on GSI1, all of them), may filter only on them, and is never strongly consistent. No query filters on the key attributes it queries (`pk`/`sk`, or the index's), and a start key must satisfy the sort-key condition. The Data stack creates the indexes from this definition, one per deploy: GSI1 with PR-18, GSI2 with PR-26 (`LEDGER_GSIS` in `infra/src/ledger-indexes.ts`).
- **Errors.** `ConditionFailedError` (with the failed operation indexes), `TransactionConflictError` (nothing written, after a conflict or a cancellation for capacity: retry), `TransactionInProgressError` (the same transaction is still running and may commit: read the state back, never repeat it), `InvalidRequestError` (a rule above was broken; nothing was written). Every argument is validated before any I/O, by the same code for every back end.

## Contract suite

`test/contract.ts` is the single definition of the behaviour above. `test/memory.test.ts` runs it on `MemoryKV`; `test/dynamo.test.ts` runs it on DynamoDB Local when `OPENFATTURE_DYNAMODB_ENDPOINT` is set. CI sets it (a `amazon/dynamodb-local` service container in `.github/workflows/check.yml`) and fails if it is missing. Locally:

```bash
docker run -d --rm -p 127.0.0.1:8000:8000 amazon/dynamodb-local:3.3.2
OPENFATTURE_DYNAMODB_ENDPOINT=http://127.0.0.1:8000 npm test -w @openfatture/storage
```

`createLocalLedger(endpoint)` (`@openfatture/storage/dynamo-local`) creates a throw-away table shaped like the Ledger, both indexes included; the API's repository tests use it too.

## Where keys come from

Nowhere in this package: it stores the keys it is given. The key design of §4.5 lives in `apps/api/src/repo/keys.ts`, and an ESLint rule in `apps/api` refuses key literals, key attributes, scans and direct DynamoDB access anywhere else in the API.
