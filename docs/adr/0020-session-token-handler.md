# ADR-0020: A session token handler with an encrypted HttpOnly refresh cookie

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-20 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** UX-07
- **Roadmap items:** PR-19; risk R-19

## Context

Keeping tokens only in memory logs users out on every reload or new tab. Keeping a refresh token in browser storage exposes it to any injected script (UX-07).

## Decision

Option A from the review, a token handler on `api.openfatture.com` (roadmap [§4.7](../roadmap.md#47-identity-cognito-v2-and-the-session-token-handler-decisions-d-04-d-19-d-20)):

1. The SPA runs PKCE against managed login and posts `{code, code_verifier}` to `POST /v1/session`.
2. The API exchanges the code at `/oauth2/token`, returns the access and ID tokens in the body (kept **in memory** only) and sets the refresh token in a cookie named `__Host-of_rt`: `HttpOnly; Secure; SameSite=Strict; Path=/`, host-only on `api.openfatture.com`, with an **AES-GCM encrypted** value (`session-cookie-key` secret).
3. `POST /v1/session/refresh` requires the header `OpenFatture-CSRF: 1`, an `Origin` equal to `https://openfatture.com`, and CORS with credentials on the `/v1/session/*` routes only.
4. `POST /v1/session/logout` revokes the refresh token at Cognito and clears the cookie.

## Consequences

- A reload or a new tab refreshes silently, so a regular user stays signed in for the 30-day refresh lifetime.
- **Residual risk:** a script running on `openfatture.com` could call the refresh route, as with any token handler. It is mitigated by a strict CSP (`script-src 'self'` for the app, build-time hashes for `/docs`, which holds no user content) ([ADR-0010](0010-docs-path-and-regional-rest-api.md)).
- Tests assert the cookie attributes and the header and Origin checks (R-19).

## Sintesi (IT)

L'app web non conserva il refresh token nel browser: l'API lo imposta in un cookie `__Host-` HttpOnly, SameSite=Strict e cifrato su `api.openfatture.com`, mentre i token di accesso restano solo in memoria. Il rinnovo richiede un'intestazione anti-CSRF e l'Origin corretto. Così l'utente resta connesso tra un ricaricamento e l'altro senza esporre il token.
