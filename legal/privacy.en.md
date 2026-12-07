# Privacy notice

This notice explains how OpenFatture processes the personal data of people who visit openfatture.com and of people who use the hosted service: the web app, the public API at api.openfatture.com and the documentation. It is given under art. 13 of Regulation (EU) 2016/679 (GDPR). The rules for using the service are in the [terms of service](/termini); cookies and browser storage are described in the [cookie notice](/cookie).

## Controller and contacts

In this notice "OpenFatture", "we" and "us" mean the entity that runs openfatture.com.

- Controller: {{controller.name}}
- Registered address: {{controller.address}}
- VAT number (partita IVA): {{controller.vat_number}}
- Contact for privacy and legal matters: {{controller.email}}
- Data protection officer (DPO): {{controller.dpo}}

## When we are controller and when processor

We are the **controller** of your account data, the records of your acceptances, technical data, the messages you send us and the company and fiscal profile of your business. This notice covers that data.

For the data you enter about your customers, your suppliers and the people in your team we are instead a **processor** (art. 28 GDPR): we process it on your behalf and on your instructions, and **you are the controller**. This processing is governed by the [data processing agreement (DPA)](/dpa). It covers in particular:

- customers and suppliers: name or company name, codice fiscale, partita IVA, address, PEC or codice destinatario, email;
- invoice lines and descriptions (free text), amounts, payment data (IBAN) and received invoices;
- people you invite to your company: email and role.

The data subjects are your customers, your suppliers and their contact people, and the members of your team. As controller, it is up to you to inform them (arts. 13 and 14 GDPR) and to answer their requests; if they contact us, we refer them to you. Do not enter special categories of data (art. 9 GDPR) or data relating to criminal convictions and offences (art. 10 GDPR) unless this is lawful and strictly necessary.

## Data we process as controller

- **Account**: email address (required), name (optional), language, time zone, sign-in events, optional two-factor authentication settings, the invite code used, if any (stored only as a hash).
- **Acceptances**: which version of the terms you accepted, your specific approval of the clauses of that version listed in its section 15 (arts. 1341 and 1342 c.c.) and which version of this notice you acknowledged, when (date and time) and how. At sign-up we record them with your user ID; for later acceptances in the app we also record a keyed hash (HMAC) of your IP address, never the address itself.
- **Technical data**: IP address and request data in logs (HTTP method, path without query parameters, request ID, response status, timing); security events of the web application firewall (AWS WAF).
- **Communications**: the messages you send to our contact address.
- **Company and fiscal profile**: name or company name, codice fiscale, partita IVA, address, tax regime, IBAN, PEC or codice destinatario. These are personal data when you are a natural person, for example a professional under the forfettario regime.

We do no marketing and no profiling, we do not sell data and we show no advertising.

## Purposes, legal bases and retention

| Purpose | Data | Legal basis | Retention |
| --- | --- | --- | --- |
| Creating and managing your account: sign-up (with an invite code while sign-up is by invitation), email verification, sign-in, two-factor authentication, service emails such as verification and sign-in codes | Account | Performance of the contract and pre-contractual steps: art. 6(1)(b) GDPR | For the life of the account; at closure we delete the sign-in user (email and sign-in data); invite codes are deleted 30 days after they expire |
| Providing the service: using your data as the issuer in the invoices and other documents you prepare with OpenFatture | Company and fiscal profile | Performance of the contract: art. 6(1)(b) GDPR | For the life of the account; after closure, only as contained in the fiscal originals (next row) |
| Keeping live fiscal originals (the XML sent to the SdI), SdI receipts and received invoices, also after the account is closed | Your data as issuer or recipient contained in these documents | Art. 6(1)(b) GDPR, also after the account is closed: the [terms](/termini) commit us to keep them for the period the law requires you to keep them (section 11.4 of the terms) | At least 10 years (art. 2220 c.c.; art. 39 d.P.R. 633/1972, which refers to art. 22 d.P.R. 600/1973), longer if you ask us in writing because the assessments for that period are not yet final; archive with an 11-year retention lock, then deletion by a scheduled procedure; earlier deletion if you ask us for it in writing after exporting them |
| Recording your acceptances of the terms, your specific approvals of the clauses listed in section 15 of the terms (arts. 1341 and 1342 c.c.) and your acknowledgments of this notice | Acceptances | Legitimate interest: art. 6(1)(f) GDPR | For the life of the account and then 10 years (ordinary limitation period, art. 2946 c.c.) |
| Protecting the service, preventing abuse and diagnosing faults | Technical data | Legitimate interest: art. 6(1)(f) GDPR | Request logs: 30 days; security events: for as long as needed to handle them |
| Keeping audit records of security-relevant actions and of the actions of our operators | The data that identify the recorded action and who performed it | Legitimate interest: art. 6(1)(f) GDPR | 11 years |
| Answering your messages and your requests to exercise your rights | Communications | Art. 6(1)(b) GDPR if the message concerns the service; art. 6(1)(c) GDPR for requests about your rights (arts. 12-22 GDPR); otherwise art. 6(1)(f) GDPR | For as long as needed to handle the request and to show that we handled it |
| Complying with legal obligations and requests from authorities | The data needed in each case | Legal obligation: art. 6(1)(c) GDPR | For the period set by the applicable law |

We do not base any processing on consent, so there is no consent to withdraw.

## Legitimate interests

Where we rely on legitimate interest, the interests pursued are:

- **security**: protecting the service, your data and that of other users, limiting abuse and finding the cause of faults;
- **proof of acceptances**: being able to show which version of the terms you accepted, that you specifically approved its clauses listed in section 15 (arts. 1341 and 1342 c.c.) and which notice you acknowledged, and defending our rights in a dispute; for this we record a keyed hash of the IP address, not the address;
- **audit records**: being able to reconstruct security-relevant actions and the actions of our operators;
- **communications**: answering messages that do not concern the contract.

You can object to this processing at any time (see "Your rights").

## Providing your data

- The email address is required to create the account and sign in: without it we cannot provide the service. The name and two-factor authentication are optional.
- While sign-up is by invitation (the pilot), signing up needs an invite code or an activation link.
- The profile data that FatturaPA requires for the issuer are needed to issue electronic invoices: without them you cannot issue invoices with the service.
- Accepting the terms and acknowledging this notice is required to use the service.
- Technical data are processed automatically when you use the website and the API: without them the service cannot work.

Providing your data is a contractual requirement, not a legal obligation towards us. The fiscal obligations to issue, send and keep invoices remain yours.

## Recipients

- **Amazon Web Services EMEA SARL** (Luxembourg): infrastructure provider (Amazon Cognito, Amazon DynamoDB, Amazon S3, Amazon SES, AWS Lambda, Amazon API Gateway, AWS WAF, Amazon CloudFront). It is our processor for the data we control and a sub-processor for the data we process on your behalf, under the AWS GDPR Data Processing Addendum.
- **Aruba PEC S.p.A.**: accredited intermediary for transmission to the SdI, only if you activate transmission through the intermediary. It is off by default and not available in the pilot unless the product says so. If you activate it, it receives the documents to be transmitted as our processor and as a sub-processor for the data we process on your behalf.
- **Sistema di Interscambio (SdI) of the Agenzia delle Entrate**: receives the invoices that are transmitted, by you with manual transmission or through the intermediary. It is a recipient by law and an independent controller, not our processor. In test mode (sandbox) nothing is sent to the SdI.
- **Public and judicial authorities**: when the law requires it.

Only our administrators have access to the production systems. We do not sell data and we do not disclose it to third parties for marketing or advertising.

## Transfers outside the European Economic Area

We store all data in the AWS region eu-south-1, in Milan. Amazon CloudFront, a global content delivery network, serves only the website's static files (code, styles, fonts, these legal pages): no account or invoice data passes through its caches. To deliver these files the network processes your IP address and the request, and may do so from locations outside the European Economic Area (EEA).

For any transfer outside the EEA by AWS, the European Commission's standard contractual clauses included in the AWS GDPR Data Processing Addendum apply (art. 46 GDPR). You can ask us for information about these safeguards and for a copy of them by writing to {{controller.email}}.

## Retention: details

- **Account closure**: before closing you can export everything; the company is locked; non-fiscal data (sessions, API keys, webhooks, drafts, products, test data) is deleted after 30 days; fiscal records are kept until the end of their retention period and then deleted by a scheduled procedure; the sign-in user (email and sign-in data) is deleted.
- **Live fiscal originals** (the XML sent to the SdI, SdI receipts, received invoices): at least 10 years (art. 2220 c.c.; art. 39 d.P.R. 633/1972, which refers to art. 22 d.P.R. 600/1973), longer if you ask us in writing because the assessments for that period are not yet final; we keep them in an archive with an 11-year retention lock and then delete them by a scheduled procedure, unless you ask us in writing to delete them earlier, after exporting them (section 11.4 of the terms).
- **Test-mode data, drafts, previews, voided documents and finalized documents never sent**: not locked; we delete them under lifecycle rules or when the account is closed.
- **Backups**: point-in-time recovery over a rolling 35-day window, and table exports deleted after about 90 days. Data deleted from the service disappears from backups within about 90 days.

The copy of the fiscal originals that we keep is not legally valid electronic conservation (conservazione elettronica a norma): OpenFatture does not provide that service. The Agenzia delle Entrate offers a free conservation service that you can join.

## Automated decisions and profiling

We do not take decisions based solely on automated processing that produce legal effects concerning you or similarly significantly affect you (art. 22 GDPR), and we do no profiling. The firewall automatically limits the number of requests per IP address: this is a technical security measure, not a decision about you. The fiscal defaults and the flags on uncertain rules that the product shows you are not tax advice: the choices and the correctness of your documents remain yours.

## Security

We apply technical and organisational measures under art. 32 GDPR, including:

- storage of all data in the AWS region eu-south-1 (Milan);
- encryption of data at rest with AWS KMS keys and encryption in transit with TLS;
- passwords handled by Amazon Cognito: OpenFatture never sees or stores them;
- email verification with a 6-digit code, optional two-factor authentication with any TOTP app, passwordless sign-in with a code sent by email;
- a web application firewall (AWS WAF) that limits requests per IP address;
- access to production systems restricted to our administrators;
- logs that avoid personal data where possible: query parameters and API keys are removed;
- a fiscal archive with a retention lock, and backups with point-in-time recovery.

In the event of a personal data breach, we notify the Garante and inform you in the cases and in the manner provided by arts. 33 and 34 GDPR. To report a vulnerability, follow the instructions in [security.txt](/.well-known/security.txt).

## Your rights

Within the limits and under the conditions of arts. 15-22 GDPR you have the right to:

- access your data and receive a copy (art. 15);
- have inaccurate or incomplete data rectified (art. 16);
- have your data erased (art. 17);
- obtain restriction of processing (art. 18);
- receive the data you provided to us in a structured, commonly used and machine-readable format, and transmit it to another controller (art. 20);
- object at any time, on grounds relating to your particular situation, to processing based on legitimate interest (art. 21): we stop, unless we demonstrate compelling legitimate grounds that override yours or the processing is needed to establish, exercise or defend legal claims;
- not be subject to decisions based solely on automated processing (art. 22): we take none.

### How to exercise them

You exercise many rights directly in the app: you can export your data at any time (XML, PDF, CSV, JSON), correct drafts and non-fiscal data, and close your account. For everything else write to {{controller.email}}. We answer without undue delay and in any case within one month, which may be extended by two further months in the cases set out in art. 12(3) GDPR. Requests are free of charge, except for manifestly unfounded or excessive requests (art. 12(5) GDPR). If we have reasonable doubts about your identity, we may ask for the information needed to confirm it (art. 12(6) GDPR).

### Limits for fiscal records

- Access to fiscal documents is provided through the export.
- A finalized invoice is not edited: it is corrected with a credit note (nota di credito).
- Fiscal originals (the XML sent to the SdI, SdI receipts, received invoices) are not erased before the end of the legal retention period, unless the law requires it or you ask us in writing to delete them earlier, after exporting them, under the [terms](/termini) and, for third-party data, the [data processing agreement](/dpa); in that case we delete them through a documented, audited procedure.
- For the data of your customers, suppliers and team members you are the controller: their requests must be addressed to you.

### Complaint

If you believe that the processing of your data infringes the GDPR, you can lodge a complaint with the Garante per la protezione dei dati personali ([www.garanteprivacy.it](https://www.garanteprivacy.it)) or with the supervisory authority of the Member State of your habitual residence, place of work or place of the alleged infringement (art. 77 GDPR). You may also bring the matter before a court.

## Cookies and browser storage

We use only strictly necessary cookies and browser storage: to keep you signed in, to complete sign-in and to remember language and theme. We use no analytics, profiling or advertising cookies and no third-party cookies. The details are in the [cookie notice](/cookie).

## Changes to this notice

We may update this notice, for example if our providers, the data we process or the purposes change. The version in force is identified by the date shown at the top of the page. When we publish a new version, we show it to you at your next sign-in and record your acknowledgment. If we intend to process your data for a purpose other than those described here, we will inform you beforehand (art. 13(3) GDPR).
