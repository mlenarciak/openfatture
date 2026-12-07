# Terms of service

## 1. Parties and scope

These terms govern the contract between {{controller.name}}, with registered address at {{controller.address}}, VAT number (partita IVA) {{controller.vat_number}} ("OpenFatture" or "we"), and you, the user of the hosted service at https://openfatture.com, including the public API at https://api.openfatture.com and the [documentation](/docs/en/).

The service is intended for professionals and businesses acting for their trade, business or profession, and for developers who integrate the API for their own trade. It is not designed for consumers. By accepting these terms you declare that you use the service for your trade, business or profession and, if you act on behalf of a business or an organisation, that you have the power to bind it.

The contract consists of these terms and the data processing agreement ([DPA](/dpa)), which is an integral annex to them. The [privacy notice](/privacy) and the [cookie notice](/cookie) describe how we process personal data and how we use cookies and browser storage. The Italian text is the reference text; the English text has the same content.

## 2. The service

OpenFatture is an electronic invoicing service in the FatturaPA format, through the Sistema di Interscambio (SdI) of the Agenzia delle Entrate, designed for Italian freelancers and small businesses, starting with forfettari. It includes a web application and a developer API.

### 2.1 Test mode and live mode

- **Test mode** (sandbox): nothing is sent to the SdI and outcomes are simulated. It is for trying out the service and integrations.
- **Live mode**: documents are meant for actual transmission to the SdI, through one of the routes described in section 2.2.

### 2.2 Transmission routes

In live mode invoices can be transmitted to the SdI in two ways:

1. **Manual**: you download the XML file of the finalized invoice and send it to the SdI yourself (for example through the Agenzia delle Entrate portal), then import the receipt into OpenFatture.
2. **Through an accredited intermediary**: Aruba PEC S.p.A. transmits invoices only if you activate this route. The route is off by default and is not available in the current pilot, unless the product says otherwise.

The SdI is a system of the Agenzia delle Entrate: its availability and response times do not depend on us.

### 2.3 No tax advice

The service suggests fiscal defaults and flags uncertain rules to you, but it does not give tax advice. You remain responsible for the content and the fiscal correctness of your documents and for your legal obligations, including issuing, sending and keeping invoices. If in doubt, consult a qualified professional.

### 2.4 Conservation

OpenFatture does not provide legally valid electronic conservation of invoices (conservazione elettronica a norma). The Agenzia delle Entrate offers a free conservation service, which you can join. OpenFatture keeps copies of the fiscal originals for the periods stated in section 11.4, but this is not conservazione a norma.

## 3. Pilot and price

While sign-up to the hosted service is by invitation (the pilot), it needs an invite code or an activation link. For the pilot, what the product states applies: "Free during the pilot · no credit card required · no surprise renewal".

During the pilot the service is free, we do not ask you for a credit card, there is no automatic renewal and we do not charge you any amount. Any future price applies only through a new version of these terms that you have accepted (section 12).

The service may change during the pilot: we may add, modify or remove features. We inform you of relevant changes by email or in the product.

## 4. Account and credentials

- Provide true, accurate and up-to-date data, starting with your email address, which we verify with a 6-digit code.
- Keep your credentials secret and do not share them. Your password is handled by Amazon Cognito: OpenFatture never sees or stores it.
- We recommend that you turn on two-factor authentication with a TOTP authenticator app. Passwordless sign-in with a code sent by email is also available.
- API keys are secret: do not publish them and do not put them in code or documents that third parties can access. Whoever holds a key can act on your account.
- You are responsible for the operations carried out with your credentials and your API keys, unless the unauthorised use results from a breach on our part.
- If you invite other members to your company, you choose their role and you are responsible for their use of the service.
- If you suspect unauthorised access or that an API key has been compromised, write to us at once at {{controller.email}}.

## 5. Acceptable use

You may not use the service to:

- enter unlawful content or pursue unlawful purposes;
- issue invoices or other documents for non-existent transactions, which is a crime (art. 8 D.Lgs. 74/2000);
- attack the service, other users or third parties, for example through unauthorised access, malicious software or requests meant to overload the systems;
- exceed the request-rate limits (rate limits) applied to the application and the API;
- circumvent or disable the security measures, any invitation requirement or the access controls;
- access data of other users or of companies you are not a member of.

If you find a vulnerability, report it as described in [security.txt](/.well-known/security.txt) and do not exploit it. If these rules are breached, section 11 applies.

## 6. Data protection

- For the personal data about you (account, company and fiscal profile, acceptance records, technical data) OpenFatture is the controller: read the [privacy notice](/privacy).
- For the personal data of third parties that you enter in the service (customers, suppliers and their contact people, invoice content, members you invite) you are the controller and OpenFatture is the processor under art. 28 GDPR.
- The [DPA](/dpa) is an integral part of these terms and governs the processing of this third-party data.
- You undertake to process third-party data lawfully and to inform the data subjects as required by law.
- Do not enter special categories of data (art. 9 GDPR) or data relating to criminal convictions and offences (art. 10 GDPR), unless this is lawful and strictly necessary.
- The Agenzia delle Entrate, which receives the transmitted invoices through the SdI, is a recipient by law and an independent controller, not our processor.
- Data is stored in the AWS region eu-south-1 (Milan, Italy). We do not use data for marketing, profiling or advertising and we do not sell it.

## 7. Your data and export

We acquire no rights in the data you enter, except those needed to provide the service to you. We process it in accordance with these terms, the DPA and the privacy notice.

You can export your data at any time in XML, PDF, CSV and JSON formats. We recommend that you export it regularly, especially during the pilot.

A finalized invoice is not edited: it is corrected with a credit note (nota di credito). You can instead correct documents not yet finalized and non-fiscal data.

## 8. Availability during the pilot

During the pilot we do not guarantee service levels (SLA) or a minimum availability. The service may be interrupted or slowed down for maintenance, updates, security work or failures, including failures of the infrastructure providers. When possible, we announce planned maintenance in advance. The status of the service is published on the [status page](/status).

Do not wait until the last moment for fiscal deadlines: allow for possible interruptions of the service, of the SdI or, if you use it, of the intermediary.

## 9. Intellectual property

The rights in the service, the software, the documentation and the distinctive signs of OpenFatture belong to us or to their respective holders. These terms give you the right to use the hosted service for the duration of the contract and for its intended purposes, and transfer no other rights to you. Any licence of the source code is governed separately from these terms and is not modified by them.

## 10. Liability

We are liable for damage caused by a breach on our part in accordance with the law, within the limits below.

- No clause of these terms excludes or limits our liability for fraud (dolo) or gross negligence (colpa grave), or for the breach of obligations arising from rules of public order (art. 1229 c.c.), or the rights of data subjects under art. 82 GDPR.
- For slight negligence (colpa lieve) we are liable only for direct damage that was foreseeable when the contract was concluded, and not for loss of profit or indirect damage.
- Except in case of fraud or gross negligence, we are not liable for the content and the fiscal correctness of your documents (section 2.3), for the choices you make about the suggested fiscal defaults, for the availability of the SdI or of the intermediary, or for interruptions of the service during the pilot (section 8).

You are liable to us, in accordance with the law, for damage caused by your breach of these terms.

## 11. Suspension and termination

### 11.1 Termination by you

You can close your account at any time, at no cost and without notice. Before closing it, export the data you need (section 7).

### 11.2 Suspension by us

We may suspend your access to the service, in whole or in part, even without notice, when this is necessary:

- because of a breach of these terms, in particular of section 5;
- to protect the security of the service, of your data or of other users, for example if your credentials or API keys have been compromised.

The suspension is proportionate to its cause. We tell you the reason by email, unless the law or security reasons prevent it, and we lift the suspension when the cause ends. Except for security reasons, you can export your data during the suspension.

### 11.3 Termination by us

We may terminate the contract:

- for a serious or repeated breach of these terms, with effect from the notice sent by email;
- at the end of the pilot, with reasonable notice given by email, leaving you time to export your data.

### 11.4 What happens to the data at closure

When the account is closed, at your choice or on our initiative:

- before closure you can export all your data;
- the company is locked and can no longer be used;
- non-fiscal data (sessions, API keys, webhooks, documents not yet finalized, products, test data) is deleted after 30 days;
- live fiscal originals (the XML transmitted to the SdI), their SdI receipts and received invoices are kept for at least 10 years (art. 2220 c.c.; art. 39 d.P.R. 633/1972, which refers to art. 22 d.P.R. 600/1973), longer if you ask us in writing because the assessments for that period are not yet final, in an archive with an 11-year retention lock, and then deleted by a scheduled procedure, unless you ask us in writing to delete them earlier, after exporting them: keeping them is then your responsibility;
- the sign-in user (email address and sign-in data) is deleted;
- deleted data disappears from backups within about 90 days.

Acceptance records are kept as described in the [privacy notice](/privacy). The copies we keep are not conservazione a norma (section 2.4).

## 12. Changes to the terms

- Each version of these terms is identified by the date shown at the top of the page.
- When we publish a new version, we present it to you at your next sign-in and we record your acceptance (which version, when and how), as described in the [privacy notice](/privacy).
- If you do not accept the new version, you can close your account and export your data, at no cost.
- Any price always requires a new version of these terms and your acceptance.

## 13. Communications and contacts

We write to you at the email address of your account (automated messages are sent from no-reply@openfatture.com) or through the product. For legal and data protection matters, write to us at {{controller.email}}. To report security issues, follow the instructions in [security.txt](/.well-known/security.txt).

## 14. Governing law and competent court

These terms are governed by Italian law. Disputes relating to these terms are subject to the court that is competent according to the law.

## 15. Clauses requiring specific approval

Under arts. 1341 and 1342 c.c., the clauses that limit our liability or give us the right to suspend performance of the contract or to terminate it are effective against you only if you specifically approve them in writing. They are the following:

- section 10 (liability): limitations of our liability;
- section 11.2 (suspension by us): right to suspend your access;
- section 11.3 (termination by us): right to terminate the contract.

At sign-up, and again with each new version of these terms, you approve these clauses specifically with a separate action, distinct from the acceptance of the terms. The approval is recorded with its date and time.
