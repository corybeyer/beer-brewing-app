# Batch planning HTTP contract v1

These endpoints share the [recipe browser boundary and error format](../../recipes/v1/README.md#local-browser-boundary).

The POST body follows [batch setup](batch-setup.schema.json). The response and each item in the history list follow [batch plan](batch-plan.schema.json). Profile results use [equipment preset](equipment-preset.schema.json).

## Manual batch setup (UI-06, AC-03)

POST `/api/v1/recipe-drafts/{version_id}/batch-plans` for a published version with a UUIDv4 `creation_id`, trimmed nonempty `name` (120 characters maximum), `equipment` (1000 maximum), calendar `planned_date` (YYYY-MM-DD) and integer `volume_ml` (1 through 2147483647). Returns 201 with those fields and `version_id`. Identical retries return 200. Changed input under the same key or an unpublished source returns 409. Missing versions return 404, invalid input 422 and unavailable storage 503. GET returns the latest 50 saved plans for this version in descending creation order. Refresh after an uncertain save. These immutable plans record manual setup only. They contain no live readings or execution events.

### Equipment settings and planning checks

The setup body also accepts optional `profile_name` (null or 1–80 nonblank characters) and `review` (a list of distinct keys from `recipe`, `ingredients`, `equipment`, `volume`). Responses include both, defaulting to null and an empty list. Retry the original values in the same order. A check records a review at save time and grants no execution permission.

GET `/api/v1/recipe-drafts/equipment/profiles` returns up to 50 distinct combinations of `profile_name`, `equipment` and nullable `layout` across recipes, most recently saved first. Unnamed plans stay out of the picker. Storage failure returns 503. Manual entry remains available if the list fails.

### Planned substitutions (UI-06, AC-11)

The setup request accepts an optional `substitutions` array, defaulting to empty. Responses include it. Up to 100 entries can each specify a different `ingredient_id` from the published version, replacement `name` (required, up to 200 characters), positive `quantity` (plain decimal string, at most 12 integer and 12 fractional digits), and optional `notes` (up to 500 characters). Original names, quantities and units come from the same version's ingredients endpoint. The replacement inherits that unit. The brewer adjusts portions explicitly in the same unit. Unknown or duplicate source IDs return 422. Retry with identical ordered entries and decimal strings. Setup requests allow 2 MiB to accommodate escaped Unicode. Saved replacements describe planning only.

### Batch preparation and readiness

Optional `preparation` defaults to null for older plans. Include a layout with up to four named vessels (role, capacity_ml, input_source of manual or sensor) and up to twelve directed connections (source and target roles). Profiles retain only the layout alongside equipment text and name. Supply up to 100 transfers with source, target, step_id and volume_ml and 500 portions with ingredient_id, step_id and a positive quantity string using substitution precision. Volumes are integer millilitres. Preserve array order and exact strings on retry.

POST `/api/v1/recipe-drafts/{version_id}/batch-plans/check` accepts the setup body without saving. It returns version_id, creation_id, ready and blockers. Discard results after edits. Both check and save return 422 for invalid links, duplicate roles, duplicate connections, repeated routes within a step or excess portions. Incomplete reviews, missing allocations, unsuitable capacities, missing required transfers and unavailable sensor input can be saved with readiness blocked. Readiness grants no execution authority.
