## Why

One input can trigger several correct readers that each repeat the same work. Individual timings hide the combined cost.

## What Changes

- Give agents a local work check during editing. Start with selection changes, toolbar state, and bookmark subscribers.
- Map built-in commands, gestures, and public reads to tested actions. Show gaps.
- Attribute work to callers across one action. Warn about duplicate builds, hidden work, and excessive visits.
- Measure the first correct result, next input, and final completion separately.

## Capabilities

### New Capabilities

- `editor-action-work-budgets` — action coverage, work limits, and regression reports.

### Modified Capabilities

None. Keep the [typing budgets](../sub-frame-large-document-typing/specs/large-document-typing-acceptance/spec.md).

## Impact

Extend the development benchmarks and CI reports. Use the [read catalog and warnings](../incremental-document-reads/design.md) independently of the navigation migration. Preserve editing behavior, public diagnostics, and package APIs.
