# ADR-0024: The CLI binary is `ofa` (working name)

- **Status:** Proposed: owner decision (the product-name question is an owner and legal decision)
- **Date:** 2026-11-30
- **Decision:** D-24 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ROAD-03
- **Roadmap items:** PR-46; risk R-10; open questions Q-12, Q-19

## Context

An unrelated project on PyPI is already called "openfatture" and installs an `openfatture` command [R:dx-benchmark §0.7]. A CLI with the same command name would collide on developers' machines, and the product name itself may conflict (R-10).

## Proposal

1. The CLI package is `@openfatture/cli` and its binary is **`ofa`** (working name).
2. The collision with the PyPI "openfatture" project, including a trademark check and possibly a distinct product mark, is an **owner and legal decision** (Q-12, R-10).

## Consequences

- Docs and quickstarts use `ofa` and can be renamed with the CLI if the owner chooses otherwise.

## Sintesi (IT)

Proposta, in attesa della decisione del proprietario: il pacchetto della CLI è `@openfatture/cli` e il comando si chiama `ofa` (nome di lavoro), perché il comando `openfatture` è già installato da un progetto PyPI non collegato. La possibile collisione sul nome del prodotto è una decisione del proprietario e legale.
