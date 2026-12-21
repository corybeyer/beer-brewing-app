# Screen specifications

Status: target behavior derived from the supplied wireframes and project reference. Screen IDs remain stable so tasks and PRs can cite them. These specifications do not indicate implemented UI. Use [shared design principles](design-principles.md) and the [wireframe annotations](wireframes/README.md).

## Screen map

| ID | Screen | User goal | Relevant acceptance scenarios |
| --- | --- | --- | --- |
| UI-01 | Brew-day dashboard | Understand the current action, readings, timers, and next reminders | AC-05–AC-10 |
| UI-02 | Recipe steps | Define every step, dependency, timing anchor, and ingredient addition | AC-01, AC-02, AC-05 |
| UI-03 | Batch review and tastings | Review actual results, record tastings, and create a historical recipe revision | AC-03, AC-10–AC-12 |
| UI-04 | Recipe library and ingredients | Find recipes, manage versions and ingredients, review imports and attribution | AC-01, AC-03, AC-13 |
| UI-05 | Recipe overview and style | Describe and classify a recipe and review its brewing targets | AC-03, AC-13 |
| UI-06 | Batch setup | Review the plan, equipment, readiness, substitutions, and input sources | AC-04, AC-09, AC-11 |

The scenario details are in [acceptance scenarios](../requirements/acceptance-scenarios.md). UI-specific checks below supplement them.

## Phase 2 batch navigation

The Batches link opens `#/batches`. Choose Create Batch and select a published version to enter UI-06. If none exist, the page links to Recipes and explains publication. Review saved plans under All batches, Planned, Active or Completed. Copy a plan to adjust it separately. Plans with readiness blockers cannot start. Brew day opens `#/brew-day` with the Active filter. Starting opens UI-01 directly. Refreshing the active view restores its batch and log. Running steps come first, followed by pending and finished steps. Use Log reading or note for manual measurements and View log for recorded actions. A retry reuses the original action ID. Refresh brew log retrieves changes from another device. Starting or completing a session requires explicit confirmation. Completion closes the session permanently without confirming individual steps.

## UI-01: Brew-day dashboard

- Show batch identity, recipe version, target volume, stage progression, and all ordered steps.
- Give current instructions, elapsed/remaining times, and upcoming reminders visual priority. A hold may run alongside multiple scheduled additions.
- Show HLT, mash tun, and kettle targets/readings with units, source, measurement age, and quality. Missing values use an explicit no-reading state; charts do not invent continuous manual data.
- Provide quick measurement entry, notes, action confirmation, and access to the full step list/log.
- Distinguish planned fluid paths, brewer-confirmed equipment state, and measured telemetry. Do not present the graphic as a hardware control.
- A timer ending creates a reminder; advancing requires the defined brewer confirmation.

Checks: refresh during a hold without resetting time; recover after service restart; display stale/missing data clearly; show parallel reminders; prevent a double confirmation from two devices.

## UI-02: Recipe steps

- Use Overview, Ingredients, and Steps navigation within a version. Show draft/publication state and source.
- Include every step on mobile and desktop. Support editing order without breaking dependency references; provide a keyboard alternative to drag operations.
- Define action type, instructions, vessel/equipment role, target, duration, dependency, timing anchor, offset, ingredient portion, and confirmation requirement as applicable.
- Assign portions from saved ingredients using their saved units. Show the recipe total beside each ingredient choice, support splitting a total across steps, and keep portions attached through reordering.
- Explain timing clearly: 45 minutes after confirmed start is 15 minutes remaining in a 60-minute boil. Recalculate/review the schedule explicitly if duration changes.
- Allow incomplete draft work while blocking invalid publication or batch start with actionable errors. The mockup's Start batch button on a draft is not permission to bypass readiness validation.

Checks: reject cycles and cross-version links without partial saves; keep references valid after reordering; show all steps at narrow widths; preserve a published version when editing through a new draft.

The draft editor supports ordered steps, dependencies, timing anchors, planned durations, anchor-start offsets, and ingredient portions. It shows elapsed and remaining time when the anchor duration is known, and flags offsets that exceed a shortened duration. Published versions open read-only and support numbered draft revisions and manual batch planning. Step action types, vessel roles, step targets, step confirmation and batch start remain planned.

## UI-03: Batch review and tastings

- Offer Overview, Brew log, and Tastings views. Compare matching planned/actual gravity and volume purposes; absent actuals stay absent.
- Show recipe version, brew/packaging dates when known, notes, deviations, and the complete action history.
- Maintain a tasting timeline with appearance, aroma, flavor, mouthfeel, off-flavors, optional 1–5 rating, overall notes, would-brew-again choice, and ideas for the next batch.
- Derive beer age from the saved packaging date; do not fabricate an age if it is unknown. Label the summary rating as the latest tasting rather than an unexplained average.
- Create a draft revision linked to selected batch/tasting feedback. Suggestions require review; preserve the original records. Corrections retain history.
- Batch comparison is a later capability; do not show it as available until implemented and validated.

Checks: multiple tastings retain chronology; invalid ratings are rejected; creating a revision preserves batch snapshots and provenance; mobile keeps history and selected-tasting detail accessible.

## UI-04: Recipe library and ingredient entry

- Search across all draft names before pagination. Style filtering remains planned. Show version, readiness, volume, and source.
- Provide manual recipe creation and ingredient groups for grain, hops, yeast, and other additions, including quantity, unit, specifications, and intended use.
- Link scheduled portions to brewing steps rather than duplicating ingredient amounts in free text.
- Preserve personal, book, and website attribution separately from style. Imported text/file/URL workflows produce reviewable drafts with missing fields visible.
- Upload, URL parsing, OCR, and AI extraction are proposed capabilities; only expose operational controls for supported modes.

Checks: edits preserve draft data; invalid quantities/units get field-specific feedback; scheduled portions do not double-count ingredients; incomplete imports cannot silently become ready.

## UI-05: Recipe overview and style

Described in the reference; its image was not supplied in the current image set. Show name, description, tags, source, target volumes/gravities, and BJCP selection with guideline edition and code. Support Unclassified / Custom and treat style ranges as references. Keep style and source independent.

Checks: a custom recipe can be saved; classification is preserved in version/batch history; missing required publication fields have clear feedback. Current editor coverage includes optional source, descriptive tags, and explicit fermenter/kettle/packaged volume targets; BJCP classification and gravity targets remain unavailable pending D-03 decisions.

The publication check reviews the saved revision and lists fields that need attention. Save pending edits before running it. After the check passes, explicit confirmation publishes a read-only version. Open a published version and choose Create draft revision to edit its numbered copy. The original remains read-only.

## UI-06: Batch setup

From a published version, open Plan a batch to save a name, calendar date, litres and equipment settings for manual measurements. Reopen the same version to see its 50 most recent plans. Saving does not start a session.

For AC-11, choose an ingredient from the published version and enter a planned replacement in its original unit. Show the recipe amount, replacement amount and optional notes together on reopening. Changing or removing a substitution clears ingredient review. Edit batch portions in the original unit. Show scheduled, remaining and excess amounts. Copying a saved plan preserves the original.

For AC-04, name the equipment settings on a plan to reuse them across recipes. Preview saved settings before applying. Review steps, ingredients, equipment and volume independently. Changing equipment or volume clears its check. Partial reviews are allowed. Each new plan starts unchecked. Historical plans display the saved equipment text and reviewed items.

Choose manual or sensor input per vessel, enter capacity, connect vessels and assign transfer volumes to recipe steps. Reusing a profile copies the layout. Transfers belong to the batch. Check readiness again after changes. Sensor selections block readiness while integration is unavailable.

Checks: later profile or recipe edits leave the batch intact; substitutions retain original versus actual ingredient data; manual-only setup works without sensor credentials; entering the session does not claim that heating or a transfer occurred.

## Shared interaction and responsive checks

Use semantic tokens and shared accessible components. Preserve primary tasks across desktop/tablet/phone layouts; do not require pixel-for-pixel copies. Include visible focus, keyboard operation, generous touch targets, and statuses communicated beyond color.

Specify empty, loading, validation-error, request-failure, disconnected, disabled, and success states for each implemented flow. Preserve entered data on recoverable errors. Validate real browser rendering and narrow viewports; DOM tests alone do not establish visual quality.


## Implemented manual overview slice (M2)

UI-04/UI-05 now have a local implementation for listing saved drafts, idempotent empty-draft creation, and editing a version's name/description through the [v1 overview API](../../packages/communications/contracts/recipes/v1/README.md). Loading/failure states are distinct from an empty database. Fields preserve entered values after errors. On conflict, review current saved data and explicitly choose whether to keep entered values or load saved values before retrying; no automatic overwrite occurs.

Unsaved text persists while navigating Home/Settings/Recipes within the running page. Reload/close warns; switching drafts/new creation offers a keep/discard choice. A pending creation UUID is kept in session storage so a lost creation reply can be retried without duplication. The editor's unsupported search/style/step/target/import/publication capabilities remain clearly unavailable. This is partial UI-04/UI-05 support and does not complete AC-01–AC-03 or the full screens.


## Manual ingredient slice (M2/UI-04)

A selected draft has a separate ingredient editor with stable row IDs, optional name/category/quantity/unit fields, staged row addition/removal, and explicit Save ingredients. Amounts remain decimal text and blank fields remain absent. Errors retain rows and identify invalid fields; loading/unavailable states never claim an empty list. Conflicts show the latest saved ingredient list and require a keep/use-saved choice before retry. Unsaved rows participate in the library's navigation and discard protection. Overview saves wait for unsaved ingredient work to be resolved; both sections share one server revision without silently authorizing stale overwrites. Manufacturer specifications, catalogue selection, conversion suggestions, and step/addition editing are subsequent work.
