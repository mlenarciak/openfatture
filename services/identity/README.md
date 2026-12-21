# Optional verification for an individual RF19 business

**Disabled by default.** This implementation proposes Stripe Identity for hosted photo ID capture and a selfie. It adds no live configuration, provider key, production trust material or accepted privacy notice. The standard deployment does not launch these workers. Production use requires an approved provider, an updated notice, an operational alternative without biometrics, and separate review of the infrastructure and service configuration.

A successful check reserves the VAT number for this company and records `document_selfie`. The company stays inactive. [The direct-channel mandate, activation and routing procedure](../../infra/SDI-PRODUCTION.md#company-activation) is separate. This does not establish that the business is still trading or that the applicant has a right to act for a separate legal entity.

## What happens

1. A signed-in, email-confirmed owner of an eligible business selects the live company. The app reads `GET /v1/company/vat_review`. A developer key, collaborator or provider return URL cannot approve a check. Hosted verification requires both availability flags. The owner can instead choose the document route with a human reviewer.
2. The app requests a single private form with the current profile version, `proof=identity`, explicit `identity_consent=selfie-v1`, the notice acknowledgement and a PDF descriptor. A signed upload is scoped to the exact key, byte count and checksum. Only the original allocation PDF goes to the inbox. The owner submits the upload before opening capture.
3. On `action=identify`, the API verifies current ownership, consent, request and expiry. It invokes only the configured published Lambda version. The broker binds an opaque request reference, expiry, certificate descriptor and per-request hashes to the account, business, submitting owner and review versions. The certificate worker can read the certificate slot and two reviewed trust objects. Neither images nor provider keys belong in the certificate worker.
4. The worker verifies the PDF signature, full-file coverage, pinned direct issuer and leaf, current signed revocation list, supported one-page template and matching repeated holder fields. It compares the allocation number, tax code and full name to the profile. It never follows document URLs. Unsupported documents need the alternative verification path. An unavailable or stale trust source leaves the request unresolved.
5. The broker schedules a cleanup message before creating a provider session. Creation uses the same idempotency key on retry. Only a random reference, fixed purpose, capture policy and return origin are sent at creation. The API binds the session before returning a private link. The app uses that link once with no referrer. No capture link is saved to a database, webhook or query cache.
6. On return the owner selects the same business and asks to check again. The broker contacts the provider directly and rechecks the signed PDF. A redirect, form submission or webhook is insufficient. A successful response needs a bound session, correct environment, a verified supported and unexpired document, live capture, verified selfie comparison and agreeing report and output fields. The name and birth date must match the holder. Italy's tax code encodes a two-digit birth year, so the certificate comparison cannot distinguish centuries. A shared name and birth date are also possible. Escalate ambiguous or disputed matches for human review.
7. The API commits a terminal decision only if the owner membership, profile, company and request revision remain current and unexpired. At most one tenant can reserve the VAT number. A mismatch allows a retry or the non-biometric path. A service error never confirms ownership. On a conflict, read the status again. Keep session IDs, signed forms, links, provider errors, submitted fields and documents out of logs, tickets and telemetry.

The browser sends the same three API operations as document review. The [English](../../apps/docs/src/content/docs/en/api/sdicoop.md) and [Italian](../../apps/docs/src/content/docs/it/api/sdicoop.md) guides give the request and response fields. The [OpenAPI document](../../openapi/openapi.v1.yaml) adds optional status flags, capture URL, consent, proof, action and method values. Clients handling enums exhaustively should allow the new values before rollout.

## Tests and packaging

Run from the checkout root using Linux, CPython 3.12 and a fresh directory outside the repository. The tests generate their own synthetic signing authority, revocation lists and blank PDF in memory. All session calls are intercepted. No AWS credentials, real IDs, camera, sample signatures or provider account are needed.

```sh
BUILD="$(mktemp -d)"
python3.12 -m venv "$BUILD/venv"
"$BUILD/venv/bin/python" -m pip install --require-hashes --only-binary=:all: -r services/identity/requirements.txt
(cd services/identity && "$BUILD/venv/bin/python" -m unittest discover -s tests -v)
python3.12 services/identity/build.py "$BUILD/packages"
npm run test -w @openfatture/api -- vat-review
npm run test -w @openfatture/web -- personal-review
npm run test:e2e -- tests/browser/vat-review.spec.ts
```

Packaging needs `uv` and creates two new ZIPs for the x86-64 Python 3.12 runtime. It does not publish them. Verify the printed digests, inspect the archive manifests and smoke-import each unzipped package separately. The broker contains only the contracts, broker and provider modules. The parser package includes the hash-locked wheels. AWS supplies boto3. Use a fresh output directory for each build. To update dependencies, review release notes and license changes, regenerate the lock and repeat the offline tests.

```sh
(cd services/identity && uv pip compile --no-header --python-version 3.12 --python-platform x86_64-manylinux_2_28 --generate-hashes --only-binary=:all: requirements.in -o requirements.txt)
```

## Isolated staging

1. Start with the dev [document inbox](../../infra/SDI-PRODUCTION.md#enabling-document-collection). Obtain its exact `VatReviewInboxName`. Keep the inbox, worker roles, provider account and trust material separate across stages.
2. Prepare a private, account-owned, encrypted trust bucket in Milan. Block public access. Restrict changes to the trust maintainer. Store the reviewed DER authority at `identity/authority.der` and a current DER full CRL signed by it at `identity/current.crl`. Validate the trust chain independently before pinning the SHA-256 of the DER authority and the allowed signing leaf certificates. Monitor `nextUpdate`, replace the signed list before expiry, and fail closed on missing updates. Rotate pinned signers only under review. Do not copy trust objects from an upload.
3. Use a dedicated test provider account and a restricted test key in Secrets Manager. The broker needs to create, retrieve, list by reference and redact verification sessions and read the authorized verification results, including birth date and expiry. Record the selected vendor configuration and test API version `2026-09-30.endive`. Check [hosted sessions](https://docs.stripe.com/identity/verify-identity-documents), [results](https://docs.stripe.com/identity/access-verification-results), [listing](https://docs.stripe.com/api/identity/verification_sessions/list) and [redaction](https://docs.stripe.com/api/identity/verification_sessions/redact). Validate capture policy, session URL shape, permissions and expanded fields using synthetic test-mode sessions before accepting a live credential. The offline fixtures alone do not prove provider interoperability.
4. Store the private JSON settings outside the checkout with owner-only permissions. Supply `stage`, `account`, `inbox`, `trustBucket`, `authoritySha256`, `issuerSha256` as a list, `secretArn` and an HTTPS `returnUrl` ending at the site root. The [stack](../../infra/src/identity-workers.ts) validates stage, region, account, names and pin formats. Include only the secret ARN. Never serialize the key, a session or an identity document. The dev return URL must be the controlled dev origin. Production allows only the canonical application origin.
5. Set `OPENFATTURE_VERIFICATION_CONFIG` to that file and `OPENFATTURE_VERIFICATION_BUILD` to the ZIP directory. Synthesize the private stack separately in a fresh directory. Review the function policies, published versions, event source, reserved concurrency, log redaction and alarm subscription. In particular, the API can only invoke the pinned broker, the broker cannot read the inbox, and the parser cannot fetch the secret. No function URL or public callback is required.

```sh
node_modules/.bin/cdk synth --app 'node --import tsx infra/src/identity-workers.ts' --output "$BUILD/assembly" --no-lookups --quiet
```

6. After approved staging deployment, use its `ReviewIdentityVersion` output as a positive decimal string with `reviewUploads=true` in the same stage. Review the App diff under the owner gate. Exercise a synthetic match and mismatch, same-session retry, loss of a response, withdrawal, changed profile, revoked role, competing VAT claim, expired PDF trust, provider timeout and redaction failure. Verify zero SdI activation, sends and routing changes. Block production if provider terms, privacy, permissions, agreement on retention or operational controls remain open. See [the review checklist](../../legal/identity/README.md).

## Retention and operations

Upload forms last ten minutes. The review deadline is 24 hours from preparation, with up to six starts per company per UTC day. The app requests local deletion after a terminal decision or withdrawal. A one-day inbox lifecycle covers incomplete uploads. Deletion is asynchronous. Closed records retain the audit reference and checks, excluding provider sessions and file descriptors. Treat hashes and identifiers as sensitive.

The broker requests redaction after completion or withdrawal. A fallback queue contains only the opaque request and due time and also covers abandoned or lost responses. A cleanup invocation adjusts visibility while waiting, then locates the original session by reference and checks its purpose, environment and binding. A failed redaction request can be deferred if processing is still underway. The [provider](https://docs.stripe.com/api/identity/verification_sessions/redact) documents that redaction may take up to four days. A request accepted for redaction is not proof of completion.

Monitor worker errors, unavailable metrics, throttles, queue age, dead letters, CRL currency, staging/prod separation and retained resources. Run `npm run sdi:production -- expire-reviews` through the [existing protected expiry procedure](../../infra/SDI-PRODUCTION.md#withdrawal-expiry-and-recovery) for overdue records. Investigate dead letters with the authorized operator, verify provider redaction using the private account, and redrive only the affected cleanup after remediation. Never replay a decision to clean up a file. Retain the protected cleanup path until every pending or failed request has been accounted for.

For shutdown, remove the broker version from App configuration through the same gate, keep withdrawal and redaction available for outstanding requests, review and drain expiry and dead-letter processing, confirm provider cleanup, then retire keys and retained resources. During an incident isolate the affected worker or revoke the credential promptly. Check and resolve outstanding redaction obligations using the approved incident procedure.
