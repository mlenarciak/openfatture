# Worker fatturapa

[English](README.md)

La Lambda che esegue per l'API il lavoro FatturaPA non fidato o pesante, **senza accesso ai dati** (piano §3.7, §5.1, SEC-12, roadmap PR-20). Il suo ruolo IAM non ha permessi su DynamoDB, Secrets Manager, KMS o S3: solo log e tracce X-Ray. I byte non fidati vengono letti qui, così un difetto di libxml2 WebAssembly (o, più avanti, dei lettori p7m e ZIP) non può arrivare ai dati di un cliente.

L'API la invoca in modo sincrono (`lambda:InvokeFunction` sul suo ARN e nient'altro); nessun altro ruolo o servizio può farlo. Tutto ciò che le serve viaggia nella richiesta e tutto ciò che restituisce è nella risposta. In locale e in self-hosting l'API chiama lo stesso handler nel proprio processo (`apps/api/src/server.ts`).

## Operazioni

| `op` | Cosa fa | Risposta |
| --- | --- | --- |
| `validate` | L0 (XSD 1.2.3/1.2.4, oppure FSM 1.0.2/1.0.3 per una fattura semplificata), L1 e L2 di un file passato come testo (`xml`) o come byte esatti (`xml_base64`), con gli `schemas` scelti dall’API o, per la radice `FatturaElettronicaSemplificata` riconosciuta dal parser, gli `simplified_schemas` facoltativi, `reception_date`, la data che la fattura non può superare (00403; l'API invia la data di invio, la prima ricezione possibile) e, se c'è, il `file_name` (00001) | `{ ok: true, report }`: `valid`, l'esito per schema, i problemi (al massimo 200, poi `truncated: true`), `file_bytes` |
| `render_check` | Genera l'XML di una fattura già derivata (`renderInvoice` di `@openfatture/fatturapa`) e lo valida | `{ ok: true, xml, report, warnings, changes }`, oppure `{ ok: false, error: 'render_failed', errors }` con i puntatori |
| `parse`, `unwrap`, `pdf` | Riservate al parser (PR-23), all'estrazione da p7m e XAdES (PR-42) e al PDF (PR-38) | `{ ok: false, error: 'not_implemented' }` |

Una richiesta malformata riceve `{ ok: false, error: 'invalid_request' }`. Il contratto è `src/contract.ts` (solo tipi: l'API lo importa senza caricare il worker). Un errore imprevisto fa fallire l'invocazione riportando solo il tipo dell'errore (`fatturapa-worker failed (TypeError)`): libxml2 e il renderer possono citare il documento nei loro messaggi, e il documento non finisce mai nei log.

## Limiti

1024 MB, 25 secondi, 20 esecuzioni concorrenti riservate (piano §4.9; i 30 s del piano sono ridotti perché il worker si fermi prima del suo chiamante, che API Gateway interrompe a 29 s). Un'invocazione sincrona porta al massimo 6 MB per direzione: l'API inoltra il file nella codifica in cui l'ha ricevuto (quindi la richiesta non supera mai il suo stesso evento) e un report elenca al massimo 200 problemi. libxml2 conserva solo i primi 64 errori di un file, senza calcolare gli altri, quindi un file con decine di migliaia di elementi errati non costa più di uno valido (`packages/fatturapa/src/libxml.ts`).

**Rischio residuo.** IAM tiene un parser compromesso lontano dai dati, non dalla rete né dalle richieste successive: il worker può uscire su Internet (nessuna VPC; una subnet isolata richiederebbe un endpoint X-Ray, circa 8 USD per zona al mese) e un ambiente di esecuzione già avviato serve le richieste successive, che portano file di altri chiamanti. Le difese sono l'irrobustimento di libxml2 (niente DTD, rete né entità esterne; SEC-04), la sandbox WebAssembly e il riciclo degli ambienti da parte di Lambda.

## Bundle

`src/bundle.ts` costruisce il codice della Lambda con esbuild, sia per lo stack App (`infra/src/fatturapa-worker.ts`) sia per il test del bundle: moduli ES con code splitting (libxml2-wasm avvia il suo WebAssembly con un `await` di primo livello, che un bundle in un solo file di un `import()` differito non completa mai), gli XSD vendorizzati incorporati come byte (`src/lambda.ts`; passano comunque il controllo sha256 di `references/sources.json`), nessuna source map e percorsi relativi al repository, così un commit produce sempre gli stessi byte e lo stesso hash dell'asset.

```bash
npm test -w @openfatture/fatturapa-worker   # operazioni, limite dei problemi e bundle reale
```
