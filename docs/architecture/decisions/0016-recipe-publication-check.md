# ADR-0016: Recipe publication check

Status: Proposed

## Context

M2 needs a way to review a saved draft before a future publication transition. Existing draft saves must allow incomplete work. UI-02 and UI-05 need field-specific feedback, and AC-03 requires immutable versions before batches can reference them.

## Proposed decision

Add a read-only check for the exact saved draft revision. Reuse structural plan validation, then require a recipe name, at least one ingredient and brewing step, named and quantified ingredients with categories and units, titled steps with instructions, explicit offsets for anchored steps, and amounts and units for scheduled portions. A zero offset is valid. The current check covers fields the editor supports. Source, tags, draft targets, and unanchored durations stay optional. Classification, ingredient specifications, import review, and batch equipment readiness need their own decisions.

The API reads the complete plan under the draft store's existing lock and returns issues for the matching revision. A changed revision returns a conflict. The editor prompts the brewer to save unsaved edits before checking. After a conflict, the brewer can reload the saved draft from the check panel and run the check against that revision. The check performs no database writes.

A separate explicit publish action revalidates under the recipe-version row lock, applies the transition and increments the revision atomically. A retry against the original revision returns the same published version. Database triggers protect published metadata and child rows, including recipe details and targets. Published versions remain searchable and readable. Later changes use a new numbered draft. Revision creation copies the selected published plan and recipe details into a new version of the same recipe, stores its immutable parent link, and assigns the next number in a transaction. A creation key makes retries idempotent. Versions keep their own ingredient, step, and portion rows. Historical conversion proposals stay with the version on which they were made. Batch snapshots remain a follow-up slice.

## Consequences

Brewers can identify draft fields needing attention before the transition is available. A passing check applies to the saved revision and the current rules. D-03 remains open for the final completeness rules and batch-start contract.

See [requirements](../../requirements/recipe-plan-validation.md#publication-check) and [UI-02/UI-05](../../design/screens.md).
