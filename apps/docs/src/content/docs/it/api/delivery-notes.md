---
title: DDT e spedizioni
description: Prepara ed emetti il documento di trasporto per una vendita nazionale, registra la partenza e controlla le quantità residue.
sidebar:
  order: 4.13
---

Il documento di trasporto (DDT) registra una spedizione. Ha una numerazione annuale separata e non genera fatture, crediti o invii allo SdI. Consulta la [guida della Camera di commercio di Torino](https://www.to.camcom.it/321-il-documento-di-trasporto-ddt) su soggetti, beni, tempi, numerazione e consegna della copia. Verifica il tuo caso con il commercialista. L’impresa resta responsabile dell’originale, della consegna e della conservazione.

## Configura il magazzino

Usa una sola attività e modalità. Inizia con una [S.r.l. di prova](/docs/it/api/first-sale/) e un cliente italiano con partita IVA già salvato. Il registro gestisce le vendite nazionali ordinarie di S.r.l. o S.r.l.s. RF01 con IVA immediata al 4%, 5%, 10% o 22%. Mantieni la procedura abituale per resi, conto deposito, esenzioni e operazioni estere.

| Attività | Permessi dell’azienda |
| --- | --- |
| [Elenco](/docs/it/api/operations/list-delivery-notes/) o [dettaglio](/docs/it/api/operations/retrieve-delivery-note/) di prezzi, soggetti, trasporto e quantità | `delivery_notes:read`. Ciascuno degli altri due permessi DDT include la lettura. |
| Preparare o modificare una bozza | `delivery_notes:write` e `customers:read` |
| Annullare la bozza | `delivery_notes:write` |
| Assegnare il numero DDT | `delivery_notes:issue` e `customers:read` |
| Registrare la partenza o il mancato utilizzo | `delivery_notes:issue` |

Titolare, amministratori e responsabili della fatturazione possono operare. Il commercialista può leggere. I collaboratori richiedono permessi espliciti. Emissione e preparazione sono indipendenti. Anche le chiavi aziendali richiedono permessi espliciti. Agenti, vecchie chiavi senza limiti, lettori e chiavi di account non hanno accesso al registro. I soli permessi DDT non danno accesso alle fatture.

## Usa il registro di magazzino

Apri **DDT** per l’azienda selezionata. Filtra per stato o mese oppure inserisci il riferimento ordine o il numero DDT esatto e premi **Applica filtro**. **Da fatturare** mostra le partenze con merce ancora disponibile. Continua alla pagina successiva anche se quella attuale è vuota.

1. Apri una bozza. Verifica cedente, cessionario, indirizzo di consegna, vettore, data e beni. Il prossimo numero è una proposta. Un collega potrebbe usarlo prima di te.
2. Scegli **Emetti DDT**. Verifica la numerazione dedicata e conferma che la merce debba ancora partire. Controlla il numero proposto. Se un collega lo ha utilizzato, aggiorna il DDT e ripeti il controllo.
3. Stampa il DDT emesso. Scegli **Registra partenza** soltanto quando la merce è effettivamente partita. Usa **Annulla DDT inutilizzato** per un documento numerato mai usato. Scegli il file di prova e conferma i fatti. Il browser invia l’impronta del file. Conserva l’originale nel tuo archivio.
4. Dopo la partenza trovi le quantità impegnate e disponibili su ogni riga. Anche le bozze di fattura impegnano le quantità. Apri **Registro e impronte** per confrontare le impronte di spedizione, versione e prova.

Un addetto alle spedizioni con il solo permesso `delivery_notes:issue` può registrare la partenza per un DDT numerato. Per assegnare i numeri occorre anche leggere i clienti salvati. I permessi DDT non danno accesso alle fatture o alla rubrica.

## Prepara una bozza nel browser

Scegli **Nuovo DDT**. Usa un codice ordine senza dati personali e seleziona un’impresa italiana salvata. Trovi l’indirizzo del cliente nel luogo di consegna. Sostituiscilo per un magazzino, una filiale o un’altra destinazione. Cambiando cliente sostituisci questo indirizzo.

Inserisci colli e imballaggio. Per un vettore esterno aggiungi anche ragione sociale, partita IVA e indirizzo. L’ora facoltativa di partenza si riferisce alla data di consegna e al fuso di Roma. Evita orari saltati o ripetuti al cambio dell’ora. Aggiungi fino a 50 righe di beni con unità di misura, prezzi al netto dell’IVA e aliquote esplicite. Scegli **Salva bozza DDT**.

Verifica i dati salvati prima dell’emissione. **Modifica bozza DDT** sostituisce la spedizione senza numero e conserva il riferimento ordine. Se perdi la risposta al salvataggio, cerca il riferimento originale prima di usarne un altro. Se i dati del cliente sono cambiati, selezionalo di nuovo. Se un collega modifica o emette la bozza, ricarica e controlla la versione aggiornata.

## Prepara e controlla

[POST /v1/delivery_notes](/docs/it/api/operations/register-delivery-note/) riserva un `reference` univoco per azienda e modalità. Usa un codice ordine senza dati personali. Sostituisci `cus_…` e la data di esempio. Scegli oggi nel fuso di Roma o un giorno futuro per la consegna prevista.

```json
{
  "reference": "ORDER-2026/01",
  "details": {
    "date": "2026-12-07",
    "customer": "cus_…",
    "lines": [
      {
        "description": "Quaderno A4",
        "quantity": "10",
        "unit": "PZ",
        "unit_price": "1.50",
        "vat_rate": "22.00"
      }
    ],
    "shipping": {
      "cause": "sale",
      "transport_by": "seller",
      "packages": 1,
      "appearance": "Cartone",
      "destination": {
        "street": "Via degli Esempi",
        "street_number": "3",
        "postal_code": "20100",
        "city": "Milano",
        "province": "MI"
      }
    }
  }
}
```

- Per ogni riga di beni, da 1 a 50, indica descrizione, quantità positiva, unità di misura, prezzo unitario netto positivo e aliquota IVA. Puoi indicare il codice articolo in `item_code`.
- Scegli `seller` (cedente), `buyer` (cliente) o `carrier` (vettore). Solo il terzo caso richiede e accetta `carrier` con `name`, `vat_number` e `address` italiano. Controlla destinazione, aspetto e colli. Puoi indicare `freight` (`prepaid` o `collect`), `weight_kg` e `starts_at` con lo scarto da UTC per quel giorno a Roma.
- Per [modificare](/docs/it/api/operations/revise-delivery-note/) invia `version`, `state_sha256` e tutto `details`. Per [annullare](/docs/it/api/operations/cancel-delivery-draft/) una bozza invia i primi due campi e `discard_unissued: true`. Il documento annullato resta nel registro. Se cambiano il profilo o il cliente salvato devi ripetere il controllo.

## Emetti prima della partenza

Nel giorno previsto ricarica la bozza. Verifica che l’azienda riservi la numerazione annuale `OF-DDT-YYYY-000001` a OpenFatture e che nessun altro sistema la utilizzi. In produzione serve un’azienda attiva sul canale diretto. Verifica beni, date e indirizzi e [conferma il numero](/docs/it/api/operations/issue-delivery-note/) con i valori letti. Conferma solo i fatti che hai verificato.

```json
{
  "version": 1,
  "state_sha256": "<state_sha256>",
  "expected_number": "OF-DDT-2026-000001",
  "reviewed": true,
  "before_departure": true,
  "dedicated_series_checked": true
}
```

Il numero è definitivo. Non partono automaticamente PDF, messaggi al cliente o prenotazioni del vettore. Consegna al destinatario i documenti previsti. Dopo la consegna dei beni [registra la partenza](/docs/it/api/operations/record-delivery-dispatch/) con gli ultimi `version` e `state_sha256`, `action: "dispatched"`, `evidence_checked: true` ed `evidence_sha256` della prova che conservi. L’eventuale orario di partenza deve essere trascorso. Per un DDT emesso e mai utilizzato indica invece `cancel_unused` con la prova. La partenza registrata è definitiva. Il servizio registra la dichiarazione senza autenticare la firma.

## Stampa il DDT per il vettore

[GET /v1/delivery_notes/{id}/pdf](/docs/it/api/operations/retrieve-delivery-note-pdf/) richiede `delivery_notes:read`. Leggi il DDT, controlla lo stato e richiedi la versione verificata, per esempio `?version=2&redirect=false`. Con `412`, ricarica il documento e verifica la nuova versione prima della stampa. Cedente, cliente, destinazione, vettore, quantità e impronta dei dati provengono dalla spedizione salvata. Il PDF esclude prezzi, importi della fattura, recapiti e prove della riconciliazione. Prove, bozze e DDT annullati riportano un avviso su ogni pagina.

Sul servizio ospitato scarica il file dal collegamento valido cinque minuti senza inoltrare le credenziali e confronta l’impronta SHA-256 del file con `sha256`. L’impronta a piè di pagina identifica i dati salvati a prescindere da lingua e impaginazione. In locale puoi ricevere direttamente il PDF. Scaricare il file non registra la partenza. Le copie già stampate o scaricate non si aggiornano. Verifica stato e versione prima della consegna. Sostituisci le copie superate e tieni riservato il collegamento al file.

## Recupera e riconcilia

- Se perdi la risposta, ripeti la richiesta identica con lo stesso utente o chiave. Ricevi lo stato corrente anche dopo altri passaggi. Una richiesta incompatibile restituisce `409 delivery_note_conflict`. Rileggi prima di procedere.
- Usa `GET /v1/delivery_notes?available=true&month=2026-12` e segui i cursori anche nelle pagine vuote. La disponibilità inizia con la registrazione della partenza. Confronta per riga `quantity`, `committed` e `remaining`. Una quantità impegnata può essere ancora in bozza.
- L’[esempio di fattura differita](/docs/it/guides/srl/) mostra numeri e righe nel file XML.

## Prepara una bozza differita dal registro

Apri un DDT con partenza registrata e quantità disponibili. In **Prepara fattura differita**, indica un riferimento di fatturazione univoco. L’elenco propone altre spedizioni dello stesso mese allo stesso cliente salvato. Usa **Aggiungi DDT**, scegli le righe e specifica le quantità da fatturare ora. Ogni DDT incluso richiede almeno una riga selezionata. Controlla le quantità residue prima di proseguire.

Scegli **Anteprima TD24**. Verifica data, corrispondenza tra righe dei DDT e righe della fattura, cliente, IVA e totale. L’anteprima non impegna quantità. Se modifichi la selezione, ripeti il controllo. Conferma la verifica dei documenti e scegli **Crea bozza TD24**. Questa operazione impegna le merci e crea una sola bozza senza numero. Aggiungi le eventuali istruzioni di pagamento e controlla la vendita prima dell’emissione.

Servono `delivery_notes:write`, `invoices:write` e `customers:read`. Con i permessi di lettura sui DDT e sulle fatture, **Fatture collegate** mostra le bozze o fatture che impegnano le quantità e le prenotazioni liberate. Per lo stato fiscale apri la fattura. Se la conferma si interrompe, consulta l’elenco o riprova con la stessa selezione e lo stesso riferimento. Attendi di conoscere il primo esito prima di avviare un’altra richiesta con un nuovo riferimento.

## Controlla la fattura collegata

Apri la bozza da uno dei DDT. In fattura trovi numeri e date dei DDT con le rispettive righe di fattura. **Verifica DDT collegati** legge e controlla l’impegno originale prima di mostrare i collegamenti al magazzino. Servono sia `invoices:read` sia `delivery_notes:read`. Chi può leggere solo le fatture vede i riferimenti sul documento senza richieste al magazzino.

Con i permessi di modifica delle bozze e lettura dei clienti puoi controllare il cliente, cambiare le condizioni di pagamento, scegliere il sezionale prima della numerazione e aggiungere note. Per correggere il recapito modifica prima la scheda cliente, poi riapri la bozza e ricontrolla l’anteprima. La data di consegna e i beni restano fissi. Chi si occupa dell’emissione senza permessi di modifica può controllare la bozza salvata. In produzione, numerazione e invio richiedono permessi e conferme distinte con numero, data, totale e impronta del documento. Questo percorso in produzione è disponibile per le vendite di beni in RF01 create dal registro DDT. Le altre TD24 restano escluse.

In modalità test, quando elimini una bozza senza numero o annulli una fattura idonea, la finestra di conferma indica che le quantità saranno liberate. Dopo l’operazione controlla lo storico e i residui dei DDT. Queste azioni non sono disponibili nel browser in produzione.

## Riunisci due consegne in una TD24

1. Registra la partenza del primo esempio. Prepara un secondo DDT con riferimento ordine diverso, stesso cliente, beni, quantità e mese e il prossimo numero DDT. Registra la seconda partenza. Leggi ID, versione e `state_sha256` aggiornati per entrambi. Scegli un nuovo riferimento per il riepilogo.
2. [Controlla l’anteprima](/docs/it/api/operations/preview-delivery-billing/) con `delivery_notes:read`, `invoices:read` e `customers:read`. Sostituisci ID, versioni e impronte di esempio. La selezione usa 4 pezzi su 10 del primo DDT e tutti i 10 del secondo.

```json
{
  "reference": "DEC-001",
  "notes": [
    {
      "id": "<first_id>",
      "version": 3,
      "state_sha256": "<first_state_sha256>",
      "lines": [{ "line": 1, "quantity": "4" }]
    },
    {
      "id": "<second_id>",
      "version": 3,
      "state_sha256": "<second_state_sha256>",
      "lines": [{ "line": 1, "quantity": "10" }]
    }
  ]
}
```

3. Controlla numeri DDT, cliente salvato, data dell’ultima consegna, righe in `document.references.delivery_notes`, imponibile di 21,00 €, IVA di 4,62 € e totale di 25,62 €. Verifica i residui di 6 e 0 pezzi. L’anteprima non impegna quantità. Puoi indicare `series` e `payment` prima dell’anteprima.
4. [Conferma](/docs/it/api/operations/create-delivery-billing/) con `delivery_notes:write`, `invoices:write` e `customers:read`. Ripeti la selezione identica aggiungendo `review_sha256` dell’anteprima, `expected_total` uguale a `document_total` e `documents_checked: true`. In `invoice` ricevi l’ID dell’unica bozza. In fattura trovi il collegamento inverso in `origin_deliveries.id`. La bozza resta senza numero fiscale. Verifica l’emissione separatamente.
5. [Consulta l’impegno](/docs/it/api/operations/retrieve-delivery-billing/) o [elenca gli utilizzi del DDT](/docs/it/api/operations/list-delivery-billings/) con `delivery_notes:read` e `invoices:read`. Lo stato fiscale e la consegna sono nella fattura collegata. Ogni utilizzo riporta il residuo in quel momento. Rileggi il DDT per il saldo aggiornato.

### Limiti e rettifiche

- Fino a 20 DDT distinti e 200 righe per richiesta. Per ogni DDT indica in ordine crescente i numeri originali delle righe. Le consegne devono essere dello stesso mese e riguardare lo stesso cedente e cliente salvato. La bozza usa la data dell’ultima consegna. Per tempi e applicabilità consulta la [guida TD24](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf#page=26).
- Per un utilizzo parziale scegli una quantità con imponibile esatto al centesimo. Anche il residuo deve avere valore positivo. Eviti così un centesimo in più dividendo una riga. Per l’intero residuo valgono gli arrotondamenti abituali.
- Se perdi la risposta di conferma, ripeti la richiesta con lo stesso utente o chiave e lo stesso corpo. Se i dati sono cambiati ripeti il controllo. Una seconda richiesta concorrente non può impegnare gli stessi pezzi. Dopo una variazione del cliente rivedi la bozza prima di numerarla.
- Origine, identità del cliente, beni, data, riferimenti DDT e importi restano fissi. Puoi correggere il recapito o le condizioni di pagamento in bozza dopo il controllo. Riapertura, scarto SdI o nuovo tentativo mantengono l’impegno. Solo l’eliminazione della bozza senza numero o l’annullamento consentito della fattura liberano le rispettive quantità. Per entrambe le operazioni occorre `delivery_notes:write` oltre al normale permesso sulla fattura. Il riferimento rimane occupato.
