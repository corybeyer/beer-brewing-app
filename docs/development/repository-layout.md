# Repository ownership and dependency rules

Decision: [ADR-0005](../architecture/decisions/0005-workspace-boundaries.md). The directory structure separates concerns; dependencies and review rules enforce that separation.

| Owner | Responsibility | Allowed dependencies |
| --- | --- | --- |
| `apps/web` | Browser composition, routes, screen layout, React state | Public UI/design-system/communications exports |
| `apps/api` | FastAPI composition and HTTP endpoints | Domain/services, database adapter, configuration |
| `packages/ui` | Shared React controls, component styles, repeatable visual examples | Design system, React |
| `packages/design-system` | Semantic colors, typography, spacing, icons, global foundations | Licensed icon assets; no application/UI imports |
| `packages/domain` | Pure brewing rules, states, and ports | Pure shared validation; no frameworks, drivers, or protocols |
| `packages/database` | Database adapter, future models/repositories, versioned migrations | Database tooling, domain ports, configuration for migration bootstrap |
| `packages/integrations` | Future sensor/external adapters | Domain ports, communications, validation |
| `packages/communications` | Versioned transport contracts and readiness HTTP adapter | Browser fetch; no React or UI imports |
| `packages/config` | Environment/credential parsing | Configuration tooling; no application workflows |
| `packages/validation` | Future reusable pure validation | No framework, driver, or infrastructure imports |
| `infrastructure` | Docker, Pi operations, provisioning, deployment, monitoring | Deployable artifacts; never imported by runtime API/domain |
| `scripts` | Setup/maintenance commands | Owning public interfaces; no embedded credentials |

Some packages currently contain ownership documentation only. No sensors, domain rules, or generic validation are invented to populate the tree.

Python source mappings in root `pyproject.toml` install `brewery_api`, `brewery_database`, `brewery_config`, and `brewery_domain`. Root npm workspaces expose `@brewery/ui`, `@brewery/design-system`, and `@brewery/communications`; consumers use package exports instead of relative paths across packages. Keep a single root npm lock.

Feature CSS arranges shared components using semantic layout/spacing tokens. New colors, fonts, reusable control states, empty states, and icon treatments belong in their shared owners. The repeatable component gallery is `packages/ui/src/examples/Gallery.tsx`; `docs/images/` holds development references. The browser gallery entrypoint is development-only and is not bundled into the product.

Tests are grouped into `tests/unit`, `tests/integration`, `tests/contract`, `tests/e2e`, and `tests/fixtures`. The [repository validator](pre-pr-validation.md) and negative/positive regression fixtures enforce the reviewable ownership/import/style policy. The pre-PR command also runs functional, build, and browser checks. These checks supplement code review; they do not prove every architectural rule automatically.

ADRs live under `docs/architecture/decisions`; network/data-flow diagrams have separate folders. Brewery equipment, drawings, and build plans belong under `docs/brewery`. New documentation starts at [the knowledge base](../README.md).

Root `app.py` and `Dockerfile` are temporary production compatibility entrypoints. Root `compose.yaml` is development-only. They preserve the current health service and deployment while new application serving is reviewed and validated separately.

## Feature map

[ADR-0005](../architecture/decisions/0005-workspace-boundaries.md) defines the package boundaries. [Proposed ADR-0018](../architecture/decisions/0018-feature-ownership.md) describes ownership within them.

| Workflow | Web folder under `apps/web/src/features/` | HTTP module under `apps/api/brewery_api/` | Browser export | Contract |
| --- | --- | --- | --- | --- |
| Recipes and revisions | `recipes/` | `recipe_http.py` | `@brewery/communications/recipes` | [Recipes v1](../../packages/communications/contracts/recipes/v1/README.md) |
| Batch planning and brew-day execution | `batches/` | `batch_http.py` | `@brewery/communications/batches` | [Batches v1](../../packages/communications/contracts/batches/v1/README.md) |
| Grain conversions | `conversions/` | `conversion_http.py` | `@brewery/communications/conversions` | [Conversions v1](../../packages/communications/contracts/conversions/v1/README.md) |

The recipe library opens the batch planner and conversion picker. Common editor layout lives in `apps/web/src/app/App.css`. Keep reusable controls in `packages/ui`. HTTP modules share `recipe_boundary.py` and `recipe_models.py`. Browser clients share the internal `recipeTransport.ts` request helper. The v1 prefix remains `/api/v1/recipe-drafts`.

Group browser scenarios by workflow under `tests/e2e` and share the mock server in `recipeFixture.ts`. Integration tests share `tests/fixtures/recipe_http.py`. Use `tests/unit` for pure rules and `tests/contract` to compare the documented schemas with API models.

The [validator policy](../../scripts/validation/policy.json) lists feature components and endpoint segments that must stay with their owners. Update the map and positive and negative fixtures when extending these checks. Keep [current status](../plan/status.md) concise and move dated evidence to [project history](../plan/status.md#project-history).

## Directory enforcement and review

Run `python3 scripts/validate_repository.py` after moving files or adding a feature. The [repository policy job](../../.github/workflows/ci.yml) runs this validator and its regression tests on pull requests to main and pushes to main. The local check scans tracked and non-ignored untracked files. Empty folders and ignored local build artifacts are outside that scan.

The [policy](../../scripts/validation/policy.json) defines package owners, permitted dependencies and protected directory entries. Entries ending in `/` are immediate subfolders. Other entries identify files. Each protected folder also accepts `README.md` and `AGENTS.md`. Inside a feature, organize subfolders freely while respecting the existing dependency, style, contract and test rules.

For example, `apps/web/src/features/batches/steps/Review.tsx` fits the current layout. A parallel `apps/web/src/features/batchs/` folder triggers `layout.directory`. Move a misplaced file to its owner. For a deliberate new area, name its responsibility, update the map and policy together, and add a regression fixture.

Use the [PR checklist](../../.github/pull_request_template.md) to review ownership with each change. At milestone boundaries, review the [feature map](#feature-map) against the tree, especially shared modules, cross-feature imports and temporary compatibility paths. Review earlier if a workflow gains a second owner or starts duplicating rules.
