## Coverage

Add `bun run bench:actions --coverage`. Discover routes independently of benchmark scenarios. Key each route by action, input source, and binding. A shortcut and a toolbar button can invoke the same command.

- Enumerate [diagnosticCommands](../../../packages/core/src/editor/diagnostic-commands.ts), [CHROME_GROUPS and menu slots](../../../packages/core/src/editor/chrome-controls.ts), and public reads from [Editor and EditorQueries](../../../docs/api/docx-editor-core/contracts-editor.api.md).
- Exercise the [keymap](../../../packages/core/src/editor/surface-input.ts) with generated keys and modifiers against a recording surface. Record the dispatched action for each binding and context.
- List procedural routes such as gestures, composition, opening, and Save by handler in a separate test inventory. Check changes to input handlers and registrations against the base. Require an inventory update or a reviewed reason for unchanged routes. Apply this check to keymap changes too.

Match this inventory to a manifest in `scripts/bench`. Each entry names a generated case, runner, expected result, and work limits. Compare both lists on base and head. Report existing gaps. Fail on new gaps, stale entries, or lost coverage. Require a reason for each exclusion. Only a passing run for this revision and case verifies a route.

## Attribution

Use a transient input sequence in the [browser probe](../../../e2e/edit-browser-bench-probe.ts). Carry it through eligibility, edits, layout, paint, and deferred work. Keep preview and committed revisions distinct. Join child work to its initiating action even when another input starts.

Count calls, builds, visits, copied items, outputs, retained weight, and fallback reasons. Group reads across callers by [read ID](../../../scripts/bench/read-registry.ts), immutable input identities, and modes. Keep caller counts. Start a fresh group on invalidation, eviction, or mandatory write validation. Bound groups per action and release them on completion or cancellation. Never hash document contents or export input identities.

## Warning decisions

| Evidence within one generated case        | Decision                                            |
| ----------------------------------------- | --------------------------------------------------- |
| Repeated lookups reuse one answer         | Allow                                               |
| Multiple builds for identical live inputs | Warn once with both callers                         |
| Work without a consumer                   | Flag any visits when the scenario sets a zero limit |
| Eviction or uncertain invalidation        | Count the reason and exact work separately          |
| Unrelated content grows                   | Check the same point-read limit on both sizes       |
| Full enumeration                          | Scale the limit with the required output            |

Test numeric limits in `scripts/bench/action-work.test.ts`. Preserve the existing [layout waste tests](../../../scripts/bench/scope-waste-bench-gates.test.ts). Compare like builds and inputs in the [PR report](../../../scripts/bench/edit-bench-comment.mjs). Mark a missing baseline as unavailable. Show added or worsened warnings with the route, owner, caller, phase, counter, peak, limit, and reproduction command.

## Timing

Use `--profile` for phase timings. Keep [session summaries](../../../packages/core/src/editor/editor-performance.ts) separate from individual samples. Measure from the input timestamp through the first frame with the expected text, selection, or destination. For a nonvisual read, verify and time the returned result. Send the next input before deferred work finishes.

Use the [reference browser profile](../sub-frame-large-document-typing/specs/large-document-typing-acceptance/spec.md). Fail a controlled run on any visible result at or above 200 ms. Elsewhere report timings without blocking CI. Report every breach, sample count, median, p95, and maximum. Trace outliers locally.
