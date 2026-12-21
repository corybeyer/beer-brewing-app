# Current development status

As of December 20, 2026 (America/Chicago).

## Current work: M3 manual batch planning

**Production** PR #30 deployed to the Pi after [CI #71](https://github.com/corybeyer/beer-brewing-app/actions/runs/50650830001) and [Publish image #30](https://github.com/corybeyer/beer-brewing-app/actions/runs/50651612702). Verified healthy revision `6a1165d` and schema `0012_batch_preparation`. Open a published recipe in Recipes and choose Plan a batch. On this release the Batches and Brew day links are disabled.

**Phase 2 · Local branch** `feat/interactive-brew-day` adds Batches and Brew day navigation, published recipe selection, paginated history, plan review and confirmed start and completion on `0013_brew_sessions`. UI-01 and UI-06 share the saved plan. The dashboard supports confirmed starts, pauses, resumes and finishes, concurrent timers and anchored on-screen reminders. The batch log retains confirmed substitutions and transfers, manual temperature and gravity readings and notes. See [proposed ADR-0019](../architecture/decisions/0019-brew-day-events.md).

Local evidence for AC-04–AC-07, AC-09 and AC-11 includes a disposable PostgreSQL session with two devices racing to record a portion, a lost-response retry, and a phone-sized Chromium test across an API process restart. The paused step, confirmed portion and note survived. The test resumed and finished the step, then reloaded the active dashboard. Production still runs the previous release. Locked-phone delivery, corrections and tasting review remain open.

- UI-02/UI-06 and AC-03 preserve the published version. Copy a saved plan to adjust it independently.
- UI-06 and AC-11 support exact step portions, including substitutions. Remaining quantities block readiness and excess quantities block saving.
- AC-04, AC-08 and AC-09 cover reusable vessel layouts, directed connections, step transfers, capacity checks and manual input. Sensor choices remain blocked pending verified integration.

See the [validation rules](../requirements/recipe-plan-validation.md), [proposed ADR-0017](../architecture/decisions/0017-manual-batch-plans.md) and [batch contract](../../packages/communications/contracts/batches/v1/README.md). CI and the [reviewed Pi operations update](../../infrastructure/deployment/production/ROLLOUT.md) remain pending for this branch.

## Workspace organization

Recipe editing, conversions and batch planning now have separate browser components, HTTP handlers, transport clients, versioned contract folders and feature tests. They retain the shared v1 recipe URLs. Brewing rules stay in the domain package. The repository validator checks protected folders and feature ownership. PRs include a manual ownership review. See the [feature map](../development/repository-layout.md#feature-map) and [proposed ADR-0018](../architecture/decisions/0018-feature-ownership.md).

## Next action

Rehearse a [full simulated brew](roadmap.md#next-development-task) before release and complete the UI-03 review and tasting workflow.

## Project history

- [M1 foundation and workspace](history/m1-foundation.md) covers the original repository, frontend, validation and container checks.
- [M2 recipe planning](history/m2-recipe-planning.md) covers draft storage, ingredients, conversions, steps, publication and numbered versions.
- [Deployment and recovery](history/deployment-history.md) records rollout, backup and Pi adoption evidence for earlier releases.
