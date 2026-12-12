# ADR-0016: Recipe publication check

Status: Proposed

## Context

M2 needs a way to review a saved draft before a future publication transition. Existing draft saves must allow incomplete work. UI-02 and UI-05 need field-specific feedback, and AC-03 requires immutable versions before batches can reference them.

## Proposed decision

Add a read-only check for the exact saved draft revision. Reuse structural plan validation, then require a recipe name, at least one ingredient and brewing step, named and quantified ingredients with categories and units, titled steps with instructions, explicit offsets for anchored steps, and amounts and units for scheduled portions. A zero offset is valid. The current check covers fields the editor supports. Source, tags, draft targets, and unanchored durations stay optional. Classification, ingredient specifications, import review, and batch equipment readiness need their own decisions.

The API reads the complete plan under the draft store's existing lock and returns issues for the matching revision. A changed revision returns a conflict. The editor prompts the brewer to save unsaved edits before checking. After a conflict, the brewer can reload the saved draft from the check panel and run the check against that revision. The check performs no database writes and exposes no publication action.

A future publish operation must rerun the agreed rules inside its write transaction against the expected revision, freeze the version and its children, and use a new draft for later edits. Batch creation must snapshot a published version and independently review batch readiness.

## Consequences

Brewers can identify draft fields needing attention before the transition is available. A passing check applies to the saved revision and the current rules. D-03 remains open for the final published contract and transition.

See [requirements](../../requirements/recipe-plan-validation.md#publication-check) and [UI-02/UI-05](../../design/screens.md).
