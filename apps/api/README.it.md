# Servizio API

[English](README.md)

Fastify + TypeScript, eseguito come server HTTP locale o come handler AWS Lambda. Lo stesso processo serve due superfici:

- **`/v1`**, il contratto pubblico (descritto qui): problemi RFC 9457 in italiano o in inglese, ID di richiesta `req_`, un documento OpenAPI 3.1 versionato nel repository. In hosting è su `https://api.openfatture.com/v1`, dietro un WAF regionale.
- **`/api`**, le rotte storiche usate dall'attuale web app, invariate finché PR-57 non le ritira. La loro documentazione è in [inglese](README.md#legacy-api-http-contract).

## `/v1`: il contratto pubblico

Il plugin `/v1` si trova in `src/v1/` ed è registrato con il prefisso `/v1`. In hosting si raggiunge tramite la REST API `ApiV1` su `https://api.openfatture.com/v1` (vedi [infra/README.md](../../infra/README.md#public-v1-api)); in locale su `http://127.0.0.1:3001/v1`, anche attraverso il proxy Vite della web app. Un'installazione self-hosted serve gli stessi percorsi su `https://<host>/v1`.

| Metodo | Percorso | Credenziale | Risposta |
| --- | --- | --- | --- |
| GET | `/v1/me` | token di accesso della sessione o chiave API (nessuna emessa per ora) | `{object: "me", credential, user, locale}`: con quale credenziale si autentica la richiesta |
| GET | `/v1/meta/codes/{list}` | nessuna | Un elenco di codici FatturaPA (`tipo_documento`, `natura`, `regime_fiscale`, …) con etichette in italiano e in inglese e le sue fonti |
| GET | `/v1/meta/rules` | nessuna | I pacchetti di regole fiscali, come elenco. È uno stub: resta vuoto finché non esce il primo pacchetto |

**Contratto.** [`openapi/openapi.v1.yaml`](../../openapi/openapi.v1.yaml) è generato dagli schemi delle rotte (Zod 4 tramite `fastify-type-provider-zod`, emesso da `@fastify/swagger`) ed è versionato. Dopo aver modificato una rotta esegui `npm run openapi:gen` e committa il risultato; `npm run check` fallisce finché il file non è aggiornato. `npm run openapi:lint` esegue Spectral con le regole della casa in [`openapi/.spectral.yaml`](../../openapi/.spectral.yaml) (proprietà in snake_case, `operationId` in lowerCamelCase, `x-openfatture-scopes`, una risposta `default` problem+json, esempi, pattern per gli `id`, un ordinamento predefinito per ogni elenco paginato). La CI esegue anche `oasdiff breaking` rispetto al branch di base della pull request, in modalità bootstrap finché `main` non contiene il documento. Dentro `/v1` le modifiche sono solo additive: i client devono tollerare campi, valori di enum e codici di problema sconosciuti.

**Errori.** Ogni errore di `/v1`, compresi i percorsi sconosciuti (404) e gli errori di validazione, è `application/problem+json` (RFC 9457):

```json
{
  "type": "https://openfatture.com/docs/errors/authentication_required",
  "title": "Autenticazione richiesta",
  "status": 401,
  "detail": "Invia un token di accesso della sessione o una chiave API nell’intestazione Authorization.",
  "instance": "/v1/me",
  "code": "authentication_required",
  "request_id": "req_01JF9B6Z3V8Q4W2N7R5T0YXKCD",
  "retryable": false
}
```

I codici, lo stato HTTP, `retryable` e i testi in italiano e in inglese sono nel catalogo dei problemi, [`src/v1/errors/catalog.ts`](src/v1/errors/catalog.ts). I nuovi codici si aggiungono lì; un codice esistente non si rinomina mai. `title` e `detail` seguono `Accept-Language` (`en` predefinito, `it` supportato, la dashboard invia `it`) e `Content-Language` indica la lingua usata. I problemi sui singoli campi sono in `errors[]`, con un JSON Pointer nel corpo (`pointer`) o il nome del parametro (`parameter`); i messaggi grezzi di validazione non vengono mai restituiti. Alcuni problemi li produce API Gateway stesso, prima che la Lambda venga eseguita (un percorso sconosciuto fuori da `/v1/…`, con o senza `Authorization`, un blocco del WAF, il throttling dello stage, un corpo troppo grande, un errore o un timeout dell'integrazione e ogni altro errore del gateway): hanno la stessa forma e riportano `OpenFatture-Version` e `Content-Language: en`, ma sono sempre in inglese, non hanno `instance` e riportano l'ID di richiesta di API Gateway in `request_id` e in `x-amzn-RequestId` al posto di `Request-Id`. L'URL di `type` è un identificatore stabile; le pagine di errore corrispondenti arrivano con il sito della documentazione (PR-12, tracciato in [#16](https://github.com/mlenarciak/openfatture/issues/16)).

**Intestazioni.** Ogni risposta di `/v1` prodotta dall'API, comprese le richieste preliminari CORS, contiene `Request-Id` (`req_` seguito da un ULID; indicalo all'assistenza) e `OpenFatture-Version`. La versione `2026-12-01` è riservata e restituita in eco: ometti l'intestazione oppure invia quel valore; qualunque altro valore riceve `400 unsupported_version`. Le risposte sono `Cache-Control: no-store`.

**Autenticazione.** `Authorization: Bearer <token di accesso>` di `UsersV2`, lo user pool dello stack Identity (PR-15), negli stage che lo hanno, altrimenti del vecchio pool (il gestore dei token di sessione arriva con PR-19). Le chiavi API (`of_test_…`, `of_live_…`: 32 caratteri base62 più un codice di controllo CRC-32 di 6 caratteri base62) sono accettate come `Bearer` o come nome utente Basic (`curl -u of_test_…:`), ma nessuna viene ancora emessa (PR-29). Su ogni percorso di `/v1`, compresi quelli pubblici e quelli sconosciuti, una chiave nell'URL (query string o percorso) viene rifiutata con `400 api_key_in_query` e una credenziale `of_` con forma o codice di controllo errati con `401 api_key_malformed`, prima di qualsiasi ricerca o lettura dal database. Su una rotta autenticata, una chiave ben formata ma sconosciuta riceve `401 api_key_invalid`. I log delle richieste registrano solo il percorso, con le chiavi mascherate. Un token di sessione deve essere un token di accesso di quel pool e del suo client (`WebClientV2`) con lo scope `openid`, la stessa regola che l'authorizer dell'API HTTP applica a `/api`; `/api` resta sul vecchio pool fino a PR-57. Le variabili `COGNITO_V2_USER_POOL_ID` e `COGNITO_V2_CLIENT_ID` (entrambe o nessuna) attivano `UsersV2`; i trigger Cognito del pool (codice d'invito, e-mail in italiano e inglese) sono in `src/identity/` e descritti in [infra/README.md](../../infra/README.md#user-pool-usersv2). Una credenziale mancante o di tipo non supportato riceve `401 authentication_required`, un token non valido o scaduto `401 invalid_token`; ogni 401 contiene `WWW-Authenticate: Bearer realm="openfatture"`. In modalità demo locale (mai in produzione né in Lambda) `/v1` accetta il token letterale `demo`: `curl -H 'Authorization: Bearer demo' http://127.0.0.1:3001/v1/me`.

**CORS.** Solo le origini in `CORS_ORIGINS`. Metodi `GET`, `HEAD`, `POST`, `PATCH`, `DELETE`; intestazioni di richiesta `Authorization`, `Content-Type`, `Accept-Language`, `Idempotency-Key`, `OpenFatture-Version`, `OpenFatture-Company`, `OpenFatture-Mode`; intestazioni esposte `Request-Id`, `OpenFatture-Version`, `Content-Language`, `Idempotent-Replayed`, `RateLimit`, `RateLimit-Policy`, `Retry-After`, `Link`. Nessuna credenziale (cookie): le useranno solo le rotte `/v1/session/*` del gestore dei token, con una politica propria. La politica CORS storica di `/api` non cambia.

**Limiti.** In hosting l'ACL WAF `edge` blocca un IP dopo 2.000 richieste in 5 minuti (100 per `/v1/session*`) e lo stage limita a 100 richieste al secondo (picchi di 200); il limitatore in processo `@fastify/rate-limit` (120 al minuto per container) resta come rete di sicurezza sulle rotte `/v1` e risponde `429 rate_limited` con `Retry-After`. I suoi conteggi per container `x-ratelimit-*` non vengono inviati: tra più container Lambda non significano nulla, e le intestazioni `RateLimit` del contratto arrivano con il limitatore per chiave (PR-36).

**Percorsi.** In Lambda, Fastify serve solo la rotta che API Gateway ha riconosciuto. Un percorso che il gateway e il parser di URL di Fastify leggerebbero in modo diverso (segmenti `.` o `..`, in chiaro o codificati, oppure barre rovesciate, per esempio `/v1/%2e%2e/api/companies`) riceve `404 route_not_found` prima dell'autenticazione e di qualsiasi lettura dei dati: la REST API non raggiunge mai `/api` e l'API HTTP non raggiunge mai `/v1`.

**Fatture in Cloud.** La rotta di lettura `/api/integrations/fatture-in-cloud/companies` e le impostazioni `FIC_ACCESS_TOKEN` / `FIC_TENANT_ID` sono state rimosse: OpenFatture non chiama mai le API di Fatture in Cloud e la migrazione avviene solo tramite file ([ADR-0012](../../docs/adr/0012-no-fatture-in-cloud-api.md)). Il percorso ora risponde 404.
