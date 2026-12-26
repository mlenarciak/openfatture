# Documentation

The user and developer guides live in [apps/docs](../apps/docs/README.md). Run `npm run dev:pilot` and open [Italian](http://localhost:5173/docs/it/) or [English](http://localhost:5173/docs/en/) to read them with working site navigation.

- [First RF19 invoice in Italian](../apps/docs/src/content/docs/it/guides/forfettario.md) and [English](../apps/docs/src/content/docs/en/guides/forfettario.md)
- [Sign-up and first setup](../apps/docs/src/content/docs/en/guides/registrazione-e-configurazione.md) and [invoice states and corrections](../apps/docs/src/content/docs/en/guides/invoice-lifecycle.md)
- [Responding to integration feedback during the pilot](pilot-feedback.md)
- [API quickstart](../apps/docs/src/content/docs/en/api/quickstart.mdx), [sessions and roles](../apps/docs/src/content/docs/en/api/requests.md), [business data](../apps/docs/src/content/docs/en/api/records.md), [invoices and XML](../apps/docs/src/content/docs/en/api/invoices.md), [errors](../apps/docs/src/content/docs/en/api/errors.mdx) and [downloadable OpenAPI](../openapi/openapi.v1.yaml)
- [Run the local example](../apps/docs/public/examples/forfettario.mjs) with `npm run pilot:verify` in a second terminal or use [the Bash script](../apps/docs/src/examples/forfettario.sh)
- [Self-hosting and your own SdI code](../apps/docs/src/content/docs/en/guides/self-hosting-and-sdi.md) and [technical appendix for authorized TEST operators](sdi-interoperability.md)
- [Local setup and commands](../README.md)
- **Cloud administrator:** [AWS deployment runbook](../infra/README.md) and [review of the DLT configuration](aws-review.md).
- [P0 and P1 release review, company cutover decisions and recovery](p0-p1-release.md)
- **Current service:** [Live deployment and domain status](deployment.md).
- **Product plan and decisions:** [Roadmap](roadmap.md) ([sintesi in italiano](roadmap.it.md)), [architecture decision records](adr/README.md) and the [review response](roadmap-review-response.md). The [deployment record](deployment.md#deploy-boundary) states the deploy boundary.
- **Administrator granting application access:** [API and company provisioning](../apps/api/README.md).
- **Before an SdI test:** [Requirements, go/no-go gates and offline validation](../apps/docs/src/content/docs/en/guides/sdi-integration-testing.md). Separates direct invoice traffic, SMTS and provider simulation; includes executable local checks and the tests still required.
- **Integration developer:** [Product and protocol research](product-research.md) and [official SMTS source manifest](references/sdicoop/sources.json).
- [Foreign purchase review, self-invoice specimens and the separate commission workflow](foreign-purchases.md)
- [RF19 workflow evidence and scope limits](validation-rf19.md) and [earlier validation records](validation.md)

You can read all guides without running the application. Portal actions remain with the company's authorized operator. The application never asks for the operator's SPID or Agenzia login credentials.
