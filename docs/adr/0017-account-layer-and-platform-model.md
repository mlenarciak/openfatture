# ADR-0017: An account layer above companies, account keys and hosted activation links

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-17 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** API-01, API-08, API-09
- **Roadmap items:** PR-25, PR-29, PR-33, PR-50, PR-55, PR-60

## Context

The headline use case is "a drop-in invoicing API for any Italian SaaS": a platform creates and operates many end-companies. Plan v1 bound every key to a single company. Retrofitting key ownership later would break clients (API-01).

## Decision

1. An **account** (`acct_`) owns **companies** (`cmp_`), members and keys. A solo forfettario is one account with one company; one user can belong to several accounts.
2. `GET/POST /v1/companies` and `GET/PATCH /v1/companies/{id}` ship in v1; `/v1/company` is an alias for the company the credential resolves to.
3. Two kinds of keys: **company keys** (bound to one company) and **account keys** (reach every company of the account and require `OpenFatture-Company`). Keys belong to the company or account, not to their creator (API-09).
4. Every **company-scoped** session call sends `OpenFatture-Company`; there is no default (`400 company_required`) (API-08). A company key may send the header, and it must name the key's own company (`403 company_mismatch`). Account-scoped routes take no company header: `/v1/session/*`, `/v1/me` and `/v1/me/*`, `GET/POST /v1/companies` and `/v1/companies/{id}/…` (the company is in the path), and the stateless `/v1/fatturapa/*`. Signing in and creating the first company therefore need no company id.
5. A live company created by a platform starts `inactive`. The platform calls `POST /v1/companies/{id}/activation_links`; the single-use link (valid 7 days, bound to the company, audited) lets the end-company's representative sign in or sign up, complete VAT-ownership verification ([ADR-0018](0018-vat-ownership-verification.md)) and accept the mandate. The representative becomes the company `owner`; the platform's account admins keep `admin`.
6. The docs state plainly that hosted Aruba transmission needs a per-company human step at the operator; `manual` and self-host adapters do not.

## Consequences

- Roles exist at two levels (account and company), with the actions reserved to the company owner listed in roadmap §5.2.
- `TenantScope {accountId, companyId, mode}` is built only from the authenticated context (§5.1).

## Sintesi (IT)

Sopra le aziende c'è un livello *account*, che possiede aziende, membri e chiavi. Esistono chiavi d'azienda e chiavi d'account (queste ultime richiedono l'intestazione `OpenFatture-Company`). Le sessioni inviano `OpenFatture-Company` sulle chiamate relative a un'azienda; le rotte d'account (sessione, `/v1/me`, elenco e creazione delle aziende, `/v1/fatturapa/*`) non la richiedono. Una piattaforma crea aziende con `POST /v1/companies` e invia a ciascuna un link di attivazione, con cui il rappresentante verifica la P.IVA e accetta il mandato.
