# Conversion HTTP contract v1

These endpoints share the [recipe browser boundary and error format](../../recipes/v1/README.md#local-browser-boundary).

## Grain conversion preview and Apply

The same interface supports the one-to-one C1 conversion slice described in [extract conversion](../../../../../docs/plan/extract-conversion.md) and [proposal snapshots](../../../../../docs/requirements/conversion-proposal-snapshots.md). All endpoints inherit the local host/origin boundary, `no-store` responses, 32 KiB body cap, and error codes above.

| Method and path | Request / response |
| --- | --- |
| GET `/api/v1/recipe-drafts/catalogue/grains` | Ordered list of immutable grain revisions with source label/date, potential status, and flavor notes. An empty list means no profiles are available. |
| POST `/api/v1/recipe-drafts/{version_id}/conversion-proposals` | `create-conversion.schema.json`; expected_revision plus source/target IDs and explicit potential/recovery/provenance/comparison point. Stores an immutable preview and returns `conversion-preview.schema.json` with exact rational result and rounded display amount. |
| GET `/api/v1/recipe-drafts/{version_id}/conversion-proposals/{proposal_id}` | Reloads a retained preview after an uncertain browser request; the proposal must belong to this version. |
| POST `/api/v1/recipe-drafts/{version_id}/conversion-proposals/{proposal_id}/apply` | `apply-conversion.schema.json`; rechecks the original revision and atomically replaces the complete validated plan. Returns the incremented overview. A second or stale Apply returns 409. |

The target mass display is rounded to 0.001 of the chosen unit; the exact rational amount remains in the retained proposal. The response asks the brewer to verify scale precision. Apply is a distinct user action. This estimates equal gravity contribution at the selected comparison point; it does not establish equal flavor, mash feasibility, or recipe readiness. Blend proposals and mash-step adaptation are outside this snapshot format.
The edit revision is shared by overview, ingredient, step, details, and conversion writes. A stale save returns 409, even when the other writer edited a different section. The UI retains values on failure and requires explicit review of the latest saved section before retrying a conflict. A section save cannot silently advance a stale overview's revision; only a save from the exact current overview revision can advance it locally.
