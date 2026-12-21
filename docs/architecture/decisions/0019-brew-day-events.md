# ADR-0019 Confirmed brew-day events and timer recovery

Status: Proposed

## Context

M3 and M4 need [UI-01](../../design/screens.md#ui-01-brew-day-dashboard) to preserve simultaneous timers and prevent duplicate confirmations under AC-05–AC-07, AC-09 and AC-11. Two devices may display different versions of a session.

## Decision

Each session references the immutable [batch plan](0017-manual-batch-plans.md). Serialize event writes and session completion on its PostgreSQL row. Append events in sequence using a client UUID for retries and an expected event count to detect stale writes. Only the server assigns record times. The runtime can read and append events. A portion or transfer confirmation includes the exact planned item, identified by its position in the frozen batch. Capture an explicit manual reading with vessel, purpose and unit.

Derive running time from the confirmed start and accumulated explicit pauses. Derive reminders from that elapsed time and the published offset or duration. An anchor pause freezes its pending offsets. Independent steps continue. A confirmed finish stops that step's clock. Offsets that remain pending still use the confirmed start and pause intervals. The browser interpolates from server time with a monotonic clock. A returned or refreshed screen reloads persisted events. A deadline alone records no action.

## Alternatives considered

A browser-only countdown loses state on restart. Updating one mutable row per timer would need a separate audit log to reconstruct action order. Persisting derived deadlines separately would require transactional updates to every affected deadline after pauses.

## Consequences

Per-batch locking and whole-log reads suit the initial local workload. Revisit pagination before supporting high-frequency data. A stale writer must review the latest state. Confirmations mean the brewer used the displayed quantities. The first implementation does not cover alternate actual quantities, retrospective entry, corrections, automatic background notifications or physical control. See [acceptance scenarios](../../requirements/acceptance-scenarios.md), [D-04 and D-07](../../plan/open-decisions.md) and the [v1 contract](../../../packages/communications/contracts/batches/v1/README.md).
