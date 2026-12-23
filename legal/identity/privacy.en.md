## Ownership verification

Owners of individual businesses in the Italian flat-rate scheme can choose how to verify their VAT number. You can continue in test mode without providing documents. A verified VAT number does not grant permission to issue, send or receive invoices.

### Optional selfie verification

If you explicitly consent to biometric comparison (selfie-v1), upload the original PDF signed by the Italian Revenue Agency. OpenFatture checks its signature and compares the holder, tax code and VAT number with the current profile. We then open Stripe Identity. Stripe asks you to photograph a valid identity document and take a selfie. It checks the document and compares facial features with the portrait to establish whether the same person is present. Read the notices shown by Stripe before continuing.

Stripe receives a random reference, the information you provide there, document and facial images and technical data. We do not send your VAT certificate to Stripe. Our private service checks the reported name, date of birth, document validity and comparison result. It does not retrieve the images. A successful match can reserve your VAT number for this business. A failed match does not close your account. You can correct mistakes, try again, choose the alternative below or contact the controller for a human review and contest the result.

### Review without a selfie

You can submit both sides of your photo ID through the private inbox with the VAT allocation certificate or type your VAT number instead of uploading the certificate. An authorised reviewer compares the identity and tax details and checks a typed number against an independent source. This option involves no automatic facial comparison.

### Withdrawal and storage

You can withdraw a pending request in the app. For assistance, a copy of the decision or a request after completion, use the controller contact above. Withdrawal does not invalidate processing already carried out. Our encrypted inbox in Italy has a 24-hour review window starting at the first upload step. We request deletion after a decision or withdrawal. A one-day storage rule also covers incomplete requests. Storage cleanup is asynchronous. Temporary reviewer copies are removed at the end of inspection.

For the optional selfie flow we request redaction of the Stripe session once the result is collected or you withdraw. Abandoned sessions are queued for redaction after the review window. Processing and retries can delay the request. Stripe reports that redaction may take up to four days. This covers verification data Stripe processes on our behalf. See [Stripe's privacy policy](https://stripe.com/privacy) for its own processing, transfers and retention and contact Stripe for requests relating to data it controls independently.

We retain the decision, notice and profile versions, request reference, method, consent history, time and audit digest under the security record policy described above. No identity image is placed in the invoice archive.
