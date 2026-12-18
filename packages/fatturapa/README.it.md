# @openfatture/fatturapa

[English](README.md)

Generazione del file FatturaPA e controlli equivalenti a quelli dello SdI, in Node e nel browser (PR-13). Il pacchetto trasforma una fattura calcolata da `@openfatture/domain` in un file `FPR12`. Controlla poi qualsiasi file FatturaPA come fa il Sistema di Interscambio (SdI) prima dell'invio: lo schema (L0), i controlli di contenuto che non richiedono banche dati dell'Agenzia delle Entrate (L1) e i codici di controllo degli identificativi (L2). Gli avvisi fiscali (L3) restano in `@openfatture/domain` (`derive`, `validateL3`).

Il pacchetto non invia nulla. Non fa chiamate di rete, e il validatore WebAssembly non contiene codice di rete.

## Moduli

| Modulo | Cosa fa |
| --- | --- |
| `render.ts` | `renderInvoice({ invoice, issuer, number, mode, transmission })`: la fattura calcolata, il profilo fiscale dell'emittente e il numero assegnato diventano FPR12. Restituisce l'XML, l'albero degli elementi, il puntatore JSON di ogni elemento (`pointers`), le modifiche del sanitizzatore (per l'anteprima) e gli avvisi, oppure errori con il puntatore al campo. |
| `test-mode.ts` | Il contrassegno della modalità test (SEC-02): `TEST_MODE_CAUSALE` e `hasTestModeMarker(tree)`. |
| `xml.ts` | Il modello a elementi e lo scrittore sicuro. Lo scrittore rifiuta nomi e caratteri non validi invece di emetterli, e lo stesso modello produce sempre gli stessi byte. |
| `validate-xsd.ts` | L0: libxml2 compilato in WebAssembly (`libxml2-wasm`, con versione esatta), caricato alla prima chiamata. |
| `validate-l1.ts` | L1 e L2; l'ID della regola è il codice SdI. Insieme a L0 (`validate-xsd.ts`), i validatori del pacchetto coprono 48 codici di errore SdI. |
| `validate.ts` | `validateInvoiceXml(xml, { schemas, ...context })`: L0 per ogni schema scelto, poi L1 e L2, con una sola lettura del file. |
| `schema-select.ts` | `selectSchema({ send_date, adapter, rules })`: XSD e regole SdI in base alla **data di ricezione prevista** (ARCH-10). |
| `transmission-profile.ts` | Il blocco `DatiTrasmissione` di ogni canale, e `prepareXml()`, la riscrittura usata dal `prepare()` del canale. |
| `filename.ts` | Le regole sul nome del file (00001) e l'assegnazione casuale dei 5 caratteri, con un primo carattere a scelta (FISC-11). |
| `references.ts` | Gli schemi inclusi nel repository e il loro elenco con le impronte, `references/sources.json`. |
| `rules.ts` | Il catalogo delle regole SdI, esportato in `catalogue/sdi-rules.json` per la documentazione. |
| `sdi-codes.ts` | Tutti i codici di errore dello SdI con la descrizione dello SdI stesso (Elenco controlli 2.1, o Allegato A 1.10 dove solo questo elenca il codice), una sintesi e un suggerimento in italiano e in inglese, compresi i codici di anagrafe e di firma: ciò che riporta la `Descrizione` di uno scarto. La sandbox (`@openfatture/providers`) risponde solo con questi codici. |

## Generazione del file

```ts
import { derive, rulePackFor, todayInRome } from '@openfatture/domain';
import { renderInvoice, selectSchema, validateInvoiceXml } from '@openfatture/fatturapa';

const today = todayInRome();
const { invoice } = derive(input, { profile, customer, rules: rulePackFor(today), today });
const result = renderInvoice({ invoice: invoice!, issuer: profile, number: 'FV-12/2026', mode: 'live' });
if (!result.ok) throw result.errors; // ogni errore: codice, messaggio IT/EN, puntatore (fattura o emittente) e percorso FatturaPA

const selection = selectSchema({ send_date: today, adapter: 'aruba', rules: rulePackFor(today) });
const report = await validateInvoiceXml(result.xml, { schemas: selection.validate_with, reception_date: selection.expected_reception_date, pointers: result.pointers });
```

- La radice è `p:FatturaElettronica`, con namespace `…/fatture/v1.2`, `versione="FPR12"` e `SistemaEmittente="OPENFATT"`. Nella v1 non si generano fatture FPA12 (pubblica amministrazione).
- **Mai un file non valido.** Ogni testo passa dal sanitizzatore del dominio adatto al suo elemento. Apostrofi tipografici, `€` e trattini diventano caratteri Latin-1 (`’` diventa `'`, `€` diventa `EUR`, `–` diventa `-`). Se il sanitizzatore non riesce a far rientrare un testo (troppo lungo, vuoto, o con lettere senza forma latina), il risultato è un **errore con il puntatore al campo**, e non si genera nulla. Lo stesso vale per un identificativo, un numero o un importo che non rispetta il suo tipo XSD: un codice riceve il messaggio del suo campo (`invalid_postal_code`, `invalid_tax_code`, …). Qui i testi non vengono mai tagliati, e un errore non ripete mai il valore rifiutato.
- **Modalità test** (SEC-02, ADR-0005): se la modalità non è esattamente `live`, la prima `Causale` è `TEST_MODE_CAUSALE`, "DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI"; una modalità diversa da `test` o `live` viene rifiutata. Cosa garantisce il contrassegno: chi apre il file legge che è un documento di prova, `prepareXml` non assegna a un file contrassegnato il trasmittente `aruba` o `self`, e `hasTestModeMarker(tree)` permette all'invio reale di rifiutarlo. Cosa non garantisce: `Causale` è testo libero, quindi lo SdI accetterebbe comunque un file contrassegnato caricato a mano fuori da OpenFatture.
- Il generatore rifiuta un documento `paper_health` (fuori dallo SdI), un cliente pubblica amministrazione e qualsiasi blocco `fatturapa_overrides` (vedi sotto).
- `ContattiTrasmittente` non viene mai scritto.

Scelte che lo schema lascia aperte, prese qui e documentate:

- Gli `altri_dati_gestionali` del documento vanno sulla riga 1, perché AltriDatiGestionali esiste solo sulle righe. I tipi legati a righe precise vanno dove lo SdI li legge: `INTENTO` (dichiarazione d'intento) su ogni riga con natura N3.5 e `INVCONT` su ogni riga con natura N2.1 (Elenco controlli 2.1, 00477). Se manca una riga di quella natura vengono rifiutati (`render.altri_dati_line_specific`), mai messi sulla riga sbagliata.
- Un codice articolo diventa `CodiceArticolo` con `CodiceTipo` `INTERNO`.
- Un pagamento con la modalità ma senza condizioni è `TP02` (pagamento completo), perché ha una sola rata per l'intero importo. Un pagamento senza modalità non scrive `DatiPagamento` e genera l'avviso `render.payment_omitted`.

## Profili di trasmissione

Il blocco `DatiTrasmissione` appartiene al canale (piano §4.2.1).

| Profilo | IdTrasmittente | ProgressivoInvio |
| --- | --- | --- |
| `neutral` (il file canonico) | il codice fiscale dell'emittente | le lettere e le cifre del numero, al massimo 10 |
| `self` (caricamento manuale, PEC) | il codice fiscale del trasmittente | indicato dal canale |
| `aruba` | `IT01879020517` (Aruba PEC S.p.A.); un altro ID o altri contatti danno l'errore 0094 | indicato dal canale, univoco, al massimo 10 caratteri |

`prepareXml(canonical, profile)` legge i byte canonici, sostituisce `IdTrasmittente` e `ProgressivoInvio`, toglie l'eventuale `ContattiTrasmittente` e lascia invariato ogni altro byte. Il codice fiscale viene scritto esattamente come indicato: uno con spazi o lettere minuscole viene rifiutato (`TransmissionProfileError`), mai corretto. Un file in modalità test non riceve mai il profilo `aruba` o `self` (motivo `test_mode`).

## Scelta dello schema (ARCH-10)

Il file XML dichiara il formato (`FPR12`, `FPA12` o `FSM10`). Lo SdI applica lo schema in vigore alla ricezione, secondo l'ora italiana. `selectSchema` restituisce lo schema ordinario e le regole SdI dell'ultimo giorno di ricezione previsto dal canale. `selectInvoiceSchemas` considera gli schemi del formato richiesto per tutti i giorni in cui il file può arrivare. Per FPR12 include anche lo schema ordinario richiesto dal canale.

Per esempio, con i due giorni di margine di Aruba un file affidato al canale il 9 gennaio 2027 può arrivare l'11 gennaio. L'XML ordinario deve superare la validazione con la 1.2.3 e la 1.2.4. Per il formato semplificato si verificano la 1.0.2 e la 1.0.3. Aruba dichiara la 1.2.3 per il formato ordinario fino a nuova conferma. Il canale diretto usa il giorno dell'invio per i file in uscita e l'istante di arrivo originale per quelli in ingresso. `needsRevalidation(atFinalize, atSend)` confronta due selezioni di schemi ordinari.

## Livelli di controllo e catalogo delle regole

| Livello | Codici |
| --- | --- |
| L0, file e schema | 00001, 00002 (dal registro di chi chiama), 00003, 00200 (con riga, colonna e percorso FatturaPA), 00201 (oltre 50 errori di formato) |
| L1, controlli di contenuto dello SdI | 00313, 00330, 00400, 00401, 00403, 00404 (registro proprio), 00409, 00411, 00413–00415, 00417–00425, 00427–00430, 00437, 00438, 00443–00445, 00460 (FSM10), 00471–00476 |
| L2, codici di controllo | 00300–00306: lo SdI cerca anche gli identificativi in Anagrafe tributaria, cosa che OpenFatture non può fare |

- I controlli aritmetici seguono gli algoritmi e le tolleranze dell'Elenco controlli 2.1. 00423 e 00421 passano se la differenza dal valore esatto è inferiore a 0,01, e 00422 se è inferiore a 1,00 per aliquota. Il confronto è con il valore non arrotondato, in virgola fissa BigInt. Il generatore invece **calcola con tolleranza zero**.
- 00471 usa l'elenco più ampio dei tipi documento dell'Allegato A 1.10. Se il file riporta solo il codice fiscale del cliente, il controllo confronta i dati del file. Lo SdI ricaverebbe la partita IVA dall'Anagrafe tributaria.
- 00404 e 00409 seguono l'Allegato A 1.10 e l'Elenco controlli 2.1: la chiave è quella del cessionario per SoggettoEmittente CC e per TD16–TD20, TD22, TD23, TD28 e TD29; una nota di credito (TD04, oppure TD08 nelle semplificate) si confronta solo con lo stesso tipo; due documenti si confrontano per data solo se entrambi hanno Art73 = SI.
- L2 controlla ogni identificativo così come è scritto: un numero valido con spazi o lettere minuscole non passa, perché lo SdI cerca il valore letterale.
- Un errore di schema non produce mai un secondo errore aritmetico: L1 salta ciò che non riesce a leggere. Ogni controllo L1 ha un costo lineare nella dimensione del file.
- Ogni segnalazione (`ValidationIssue`) contiene `code` (il codice SdI, uguale a `sdi_code`), il `message` e l'`hint` IT/EN della regola, il `fatturapa_path` (per esempio `/FatturaElettronica/FatturaElettronicaBody[1]/DatiBeniServizi/DettaglioLinee[3]/PrezzoTotale`, nella stessa forma da L0, L1 e dal generatore) e la fonte primaria. Un errore di schema ha anche un `detail` IT/EN (`XSD_REASONS`: formato, lunghezza, valori ammessi, tipo, elemento mancante o in più) e, in `params.detail_raw`, il messaggio inglese di libxml2 senza alcun valore del file. Con i `pointers` del generatore, ogni segnalazione riceve anche il `pointer` JSON del campo della fattura o del profilo. Le segnalazioni sull'intero file (00001–00003, un file illeggibile) non hanno percorso, e nessuna segnalazione ripete un valore del documento.
- `catalogue/sdi-rules.json` si genera da `src/rules.ts` (`npm run catalogue:gen -w @openfatture/fatturapa`). Alimenta le pagine della documentazione, una per codice di scarto (PR-60). Un test fallisce se il catalogo non è aggiornato. I suoi `fatturapa_paths` sono modelli: relativi all'elemento radice, senza indici. Le tolleranze sono in italiano e in inglese.

## Riferimenti inclusi

`references/` contiene i byte ufficiali degli XSD FPR12/FPA12 1.2.3 e 1.2.4, VFSM10 1.0.2 e 1.0.3, gli schemi delle ricevute MessaggiTypes 1.1 (PA) e MessaggiFatturaTypes 1.0 (B2B), e lo schema W3C della firma che importano. `sources.json` registra per ogni file URL, data di scaricamento, dimensione e sha256. Il campo `pa_url` dello schema ordinario identifica la pubblicazione FPA12, identica byte per byte. Il validatore legge il formato dall’elemento radice e cita la pubblicazione corrispondente in caso di errore dello schema. Registra inoltre come metadati le specifiche del formato FatturaPA 1.4 e 1.5, l'Elenco controlli 2.0 e 2.1, l'Allegato A 1.9.1 e 1.10 e le specifiche SdI 1.8.4 e 1.8.5. Un file con dimensione o sha256 diversi viene rifiutato durante l'esecuzione, nei test e da `scripts/sdi-preflight.py`. Gli import degli schemi puntano solo a questi file, e non c'è alcun ripiego sulla rete. `docs/references/fatturapa` mantiene copie identiche byte per byte della 1.2.3 e dello schema della firma, per il preflight SdI e per il generatore delle liste di codici.

Se un bundle sposta i file, indica da dove leggerli con `setReferenceLoader()`. Di default vengono letti accanto al modulo: con `node:fs` per un URL `file:`, con `fetch` nel browser.

## Fixture e oracolo in CI

`npm run fixtures:gen -w @openfatture/fatturapa` scrive `test/fixtures/`:

- `golden/`: tutti i casi di riferimento della PR-09 che si calcolano senza errori (forfettario da 1.500 euro con ogni variante di U-19, U-03, U-02 e U-06, i casi della soglia del bollo, la riga negativa, la dicitura 2027, la SRL al 22%, la nota di credito), più i casi cliente estero, privato, PEC, aliquote miste, dichiarazione d'intento (INTENTO sulla riga N3.5), modalità test e Aruba;
- `l1/`: un file errato preparato a mano per ogni codice coperto, ognuno ottenuto da un file di riferimento con una sola modifica;
- `fsm/` copre il formato semplificato in entrambe le versioni. `rf21.xml` supera la verifica dello schema a partire dalla 1.0.3.
- `schema/`: RF21 (valido solo con la 1.2.4) e i testi grezzi della revisione del repository (`L’Officina`, `€`, un trattino lungo, una via di 64 caratteri, un nome di 81 caratteri), che lo XSD rifiuta e il generatore corregge o rifiuta;
- `manifest.json`: l'esito **dichiarato** per ogni schema e i codici SdI che ogni file deve produrre.

I test unitari confrontano con il manifest il validatore WebAssembly e i controlli L1. `npm run fatturapa:oracle` (in CI) e `tests/integration/test_fatturapa_oracle.py` confrontano con lo stesso manifest Python lxml, quindi i due motori devono dare lo stesso esito su ogni file. L'oracolo fallisce se lxml manca, perché un controllo che non ha verificato nulla non deve mai passare. Un test a proprietà (fast-check) genera fatture forfettarie e SRL valide a caso, comprese righe negative, per un cliente impresa o privato, in modalità test o live, e richiede che ognuna sia valida con entrambi gli XSD e senza segnalazioni L1.

## Sicurezza

- Niente DOCTYPE, niente entità, niente rete: un DOCTYPE viene rifiutato prima della lettura (anche in UTF-16), e il parser usa `NONET` e `NO_XXE`.
- I file oltre 5 MB (il limite SdI) vengono rifiutati (00003). L1 ha un costo lineare, anche sul contenuto che lo schema ha saltato dopo il primo errore.
- Commenti e istruzioni di elaborazione vengono ignorati quando il documento diventa un albero di elementi.
- Il modulo WebAssembly pesa circa 1 MB (sotto l'obiettivo di 2 MB) e si carica solo alla prima lettura o validazione.

## Non ancora disponibile

- I blocchi `fatturapa_overrides` (`DatiDDT`, `Allegati`, …) vengono rifiutati da `derive()` e dal generatore finché ogni blocco non avrà il tipo del suo frammento XSD.
- La lettura delle fatture ricevute, l'estrazione da p7m e XAdES e le ricevute arrivano con la PR-23, dentro il worker fatturapa (PR-20).
