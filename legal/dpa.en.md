# Data processing agreement

This data processing agreement is an annex to the [terms of service](/termini) and forms an integral part of them. It governs the processing of personal data that we carry out on your behalf under Article 28 of Regulation (EU) 2016/679 (GDPR) when you enter personal data of third parties into OpenFatture: customers, suppliers, their contact people and the team members you invite. By accepting the terms you also accept this agreement.

## 1. Parties and roles

- **Controller**: you, that is the person or business that uses OpenFatture for their trade, business or profession.
- **Processor**: {{controller.name}}, with registered office at {{controller.address}}, VAT number (partita IVA) {{controller.vat_number}}, which runs OpenFatture ("OpenFatture" or "we").
- **Contacts**: {{controller.email}}. Data protection officer (DPO): {{controller.dpo}}.

This agreement does not cover the data we process as controller to run your account and the service (account data, acceptance records, technical data, company and fiscal profile): for those, the [privacy notice](/privacy) applies.

## 2. Subject matter, duration, nature and purpose

**Subject matter.** The processing of the personal data of third parties that you enter or import into OpenFatture, to the extent needed to provide you with the service described in the terms.

**Duration.** For as long as the terms are in force, that is until your account is closed, and afterwards for the time needed for the deletion described in section 11; for fiscal originals, at least 10 years in an archive with an 11-year retention lock, longer if you ask us in writing because the assessments for that period are not yet final, or less if you instruct us in writing to delete them earlier (section 11).

**Nature and purpose.** We process the data only to provide you with the service, through these operations:

- hosting: storage of the data you enter on the infrastructure described in section 6;
- drafting of invoices and other documents;
- validation of documents against the rules of the FatturaPA format;
- generation (rendering) of XML and PDF files;
- transmission to the Sistema di Interscambio (SdI) through the route you choose: manual (you download the XML, send it yourself, for example through the Agenzia delle Entrate portal, and then import the receipt) or through the accredited intermediary named in section 7, only if you activate it;
- archiving of copies of the fiscal originals, the SdI receipts and the received invoices;
- export of the data in XML, PDF, CSV and JSON format;
- test mode (sandbox), in which nothing is sent to the SdI and the outcomes are simulated.

We do not use the data for our own purposes: no marketing, profiling, advertising or sale of data. Archiving the copies is not legally valid electronic conservation ("conservazione elettronica a norma"): OpenFatture does not provide it and it remains your responsibility; the Agenzia delle Entrate offers a free service that you can join.

## 3. Types of data and categories of data subjects

Types of personal data:

- data of customers and suppliers: names or company names, codice fiscale, partita IVA, addresses, PEC or codice destinatario, email;
- invoice lines and descriptions (free text) and amounts;
- payment data (IBAN);
- received invoices;
- data of the members you invite to your company: email and role.

Categories of data subjects: your customers, your suppliers and their contact people; your team members.

Do not enter special categories of data (Article 9 GDPR) or personal data relating to criminal convictions and offences (Article 10 GDPR), for example in free-text descriptions, unless this is lawful and strictly necessary.

As controller you decide which data to enter; it is up to you to have a legal basis for the processing and to inform the data subjects (Articles 5, 6, 13 and 14 GDPR).

## 4. Documented instructions

We process the data only on your documented instructions, including with regard to transfers to third countries, unless Union or Member State law to which we are subject requires it; in that case we inform you before the processing, unless that law prohibits it on important grounds of public interest (Article 28(3)(a) GDPR).

Your instructions are:

- the terms of service and this agreement;
- the settings you choose in the product, including the route for transmission to the SdI;
- the actions that you and the team members you invite take in the app and through the API, including the webhooks you configure.

Further instructions must be sent in writing to {{controller.email}}; if they require functions that the service does not offer, they must be agreed between the parties. If we consider that an instruction infringes the GDPR or other data protection provisions, we inform you immediately.

## 5. Confidentiality

Access to production systems is restricted to the administrators of {{controller.name}}. We ensure that the persons authorised to process the data have committed themselves to confidentiality or are under an appropriate statutory obligation of confidentiality (Article 28(3)(b) GDPR).

## 6. Security measures

We take technical and organisational measures appropriate to the risk (Article 32 GDPR). The measures in place are:

| Area | Measure |
| --- | --- |
| Location of the data | all data is stored in the AWS region eu-south-1 (Milan, Italy) |
| Encryption | data at rest encrypted with AWS KMS keys; data in transit protected with TLS |
| User access | passwords handled by Amazon Cognito, which OpenFatture never sees or stores; email verified with a 6-digit code; optional two-factor authentication with a TOTP app; passwordless sign-in with a code sent by email |
| Access to systems | access to production systems restricted to the provider's administrators |
| API protection | web application firewall (AWS WAF) that limits requests per IP address |
| Fiscal archive | fiscal originals kept in Amazon S3 in an archive with a retention lock |
| Logs | request logs kept 30 days; query strings and API keys are removed |
| Backups | DynamoDB point-in-time recovery (rolling 35-day window) and table exports deleted after about 90 days |
| Test mode | nothing is sent to the SdI; the outcomes are simulated |
| Website | Amazon CloudFront serves only the website's static files; no account or invoice data passes through its caches |

You can strengthen the security of your account by turning on two-factor authentication and keeping your credentials and API keys safe. We may update the measures over time without reducing the overall level of protection.

## 7. Sub-processors

You give us a general written authorisation to engage the sub-processors listed here (Article 28(2) GDPR):

| Sub-processor | Seat | Activity | When |
| --- | --- | --- | --- |
| Amazon Web Services EMEA SARL | Luxembourg | cloud infrastructure in the eu-south-1 region (Milan): sign-in (Amazon Cognito), data (Amazon DynamoDB), files (Amazon S3), email (Amazon SES), API (AWS Lambda, API Gateway, AWS WAF) | always |
| Aruba PEC S.p.A. | Italy | accredited intermediary for the transmission of invoices to the SdI | only if you activate this route (off by default; in the pilot phase only if the product makes it available) |

We impose on each sub-processor, by a written contract, the same data protection obligations as set out in this agreement, and we remain liable to you for their performance (Article 28(4) GDPR).

**Changes.** We inform you in advance, with reasonable notice, of any addition or replacement of sub-processors, at the email address of your account or in the app. You may object on grounds relating to data protection by writing to {{controller.email}} before the change takes effect. We seek a solution in good faith; failing agreement, you may terminate the terms by closing your account, after exporting your data, without penalty.

**Recipients that are not sub-processors.** The Sistema di Interscambio of the Agenzia delle Entrate receives the invoices that are transmitted: it is a recipient by law and an independent controller, not one of our sub-processors. Nor are the systems, yours or third parties', to which you choose to send data through the API or webhooks our sub-processors.

## 8. Transfers outside the EEA

The data is stored in the European Union, in the AWS region eu-south-1 (Milan, Italy). We do not transfer data outside the European Economic Area (EEA) except on your instructions or through the authorised sub-processors, with appropriate safeguards (Articles 44-49 GDPR). Any transfer outside the EEA by Amazon Web Services is covered by the AWS GDPR Data Processing Addendum, which includes the standard contractual clauses adopted by the European Commission (Article 46 GDPR). Amazon CloudFront, a global content delivery network, serves only the website's static files and does not process account or invoice data.

## 9. Assistance to the controller

### Data subject requests

Taking into account the nature of the processing, we assist you by appropriate technical and organisational measures, insofar as this is possible, in responding to requests from data subjects (Articles 12-22 GDPR):

- access and portability: you can export the data at any time (XML, PDF, CSV, JSON);
- rectification: you can correct drafts and non-fiscal data in the app; a finalized invoice is not edited, it is corrected with a credit note (nota di credito);
- erasure: fiscal originals are not erased before the end of the retention period required by law, unless the law requires it or you give us a different instruction in writing (section 11); in that case we proceed through a documented, audited procedure.

If a data subject contacts us directly about data we process on your behalf, we forward the request to you without undue delay and do not respond on the merits without your instructions.

### Security, breaches and impact assessments

Taking into account the nature of the processing and the information available to us, we assist you in complying with the obligations of Articles 32-36 GDPR (security, notification and communication of breaches, impact assessment, prior consultation) by providing, on request, the information reasonably needed.

## 10. Personal data breaches

We notify you without undue delay after becoming aware of any personal data breach affecting the data we process on your behalf (Article 33(2) GDPR), at the email address of your account. The notification describes, as far as known, the nature of the breach, the categories and approximate number of data subjects and records concerned, the likely consequences, the measures taken or proposed, including to mitigate its effects, and the contact point for more information ({{controller.email}}). The information may be provided in phases. We take measures to contain the breach and mitigate its effects. Notification to the Garante per la protezione dei dati personali and communication to the data subjects (Articles 33 and 34 GDPR) are your responsibility, with our assistance.

## 11. End of the processing: return and deletion

- Return: at any time, and before closing your account, you can export all your data (XML, PDF, CSV, JSON).
- When the account is closed, the company is locked and non-fiscal data (sessions, API keys, webhooks, drafts, products, test data) is deleted after 30 days.
- Fiscal originals (XML transmitted to the SdI, SdI receipts, received invoices) are kept, on your instruction given by this agreement, for at least 10 years (art. 2220 c.c.; art. 39 d.P.R. 633/1972, which refers to art. 22 d.P.R. 600/1973), longer if you ask us in writing because the assessments for that period are not yet final, in an archive with an 11-year retention lock, and then deleted by a scheduled procedure. You may give us a different instruction in writing (Article 28(3)(g) GDPR), for example to delete them after exporting them: in that case we delete them through the documented erasure procedure, and you remain responsible for keeping them.
- Test data, drafts, previews, voided documents and finalized documents never sent are not locked and are deleted under automatic rules or at closure.
- Deleted data disappears from backups within about 90 days.

## 12. Information and audits

We make available to you the information necessary to demonstrate compliance with the obligations of Article 28 GDPR: this agreement, the description of the security measures, the list of sub-processors and, on written request, further reasonable information. We allow for and contribute to audits, including inspections, conducted by you or by an auditor mandated by you and bound by confidentiality (Article 28(3)(h) GDPR). An audit must be requested in writing to {{controller.email}} with reasonable notice and takes place at agreed times, without disrupting the service and without access to other customers' data; its costs are borne by you. Audits of sub-processors take place within the limits of their respective contracts.

## 13. Liability

Each party is liable under Article 82 GDPR. We are liable for the damage caused by processing only where we have not complied with the obligations of the GDPR specifically directed to processors or have acted outside or contrary to your lawful instructions; we are exempt if we prove that we are not in any way responsible for the event giving rise to the damage. Where both parties are responsible for the same damage, each is liable to the data subject for the entire damage and may claim back from the other the part corresponding to the other's responsibility (Article 82(4) and (5) GDPR). Any limitations of liability in the terms apply within the limits allowed by law and do not exclude liability for fraud or gross negligence (art. 1229 c.c.).

## 14. Term, changes and precedence

This agreement remains in force as long as the terms are in force and, after the account is closed, as long as we process data on your behalf, including the archive of fiscal originals. Changes follow the procedure set out in the terms. In case of conflict between the terms and this agreement on the protection of personal data, this agreement prevails.

## Annex: details of the processing

| Item | Details |
| --- | --- |
| Controller | you, the user who uses OpenFatture for their business or profession |
| Processor | {{controller.name}}, {{controller.address}}, partita IVA {{controller.vat_number}}; contacts: {{controller.email}}; DPO: {{controller.dpo}} |
| Subject matter | personal data of third parties that you enter or import into OpenFatture |
| Duration | term of the terms; after closure, the deletion times and the retention period of the fiscal originals set out in section 11 |
| Nature | hosting, drafting, validation, generation of XML and PDF, transmission to the SdI through the route you choose, archiving, export |
| Purpose | providing you with the electronic invoicing service described in the terms |
| Types of data | data of customers and suppliers (names, codice fiscale, partita IVA, addresses, PEC or codice destinatario, email); invoice lines, descriptions and amounts; IBAN; received invoices; email and role of team members |
| Data subjects | your customers, suppliers and their contact people; your team members |
| Special categories and criminal-offence data | not to be entered unless lawful and strictly necessary (Articles 9 and 10 GDPR) |
| Place of processing | AWS region eu-south-1 (Milan, Italy) |
| Sub-processors | Amazon Web Services EMEA SARL (Luxembourg); Aruba PEC S.p.A. (Italy), only if you activate the intermediary |
| Recipients by law | Sistema di Interscambio of the Agenzia delle Entrate, independent controller |
| Retention | non-fiscal data: deleted 30 days after closure; fiscal originals: at least 10 years in an archive with an 11-year retention lock and then deleted, longer if you ask us in writing because the assessments for that period are not yet final, earlier if you instruct us in writing to delete them (section 11); backups: about 90 days |
| Security measures | section 6 |
