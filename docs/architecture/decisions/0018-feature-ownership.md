# ADR-0018 Feature ownership within workspace packages

Status: Proposed

## Context

[ADR-0005](0005-workspace-boundaries.md) assigns responsibilities to packages. As M2 and M3 grew, one recipe screen, HTTP module, browser client and test suite accumulated conversion and batch planning responsibilities. A shared URL prefix obscured the owners of these features.

## Decision

Keep the existing workspaces and v1 URLs. Use the [feature map](../../development/repository-layout.md#feature-map) to locate the components, route handlers, client exports, contracts and tests for each workflow. The recipe screen composes feature components. The API registers feature handlers on a shared router and keeps origin checks, request budgets and error responses in a common boundary. Domain functions decide brewing rules. HTTP handlers validate request representation and database adapters enforce transactional constraints.

## Alternatives considered

A single recipe module makes shared imports easy but mixes independent workflows. Separate services or additional workspace packages would add release and configuration work for a single local application.

## Consequences

Existing clients can keep using the same HTTP endpoints. New feature files should use the appropriate browser export. Placement checks cover named components and literal endpoint paths. They cannot detect every misplaced rule or dynamically constructed URL. Code review still owns those decisions. This reorganization requires no additional schema or deployment change.
