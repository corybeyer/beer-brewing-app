# Current development status

As of December 20, 2026 (America/Chicago).

## Current work: M3 manual batch planning

**Production** PR #29 deployed after the reviewed operations update and [successful rollout retry](https://github.com/corybeyer/beer-brewing-app/actions/runs/50579647862). Readiness and backup restore were verified at `0011_batch_substitutions`. This includes numbered recipe drafts, equipment notes, review items and planned substitutions.

**Local branch** `feat/batch-preparation` adds migration `0012_batch_preparation`. M2 and M3 remain in progress.

- UI-02/UI-06 and AC-03 preserve the published version. Copy a saved plan to adjust it independently.
- UI-06 and AC-11 support exact step portions, including substitutions. Remaining quantities block readiness and excess quantities block saving.
- AC-04, AC-08 and AC-09 cover reusable vessel layouts, directed connections, step transfers, capacity checks and manual input. Sensor choices remain blocked pending verified integration.

See the [validation rules](../requirements/recipe-plan-validation.md), [proposed ADR-0017](../architecture/decisions/0017-manual-batch-plans.md) and [batch contract](../../packages/communications/contracts/batches/v1/README.md). CI and the [reviewed Pi operations update](../../infrastructure/deployment/production/ROLLOUT.md) remain pending for this branch.

## Workspace organization

Recipe editing, conversions and batch planning now have separate browser components, HTTP handlers, transport clients, versioned contract folders and feature tests. They retain the shared v1 recipe URLs. Brewing rules stay in the domain package. The repository validator checks protected folders and feature ownership. PRs include a manual ownership review. See the [feature map](../development/repository-layout.md#feature-map) and [proposed ADR-0018](../architecture/decisions/0018-feature-ownership.md).

## Next action

Build [manual brew-day execution](roadmap.md#next-development-task) with a fresh readiness check and explicit brewer confirmation.

## Project history

- [M1 foundation and workspace](history/m1-foundation.md) covers the original repository, frontend, validation and container checks.
- [M2 recipe planning](history/m2-recipe-planning.md) covers draft storage, ingredients, conversions, steps, publication and numbered versions.
- [Deployment and recovery](history/deployment-history.md) records rollout, backup and Pi adoption evidence for earlier releases.
