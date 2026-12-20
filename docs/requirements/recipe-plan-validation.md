# Structural recipe-plan validation

M2, UI-02/UI-04; domain-level support for AC-01/AC-02 under ADR-0001/ADR-0003/ADR-0005. These pure rules support the [draft persistence slice](../architecture/recipe-draft-storage.md), without implementing a publication/start transition. D-03's versioned HTTP/JSON schemas and full publication requirements remain open. The draft unit/category catalogue is recorded below under proposed ADR-0009.

## Typed domain interface

`brewery_domain.recipe_plan.validate_plan(RecipePlan)` returns a tuple of `PlanIssue(code, path, message)` in deterministic collection order. Paths identify fields such as `additions[0].ingredient_id`. It does not mutate the input, save records, assign identifiers, convert units, or execute physical actions. Input collections use tuples and frozen dataclasses. Future adapters must parse and validate transport types before constructing these domain values.

| Value | Fields |
| --- | --- |
| RecipePlan | `version_id`, `ingredients`, `steps`, `additions` |
| Ingredient | `id`, `version_id`, optional `quantity`, `unit`, `name`, `category` |
| Step | `id`, `version_id`, `dependencies` (step IDs), optional `anchor_step_id`, `title`, `instructions`, `duration_seconds`, `offset_seconds` |
| Addition | `version_id`, `step_id`, `ingredient_id`, optional `quantity` and `unit` |

Identifiers are nonempty strings without surrounding whitespace, unique within each ingredient/step collection. They are internal identifiers, not a commitment to a database key type. Supply the complete plan for one version, including disconnected and parallel steps. References resolve only inside that supplied version; matching names never repair a missing reference. All child records must declare the selected version.

Dependencies and timing anchors form one directed graph. Self-references, missing steps, cross-version references, and cycles are rejected. Display order has no effect on reference identity or graph validity. A dependency and anchor to the same step are legal and count as one graph edge. Draft timing is defined below. Runtime events, confirmations, and schedule recalculation are later work.

Quantities, when present, must be finite positive Python `Decimal` values. Binary floats, booleans, zero, negative values, NaN, and infinity are rejected. Portion quantities are summed exactly across all steps using rational arithmetic; totals may be less than or equal to the planned ingredient amount. Addition units must equal the ingredient's unit whenever both are supplied. Supported draft tokens are `g`, `kg`, `oz`, `lb`, `mL`, `L`, `US_fl_oz`, `US_gal`, `count`, `packet`. Ingredient categories are `grain`, `hops`, `yeast`, `other`, or absent. Grain/hops require mass units when supplied. Unknown tokens/categories are rejected. No implicit conversion occurs.

Missing quantities/units remain `None`; they do not become zero. Totals cannot be fully checked while quantities or units are absent. An empty draft is structurally valid, and an empty issue tuple never implies publication readiness. Publication must separately require complete fields, recognized unit categories, ingredient specifications, and usable brewing steps. This validator does not enforce published-version immutability or historical batch snapshots (AC-03).

## Integration requirements and evidence

The PostgreSQL draft adapter runs validation on the complete proposed version within a transaction and saves no partial changes on failure. Real PostgreSQL tests now exercise version-scoped foreign keys, atomic replacement, and concurrent-edit behavior. HTTP/UI acceptance for AC-01/AC-02 remains pending; these rules and storage tests do not complete the end-to-end scenarios.

`tests/unit/test_recipe_plan.py` covers cross-version/missing references, dependency/anchor cycles, self-links, duplicate IDs, reorder/parallel behavior, incomplete drafts, invalid amounts, exact decimal boundaries under reduced precision, overallocated portions, unit mismatches, and 3,000-step graphs. Run `.venv/bin/python -m unittest tests.unit.test_recipe_plan -v` after installing the editable backend package.

## Manual ingredient entry

The M2/UI-04 ingredient API/editor builds on the existing schema and storage port. It reads a complete ordered ingredient list and replaces only that collection under the version's existing edit revision. It does not edit steps/additions or discard their references. The adapter validates the full resulting plan atomically: linked deletion, quantity underallocation, and unit incompatibility produce issues without partial saves. HTTP callers cannot set child version ownership. Existing metadata and non-ingredient plan records remain unchanged.

The [v1 ingredient contract](../../packages/communications/contracts/recipes/v1/README.md#ingredient-editing) bounds new writes, transports exact decimal strings, and preserves absent draft fields. The browser supports row addition/removal, names/categories/quantities/units, preserved unsaved edits, explicit conflict review, and phone/tablet/desktop interaction. Ingredient specifications, product catalogues, ordering controls, steps, publication, and extraction/conversion recommendations remain future slices. This provides additional HTTP coverage toward AC-01; it does not complete the full scenario or M2.

## Manual recipe step editing

The M2/UI-02 step API reads and atomically replaces the complete ordered step list under the same edit revision used by overview and ingredient writes. Stable IDs preserve dependency, anchor, and addition links when rows move. The adapter validates the complete resulting plan; cycles, missing references, and removal of a step that still owns an addition are rejected with no partial save. The editor allows incomplete titles/instructions, reordering with keyboard controls, and explicit dependency/anchor editing. Removal stays disabled while other steps depend on the step or it owns an addition. It does not add durations, offsets, vessel roles, targets, action types, confirmation requirements, publication, or timer behavior. This is a vertical slice toward AC-01/AC-02, not completion of UI-02 or M2.

## Recipe details and volume targets

The M2/UI-04/UI-05 details slice stores optional nullable source text, ordered descriptive tags, and up to one explicit volume target for each `fermenter`, `kettle`, and `packaged` purpose. Source is limited to 2,000 characters; at most 32 tags of 100 characters each are accepted. Tag edges are trimmed while display case/order are preserved; duplicates compare case-insensitively. Volume targets require a finite positive exact decimal amount and an explicit unit from `mL`, `L`, `US_fl_oz`, or `US_gal`. Missing values remain absent; the system does not infer or convert targets. Details are replaced atomically under the shared recipe edit revision, so stale writes conflict with overview, ingredient, step, and conversion changes. This supports partial AC-01/AC-03 data entry only; publication completeness, gravity targets, BJCP classification, recipe search, and full acceptance remain pending. D-03 remains proposed and unchanged.

## Ingredient portions on steps

M2/UI-02/UI-04 and AC-01/AC-02. A brewer can split one saved ingredient across steps using its saved unit. The step editor may retain a pending portion with no amount. A new amount requires a saved ingredient total and unit. The existing exact sum and version-local link rules apply across all steps. Steps, their ingredient choices, and portions are read under one draft revision. A portion write replaces the ordered portion collection with the step list in one transaction. Step-only writes preserve saved portions. A validation failure or edit conflict leaves the prior plan intact. See the [v1 step contract](../../packages/communications/contracts/recipes/v1/README.md#manual-step-editing).

## Draft step timing

M2/UI-02 and AC-02. Duration and anchor-start offset are optional nonnegative whole seconds, bounded to seven days. Zero is explicit. An offset requires a version-local timing anchor. When the anchor duration is known, the offset must be within it. Changing the duration preserves the offset and updates the remaining-time preview. If the offset no longer fits, the step write fails until the brewer adjusts or clears it. Draft timing is stored as part of the step plan and preserved in conversion snapshots. Runtime timer scheduling and brewer confirmations remain M3 work.

## Publication check

M2/UI-02/UI-05 and AC-03 preparation. The check reviews the exact saved draft revision under [proposed ADR-0016](../architecture/decisions/0016-recipe-publication-check.md). An incomplete draft remains editable. To pass the current check, supply a recipe name, at least one ingredient and step, a name/category/quantity/unit for each ingredient, a title and instructions for each step, an explicit offset for any timing anchor, and an amount and unit for each scheduled portion. The existing structural rules also apply. The check returns field paths and actionable messages for missing or invalid values. A separate confirmed publish action rechecks the saved revision under its write lock and freezes it on success. Incomplete or stale drafts stay unchanged. Published data remain readable. A new draft revision copies the selected published plan and its recipe details. The published parent link is retained, and concurrent creation requests receive distinct version numbers. Retries using the same request UUID open the same revision. A manual batch plan retains its published version and equipment notes when later versions change (AC-03, UI-06).

## M3 batch preparation (UI-02, UI-06)

For AC-03 and AC-11, resolve all portions against the published version. Sum exact quantities in each source unit against the replacement total when present. Reject excess amounts and unknown references. Allow incomplete plans to be saved.

For AC-04, AC-08 and AC-09, require all four reviews and complete allocations for readiness. The current all-grain layout assumes a mash tun, kettle and fermenter with directed mash-to-kettle and kettle-to-fermenter transfers. An optional hot liquor tank needs an outgoing transfer. Each transfer must fit both vessels. Kettle and fermenter must hold the batch. Total incoming fermenter volume must equal the planned batch volume. These checks do not model losses, headspace, cumulative intermediate fills or physical plumbing. Manual entry works offline. An unverified sensor blocks readiness. Checking a plan records no action.
