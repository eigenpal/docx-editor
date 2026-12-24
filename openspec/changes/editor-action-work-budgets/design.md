## Decide what an action needs

Start with the result the caller needs. Keep one typed owner per question. Centralize discovery, measurement, and limits in development tools. Keep data and invalidation with the owner.

| What changed? | Work to allow | Evidence of waste |
| --- | --- | --- |
| Selection only | Project the selection onto existing facts | Rebuild story order or scan unchanged content |
| Consumer opens or closes | Read its initial state, then unsubscribe on close | A hidden control still requests lists |
| Content changes | Update affected facts and revalidate writes | Unrelated changes rebuild independent facts |
| Viewport or fonts change | Refresh affected geometry | Reconstruct model order from painted pages |

Use the narrowest read first. Share one answer within the action. Add retained state only after measuring repeated work across actions. Specify its inputs, invalidation, size bound, and exact fallback.

## Selection example

The [bookmark list](../../../packages/core/src/editor/surface-bookmarks.ts) combines stable records with `atSelection`. The [command gate](../../../packages/core/src/editor/docx-editor-bookmarks.ts) also requests that list to check one name. [Cached paragraph nodes](../../../packages/core/src/binding/story-paragraphs.ts) still cost a full ID copy in [paragraphIdsIn](../../../packages/core/src/binding/tree-session.ts).

Separate name and duplicate lookup from list projection. Reuse [storyParagraphOrder](../../../packages/core/src/editor/surface-scope.ts) and [indexPositions](../../../packages/core/src/layout/document-order.ts) for body positions. Model order includes paragraphs absent from layout. Check non-body stories independently. Preserve paired markers and document order for `w:bookmarkStart` (CT_Bookmark, §17.13.6.2) and `w:bookmarkEnd` (CT_MarkupRange, §17.13.6.1).

The [quick check](../../../scripts/bench/action-work.test.ts) varies unrelated paragraphs with one bookmark. It observes session methods before the surface copies them. The first range reads body order twice, once for range ordering and once for bookmark membership. Sharing body order in a local experiment removed the second copy and all warm copies. Go To still requested two lists. Allow one cold order build. Lower warm copy and name lookup list limits to zero during migration.

## Early warnings

The [lint rule](../../../scripts/oxlint/docx-rules.mjs) warns about direct list reads in `on('selectionChange', …)` and `useEditorEvent('selectionChange', …)`. It follows inline handlers, selectors, `useCallback` wrappers, and one direct helper call. The [rule tests](../../../scripts/__tests__/oxlint-rules.test.ts) generate cases from array results in the public API report. A warning asks for an active and inactive test. A measured excess fails the action check.

Longer helper chains and dynamic queries need separate coverage. A clean lint result gives no evidence about their cost.

## Coverage

Add `bun run bench:actions --coverage`. Discover routes independently of benchmark scenarios. Key each route by action, input source, and binding. A shortcut and a toolbar button can invoke the same command.

- Enumerate [diagnosticCommands](../../../packages/core/src/editor/diagnostic-commands.ts), [CHROME_GROUPS and menu slots](../../../packages/core/src/editor/chrome-controls.ts), and public reads from [Editor and EditorQueries](../../../docs/api/docx-editor-core/contracts-editor.api.md).
- Exercise the [keymap](../../../packages/core/src/editor/surface-input.ts) with generated keys and modifiers against a recording surface. Record the dispatched action for each binding and context.
- List procedural routes such as gestures, composition, opening, and Save by handler in a separate test inventory. Check changes to input handlers and registrations against the base. Require an inventory update or a reviewed reason for unchanged routes. Apply this check to keymap changes too. A handler factory can return several callbacks. List each one as its own route, and accept only a stack frame from inside that callback.

Match this inventory to a manifest in `scripts/bench`. Each entry names a generated case, runner, expected result, and work limits. Compare both lists on base and head. Report existing gaps. Fail on new gaps, stale entries, or lost coverage. Require a reason for each exclusion. Only a passing run for this revision and case verifies a route.

Track consumers separately from commands. Compare changed query and subscription sites with the exercised callers in the manifest. Start with literal `editor.query` calls and selection subscriptions in core, React, and Vue. Report unmatched or dynamic sites as unverified. A source match alone cannot prove excess work.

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
