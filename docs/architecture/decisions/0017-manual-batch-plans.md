# ADR-0017 Manual batch plans

Status: Proposed

## Context

[UI-06](../../design/screens.md) and AC-03 require a stable plan when a new recipe revision changes quantities or steps.

## Decision

Store each manual setup once with the published version ID, equipment notes, name, date and exact millilitres. Publication guards freeze the referenced rows. A foreign key protects the reference and a trigger rejects unpublished sources and changes to saved setups.

## Alternatives considered

Copying all plan rows would duplicate the existing publication snapshot. Following the latest version would lose historical accuracy.

## Consequences

Future migrations must preserve published data and its interpretation. Named equipment settings are reusable directly from immutable plans. The name and settings together identify a preset. Changing settings preserves both copies. Planning checks describe what the brewer reviewed when saving. Equipment routes, execution readiness and vessel graphics still need separate modeling. The plan stores substitutions as a bounded JSON array on the immutable row so a later insert cannot append a change. A trigger checks distinct ingredient references against the published version. Original names and quantities come from that version. Replacement quantities use decimal strings in the original unit. A saved setup records no physical action.

## Batch preparation snapshot

Keep the layout, directed transfers and exact step allocations in a nullable JSONB snapshot on the immutable plan. Resolve IDs against its published version before insertion. Reuse a profile by copying its layout without recipe-specific transfers. Compute readiness on demand so a saved input preference cannot establish current sensor availability.

## Phase 2 session lifecycle

A plan may have one brew session keyed by its creation ID. PostgreSQL timestamps successful starts and completions. A unique key and conditional completion update preserve the original timestamps under concurrent requests. A new attempt at brewing the same recipe uses a copy of the plan. Readiness uses the immutable plan and published recipe again on start. A completed session supplies no evidence of individual ingredient use or equipment actions.
