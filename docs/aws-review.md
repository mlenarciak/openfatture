# OpenFatture on AWS

The hosted service runs in Milan. The [deployment record](deployment.md) covers release verification and the [operator runbook](../infra/README.md) lists the controls for each deployment.

## How a request reaches the service

```mermaid
flowchart LR
  Browser --> CF["CloudFront"]
  CF --> Sites["Private web and documentation buckets"]
  Browser --> Login["Cognito sign-in"]
  Browser --> Gateway["API Gateway"]
  Gateway --> API["API Lambda"]
  API --> Ledger["DynamoDB ledger"]
  Ledger --> Router["Stream router"]
  Router --> Queue["Outbox"]
  Queue --> Worker["Provider worker"]
  Worker --> Sender["SdI sender"]
  SdI["SdI"] --> Receiver["Mutual TLS receiver"]
  Receiver --> Inbox["Encrypted inbox"]
  Receiver --> Receipts["Receipt queue"]
  Receipts --> Processing["Receipt worker"]
  Processing --> Ledger
```

An organization can have several members and integrations. The API checks the selected company, environment and permission for each request. The web client can close after submitting an invoice. Delivery continues in the background.

The ledger, fiscal archive and identity resources have their own retention and deployment controls. The data stack keeps the ledger separate from application releases. SdI test and production traffic use separate receiver services. See the [production channel guide](../infra/SDI-PRODUCTION.md) for the channel checks.

## Running your own environment

Start with the [local workspace](../README.md#run-locally) and synthetic data. For an AWS deployment, review the target account, region, costs, mail domain and data handling before creating resources. Use your own domains, certificates, recipient routing, trust material and provider agreements.

The checked-in production profile identifies the hosted service. Keep credentials, deployment outputs, customer evidence and operator records outside the repository. A fork needs its own [deployment profile and review](../infra/README.md#production-deploy-profile-and-preflight).
