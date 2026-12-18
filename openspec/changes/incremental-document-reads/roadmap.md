# Editor performance plan

Keep one plan for the engine. Review one change in cost or behavior at a time. Stack a PR only when it needs unmerged code. Start independent work from the latest merged dependency. Each row can take several PRs.

## Delivery order

1. **Foundation.** Merge the [read catalog and warnings](tasks.md). Check owner discovery, lint findings, matching answers, and work limits.
2. **Navigation.** Migrate leading breaks within the same OpenSpec. Check point reads and full enumeration in both orders.
3. **Action profiling.** Start [action coverage and work checks](../editor-action-work-budgets/tasks.md) alongside navigation. Use the same warning format.

The two branches share only the foundation. Neither waits for the other. The [profiling design](../editor-action-work-budgets/design.md) covers caller attribution, timing, and PR reports.

## Independent engine changes

Prioritize these changes by measured cost. Give each a focused OpenSpec with the same scenarios before and after. Keep the tests when measurements rule out a rewrite.

| Owner | Investigation | Evidence to keep |
| --- | --- | --- |
| Store and binding | Trace changes from a transaction to readers. Separate model order, text projection, and run addresses. | Count unchanged subtrees visited after typing, splits, joins, history, and remote changes. Compare with fresh reads. |
| Editor commands | Share exact eligibility across consumers. Start with `coveredTocRemoval` and `insertImageDryRunRefusal`. | Count speculative operations, temporary parts, and repeated plans. Test partial, protected, and tracked ranges. Revalidate each write. |
| Bookmarks | [Separate name lookup from selection state](../editor-action-work-budgets/design.md#selection-example). Share body positions. | No full lists for name checks or repeated ID copies on warm moves. Test multiple consumers, duplicates, hidden names, and changes of story. |
| Find | Check for consumers before scanning. Update affected paragraphs and refill truncated results from the remaining text. | Verify closed, subscribed, and highlighted searches. Compare order, replacement addresses, and truncation around `SEARCH_MATCH_LIMIT`. |
| Layout | Separate page membership from geometry. Inspect `placedParagraphIds`, page reuse, and table width dependencies. | Count combined IDs, remeasured cells, and discarded pages. Compare clean layout after font changes, spanning cells, and shrinking maxima. |
| Selection and review | Share range reads across hit testing, drag, auto-scroll, toolbar, highlights, and remote cursors. | Grow offscreen content while holding the viewport fixed. Check visible rectangles, frame gaps, focus, and accessibility in both adapters. |
| Editing and history | Exercise Select All, deletion, replacement, Cut, Paste, Undo, and Redo together. | Count duplicate planning and serialization. Check saved content, caret, history, and the next input. |
| Scheduling | Separate permission from cost in `createFormatBatch`. Cancel stale display work while preserving accepted edits. | Vary formatting size and controls around each cutoff. Interleave typing, composition, Save, replacement, and remote edits. |

## Before each production merge

Compare cold, warm, changed, and restored states. Check every visible result and the next input against the 200 ms ceiling. Measure opening, retained memory over 100 revisions, and disposal. Use only generated cases in shared reports.

Test two live peers, concurrent edits, deletion, remote selections, history, reconnect, and save/reopen convergence. Remove a redundant path only after these checks pass. Keep the independent reference in tests.
