## Decision

Centralize discovery and measurement. Keep execution in typed functions under the [core dependency rules](../../../packages/core/src/__tests__/core-lane-graph.ts). A runtime registry would hide dependencies and add work to every call.

| Owner | Read | Reuse requires |
| --- | --- | --- |
| Store | Model order, membership, structural constraints | Same immutable subtree or verified change |
| Binding | Search text and run addresses | Same paragraph and projection mode |
| Layout | Display order, page membership, line geometry | Same relevant layout inputs |
| Editor | Selection and command eligibility | Same session, revision, view, draft, selection, and command inputs |
| Output and adapters | Visible rows, highlights, focus | Same content, geometry, and visible window |

## Adding a read

1. Run `bun run bench:reads --list`. Search the owner module too. Prefer a point or range read over full enumeration.
2. Share a local value within one input first. Retain it across inputs only after measuring repeated work.
3. Use a stable key in the [catalog](../../../scripts/bench/read-registry.ts). List dependencies under `inputs`. Describe invalidation and retention under `lifetime`.
4. Define [work limits](../../../scripts/bench/read-warnings.ts). Test cold, repeated, changed, and restored states against an independent answer.

## Detecting unnecessary work

The [lint rule](../../../scripts/oxlint/docx-rules.mjs) follows named and namespace imports of `documentOrder` and direct `const` results. It warns on single-argument `indexOf` and `includes`. The body order already has an index. Slices and searches with a starting offset ask different questions.

The [benchmark](../../../scripts/bench/read-bench.ts) checks both variants against destinations and removal IDs from the generated tree. It counts visits per page. A duplicate visit can hide behind a skipped page. Eviction gets a separate warning.

The [CI test](../../../scripts/bench/read-bench.test.ts) enforces the same limits as the CLI. The engine can read each page once, with zero reads on repeat. Both TOC variants use the engine for navigation.

## Invalidation and retention

Use `TreeModelChange` for affected stories, nodes, splits, joins, and dependencies. Let `LayoutScope` combine changes. A missed revision or uncertain dependency requires exact recomputation. Count the reason.

Keep membership separate from geometry. Use `carryLayoutReadCaches` only with proven membership. Changes to fonts, wrapping, or placement can invalidate coordinates independently.

History keeps weak keys alive. Bound both roots and retained weight. Reuse `createRecentRootCache`, `createSubtreeAggregateMemo`, or the weighted layout cache where appropriate. Release session state on close.

## Leading-break navigation

Start in [paragraph-start-page.ts](../../../packages/core/src/layout/paragraph-start-page.ts). Share leading-break facts between `pastLeadingBreaks` and `leadingBreakTextStarts`. A point read stops once the target is certain. A full read finishes the walk before publishing the map. Preserve each start's fragment index and offset for `paragraphStartPages`. Test both call orders.

Keep a cursor per active page list. Track unfinished paragraphs separately. A later continuation can override a tentative target until `paragraphEnd`. A final break with no following text keeps its original position. Never reuse a cursor for a different page list.

Discard completed IDs first when the cursor exceeds its budget. Keep known text starts and final targets separate from those IDs. If the cursor still exceeds its budget, release it and count the fallback. Keep up to 10,000 entries per cursor between calls. This fits the generated 8,000-paragraph case. Four recent page lists allow two editors and their previous layouts. The cache uses weak keys.

An oversized layout gets an exact temporary traversal on subsequent requests. Export keeps one temporary cursor for its synchronous bookmark batch, even after overflow. It releases that cursor with the batch. A weak reference preserves the identity of a complete map while its caller holds it.

The [independent reference](../../../packages/core/src/layout/__tests__/leading-break-reference.ts) keeps the original full traversals. The [retention probe](../../../scripts/bench/leading-break-retention.ts) keeps 100 generated layouts alive. Check that either lookup order visits each page once. At most four complete maps should remain after collection. Heap samples include other runtime allocations. Use the page counts for CI.

ECMA-376 Part 1 defines `w:p` (CT_P, §17.3.1.22) and `w:br` (CT_Br, §17.3.3.1).

## Evidence and limits

Run `bun run bench:reads --large --profile --runs 5`. The [benchmark](../../../scripts/bench/read-scenarios.ts) times isolated reads after layout and fragment preparation. Compare the entire jump sequence to detect deferred work.

Use the [browser probe](../../../e2e/navigation.bench.spec.ts) to time input through the first frame showing the expected destination. Measure the next input separately. Keep browser timing outside the CI work checks.

The table of contents experiment reuses first-step removal IDs for full coverage only. It requires the same part, selectable order, and field mode. Both variants plan once after opening and editing, without rebuilding indexes. Only the engine may plan again on Undo or Redo, with one index build per removed control at most. These limits apply to the generated case. This experiment cannot authorize a write or establish a production cache policy.

The fixture uses the TOC instruction (§17.16.5.68), `w:fldChar` (CT_FldChar, §17.16.18), and `w:sdt` (CT_SdtBlock, §17.5.2.29).

See the [delivery plan](roadmap.md) for action coverage, profiling, and the remaining engine changes.
