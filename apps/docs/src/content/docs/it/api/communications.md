---
title: Copie e promemoria
description: Controlla il messaggio al cliente, salvalo nella posta di test e prepara una bozza per il tuo programma di posta dopo aver verificato il saldo.
sidebar:
  order: 4.81
---

Una fattura emessa può avere una copia di cortesia consegnata e un saldo ancora aperto. Segui separatamente i tre esiti. Queste operazioni non contattano il cliente. L’invio è sempre a cura di chi usa il programma di posta.

## Dalla fattura

Apri **Fatture** e scegli un documento emesso. In **Messaggi e cronologia** trovi la registrazione delle operazioni, dalla trasmissione al saldo. Gli orari indicano quando il sistema ha registrato il passaggio. Per incassi ed esiti esterni trovi anche la data dichiarata. Se la ricevuta è abbinata al tentativo puoi raggiungere i file direttamente dalla cronologia. Per recuperare altre righe usa **Mostra altre attività**.

Scegli il tipo di messaggio e la lingua. Premi **Anteprima messaggio** e controlla i dati. In prova salva il messaggio, poi torna in **Fatture → Posta di test**. In produzione, dopo la preparazione, premi **Scarica bozza (.eml)** dalla cronologia. Registra un esito esterno solo quando hai una prova. Il browser legge il file in locale e invia soltanto l’impronta.

## Permessi

Assegna `invoices:read` insieme a `communications:read` per leggere la corrispondenza. Con `communications:write` puoi anche verificare e preparare i messaggi, scaricare le tue bozze e registrare prove esterne. Per un promemoria serve sempre anche `collections:read`. Possono operare titolari, amministratori, approvatori e membri con i relativi permessi. Il commercialista può consultare lo storico. Le integrazioni richiedono chiavi aziendali con permessi espliciti. Sono escluse le chiavi di account, quelle degli agenti e le vecchie chiavi senza limiti.

## Prova una copia di cortesia

1. Prepara una fattura di test per un cliente sintetico con `email: "accounts@example.invalid"` e `courtesy_copy: true`. Simula la consegna (RC) o la mancata consegna (MC). La fattura deve essere emessa. Uno scarto, un esito incerto o un invio ancora in corso impediscono la preparazione.
2. Chiama `POST /v1/invoices/{id}/communications/preview` con `{"kind":"courtesy","language":"it"}`. Usa `en` per il testo inglese. Il titolo del documento resta in italiano. Verifica che `blocked` sia nullo. Mostra destinatario, oggetto, testo e indicazione dell’allegato prima di chiedere conferma.
3. Chiama `POST /v1/invoices/{id}/communications` con lo stesso tipo, la stessa lingua e il token appena verificato. Conferma soltanto dopo aver controllato entrambi i dati.

```json
{
  "kind": "courtesy",
  "language": "it",
  "review_token": "<review_token>",
  "recipient_reviewed": true,
  "content_reviewed": true
}
```

4. Controlla `status: "captured"` e `GET /v1/test_mail?kind=courtesy`. Il destinatario è un indirizzo sintetico `@example.invalid`. Dalla posta di test non si può scaricare un messaggio da inviare. Per controllare l’allegato usa il PDF di prova della fattura.
5. Leggi `GET /v1/invoices/{id}/communications?kind=courtesy`. Entrambi gli elenchi accettano `limit` e `cursor`. Il cursore vale per l’attività, l’ambiente, l’elenco e il tipo selezionati.

Se lo stesso operatore ripete la richiesta identica, riceve lo stesso ID con lo stato aggiornato. Ogni attività può preparare un messaggio per fattura e tipo al giorno, fino a 50 per ambiente secondo la data di Roma. Anche l’annullamento consuma la disponibilità. Con HTTP 409 aggiorna lo storico e ricontrolla i dati. Se la risposta si interrompe, verifica lo storico prima di creare altre richieste.

## Quando fermarsi

- La fattura deve avere un solo indirizzo email valido. Una modifica o la rimozione del cliente salvato blocca la preparazione. Non sostituire l’indirizzo nella richiesta e non correggere i dati di una fattura emessa. Per la copia deve essere attivo il relativo consenso. Una rinuncia esplicita blocca entrambi i tipi di messaggio.
- Per un promemoria usa `kind: "reminder"` sulle stesse operazioni. Verifica prima il [saldo aggiornato](/docs/it/api/collections/). La fattura deve essere consegnata e scaduta, con un residuo da incassare. Una sospensione, una nota di credito in attesa di esito o il saldo completo bloccano il promemoria. Il testo contiene il residuo e la scadenza, senza collegamenti o allegati.
- Un rimbalzo o un reclamo blocca nuove bozze per lo stesso indirizzo nell’attività e nell’ambiente selezionati. Il blocco non scade automaticamente. Chiarisci la causa prima di usare un altro canale.

## Passaggio al programma di posta

L’attività in produzione deve essere attiva, con partita IVA verificata e dati identificativi dell’emittente coerenti con la fattura. Il messaggio nasce con stato `prepared`. Solo la persona o la chiave che lo ha preparato può leggere `GET /v1/invoices/{id}/communications/{message}/draft` nella stessa giornata di Roma, finché valgono le condizioni verificate. OpenFatture ricontrolla accesso, blocchi, fattura, cliente salvato ed eventuale saldo. La copia contiene il PDF della fattura.

Scrivi il campo `eml` in ASCII senza modificare i fine riga CRLF. Verifica `bytes` e `sha256` prima di salvare il file in uno spazio privato. Per il PDF usa `attachment_sha256`. Apri la bozza in un programma affidabile che permetta di modificare i file email. Controlla mittente, destinatario, allegato e saldo aggiornato immediatamente prima dell’invio. Elimina le bozze superate. Non si può richiamare una copia già scaricata. Evita di registrare nei log il contenuto o gli indirizzi di download.

## Registra un esito

Usa `POST /v1/invoices/{id}/communications/{message}/observations` con la versione attuale e un esito verificato nel programma di posta. In prova usa una ricevuta sintetica. Conserva la prova originale separatamente.

```json
{
  "version": 1,
  "status": "sent",
  "observed_on": "2026-12-07",
  "evidence_reviewed": true,
  "evidence_sha256": "<SHA-256 della prova in esadecimale minuscolo>"
}
```

Registra prima `sent`, `failed` o `cancelled`. Solo per l’annullamento indica `evidence_sha256: null`. Dopo l’invio scegli `delivered`, `failed`, `bounced` o `complaint`. Un reclamo può seguire anche una consegna. Le date devono essere in ordine cronologico, dalla preparazione fino a oggi a Roma. Lo storico conserva operatore, impronta della prova e ora di registrazione. `delivery_verified` rimane falso. Questi esiti non modificano lo SdI o il saldo e non avviano altri invii.
