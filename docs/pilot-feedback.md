# Handling integration feedback during the pilot

The [company key console](../apps/docs/src/content/docs/en/api/keys.md) links to the existing pilot address. It opens the visitor’s own mail app, without a body, a subject or an attachment. The visitor can review a short diagnostic note and choose whether to include it. The product creates no ticket and sends no email. The pilot lead should verify mailbox delivery and assign a person to handle replies before inviting another cohort. There is no automated responder or promised response time.

## First reply

One person follows the conversation from first reply to resolution. Acknowledge the specific workflow and the impact. Ask for the smallest missing detail. Use the same language as the sender. A suitable reply to a missing result in Italian is

> Grazie per la segnalazione. Ho capito che dopo l’invio non riesci a capire se la richiesta è stata presa in carico. Prima di riprovare, controlla lo stato della fattura e i tentativi già registrati. Se hai il Request-Id della risposta, puoi indicarmelo insieme alla modalità e all’orario? Evita file, chiavi API e dati del cliente. Ti aggiorno dopo la verifica.

Only request an ID if it exists. The sender may have lost the connection before receiving a response. Avoid requesting a repeated live operation solely to generate a log.

## Triage and resolution

| Report | First action | Resolution evidence |
| --- | --- | --- |
| Ambiguous dispatch, duplicate concern or conflicting outcome | Route to the responsible operator. Reconcile the original attempt and receipt before discussing another action. | Confirmed invoice and attempt state, plus any open exception. |
| Integration error | Ask for business mode, operation, status, API version and a synthetic reproduction. Use an existing diagnostic note when available. | Reproduce with the [local test guide](../apps/docs/src/content/docs/en/api/testing.mdx) and cover the fix with a regression test. |
| Access or data isolation issue | Escalate through the private incident process. Treat the sender’s email address and request ID as insufficient proof of access. | Record the handling reference privately. Disclose no data from another company. |
| Missing capability or confusing documentation | Ask which task they wanted to finish and which workaround they use today. | Record an anonymised use case and a measurable acceptance criterion. |

The [request log](../apps/docs/src/content/docs/en/api/requests.md) is opt-in. The console lists entries for up to seven days. The company or account administrator uses their own session and chooses the same mode as the original call. A support conversation grants no access to the customer workspace. A copied note can outlive the log. Keep it in the private support conversation. Do not copy raw diagnostic notes, files, real invoices, tokens, customer details or email excerpts into GitHub.

Close the loop with what was observed, the affected version, what to do next and how to confirm the result. Distinguish a proposed fix, a merged change and a verified deployment. If the behaviour is intentional, point to the exact guide section and improve it where it caused confusion.
