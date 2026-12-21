# Proposed optional ID and selfie comparison

These drafts are unpublished. They replace the ownership verification section of the [manual-review proposal](../vat-review/README.md) only if the optional service is approved. The current policy, controller manifest, invitation gate and deployed contexts are unchanged.

## Decisions for the controller and privacy reviewer

- Confirm the controller, privacy contact, DPO arrangements and escalation path for a rejected or disputed result. Review both languages together with the complete notice, retention tables, terms and processor disclosures.
- Record the purpose and the applicable legal basis for each operation, including the condition for biometric processing. Review necessity, proportionality, the impact assessment and measures to avoid unfair automated decisions. Evaluate explicit consent separately from acceptance of service terms. A separate checkbox alone cannot settle these questions. Consider [GDPR Articles 5, 6, 7, 9, 13, 22, 25, 28, 32, 35 and Chapter V](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng).
- Confirm an accessible route without face matching, including for people who lack a supported ID, current signed PDF or camera. Operate the alternative without requiring biometric consent. Explain how to withdraw and how a person can obtain a human review, contest the result or correct their information. Check any eligibility and age restrictions with the provider before opening enrollment.
- Evaluate the proposed provider, account region, supported capture methods, anti-fraud processing, contractual roles, data processing agreement, independent uses, transfers, subprocessors, safeguards and support obligations. Review [Stripe’s description of Identity](https://docs.stripe.com/identity/explaining-identity) and its [privacy policy](https://stripe.com/privacy). Document any account settings that constrain secondary use.
- Confirm what happens to uploads, provider data, access records, decisions, per-request digests and database backups. Specify retention periods and a process for lawful requests. Verify provider cleanup after abandonment, withdrawal, errors and account closure. Distinguish submitting a [redaction request](https://docs.stripe.com/api/identity/verification_sessions/redact) from confirmed erasure. No part of this proposal authorizes indefinite collection or reuse of biometric evidence.
- Validate the reported name, document validity, full birth date, certificate holder and unexpired trust information on supported samples. A matching name and date can be shared by different people. Test ambiguity, name changes, transliteration, disability, rejection rates, document substitution and appeal handling. The technical match grants no channel mandate.

## Publication

Use the [versioning procedure](../README.md) after the responsible review. Publish the exact reviewed text in both languages and update the dated version and digest. Preserve the two ownership and optional selfie headings, the provider’s name and the consent identifier `selfie-v1` for the deployment checks. Replace conflicting manual-only statements. If the purpose or provider changes, version the explicit consent and adapt all consumers before use. Verify that pending requests using older notices cannot be completed silently.

Test the [private workers and operational controls](../../services/identity/README.md) separately. Keep the provider feature disabled while any decision is unresolved.
