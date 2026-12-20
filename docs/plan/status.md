# Current development status

As of December 19, 2026 (America/Chicago). This is a development snapshot.

## Current work: M3 manual batch planning

**Local branch** `feat/numbered-recipe-drafts` combines numbered recipe revisions with manual batch setup. PR #28 merged publication into main. The changes below span migrations `0008_recipe_revisions` through `0011_batch_substitutions` and have not been deployed to the Pi. Both M2 and M3 remain in progress.

| Workflow | Working locally | Remaining evidence or work |
| --- | --- | --- |
| Recipe history (M2, UI-02/UI-05, AC-03) | Create a numbered draft from a published version. Retrying a lost response reopens the same draft. | Verify the full history through a brew session. |
| Batch setup (M3, UI-06, AC-03) | Save a name, date, volume and equipment settings against the exact published version. Reopen the 50 latest plans for that version. | Resolve vessel routes and validate readiness before execution. |
| Equipment and review (M3, UI-06, AC-04) | Reuse named settings across recipes. Earlier plans retain their settings. Changing equipment or volume clears the corresponding check. Partial reviews are allowed. | Preserve the equipment graphic and route configuration in batch history. |
| Substitutions (M3, UI-06, AC-11) | Compare original and planned ingredients with exact quantities in the original unit and optional notes. Editing a substitution clears ingredient review. | Reconcile step portions and record actual use after brewer confirmation. |

Saving a plan starts no timers and records no physical action. See [batch setup](../design/screens.md#ui-06-batch-setup), [proposed ADR-0017](../architecture/decisions/0017-manual-batch-plans.md) and the [v1 contract](../../packages/communications/contracts/batches/v1/README.md#manual-batch-setup-ui-06-ac-03).

### Local verification on December 19

After separating the features and before adding the directory rules, the branch passed the repository checks, frontend production build, **313 Python tests** with disposable PostgreSQL 17 over TCP/SCRAM, and **114 browser tests** across desktop, tablet and phone. The generated OpenAPI document matched all 17 paths from before the reorganization. The pre-PR report matched the tested source. PostgreSQL tests verified populated upgrades, protection against destructive downgrades and a scratch restore retaining the published recipe reference, equipment settings, review items, exact replacement quantity and notes. Browser tests covered lost saves and recovery from mismatched ingredients.

Before a PR, rerun the source-bound checks after the last edit. CI still needs to verify ARM64 images, PostgreSQL and the container rollout. Review and verify the [Pi operations update](../../infrastructure/deployment/production/ROLLOUT.md) before merging.

## Workspace organization

Recipe editing, conversions and batch planning now have separate browser components, HTTP handlers, transport clients, versioned contract folders and feature tests. They retain the shared v1 recipe URLs. Brewing rules stay in the domain package. The repository validator checks protected folders and feature ownership. PRs include a manual ownership review. See the [feature map](../development/repository-layout.md#feature-map) and [proposed ADR-0018](../architecture/decisions/0018-feature-ownership.md).

## Next action

Reconcile replacement quantities with scheduled step portions in the batch plan. Keep the published recipe unchanged and record actual use only after a brewer confirms it. See the [roadmap](roadmap.md#next-development-task).

## Project history

- [M1 foundation and workspace](history/m1-foundation.md) covers the original repository, frontend, validation and container checks.
- [M2 recipe planning](history/m2-recipe-planning.md) covers draft storage, ingredients, conversions, steps, publication and numbered versions.
- [Deployment and recovery](history/deployment-history.md) records rollout, backup and Pi adoption evidence for earlier releases.
