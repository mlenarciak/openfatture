# Documentation

Choose the guide for the work you need to do:

- **Guida in italiano:** [La guida rapida per la tua azienda](guida-rapida-aziende.md).
- **Company administrator:** [Self-hosting and your own SdI code](self-hosting-and-sdi.md). Explains the current Agenzia portal steps, what your company must prepare, and the difference between your own channel and a provider's code.
- **Developer running the application:** [Local setup and commands](../README.md).
- **Cloud administrator:** [AWS deployment runbook](../infra/README.md) and [review of the DLT configuration](aws-review.md).
- **Current service:** [Live deployment and domain status](deployment.md).
- **Product plan and decisions:** [Roadmap](roadmap.md) ([sintesi in italiano](roadmap.it.md)), [architecture decision records](adr/README.md) and the [review response](roadmap-review-response.md). The [deployment record](deployment.md#deploy-boundary) states the deploy boundary.
- **Administrator granting application access:** [API and company provisioning](../apps/api/README.md).
- **Before an SdI test:** [Requirements, go/no-go gates and offline validation](sdi-integration-testing.md). Separates direct invoice traffic, SMTS and provider simulation; includes executable local checks and the tests still required.
- **Integration developer:** [Product and protocol research](product-research.md) and [official SMTS source manifest](references/sdicoop/sources.json).
- **Reviewer:** [Validation results and remaining limits](validation.md).

You can read all guides without running the application. Portal actions remain with the company's authorized operator. The application never asks for the operator's SPID or Agenzia login credentials.
