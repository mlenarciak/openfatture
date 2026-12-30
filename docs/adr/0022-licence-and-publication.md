# ADR-0022: OpenFatture under GNU AGPLv3

- **Status:** Accepted
- **Date:** 2026-12-30
- **Decision:** D-22 in [the roadmap](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ROAD-03
- **Roadmap items:** OPS-E, Q-14, Q-19

## Context

The owner chose one license for OpenFatture and authorized publication of the repository. Developers can inspect the implementation behind the hosted service and run the test workspace locally.

## Decision

The [GNU Affero General Public License, version 3 only](../../LICENSE) applies to OpenFatture's code, including libraries, examples, services, web app and infrastructure. The SPDX identifier is `AGPL-3.0-only`. Third-party dependencies, fonts, standards and schemas retain their own licenses and notices.

The [public repository](https://github.com/mlenarciak/openfatture) is the source of the project. The homepage and workspace footer link to it. The [OpenAPI document](../../openapi/openapi.v1.yaml) identifies the same license.

## Consequences

- The [main branch rules](0011-procedural-merge-gating.md) apply to changes after publication.
- Keep production credentials, local operating records, tax documents and user data out of source, tests, screenshots and issues. The deployment profile and the CDK availability-zone cache contain non-secret identifiers for reproducible deployments.
- Hosted registration stays subject to [the invitation policy](0019-invite-only-sign-up.md). Publication of npm packages remains a [separate decision](0023-npm-scope-and-publishing.md).
- Contributor agreements and registration of the API key format with GitHub are separate follow-ups.

## Sintesi (IT)

Il codice di OpenFatture, comprese le librerie e gli esempi, è pubblicato con licenza GNU AGPL versione 3 (`AGPL-3.0-only`). I materiali di terze parti mantengono le proprie licenze. La registrazione al servizio ospitato resta su invito.
