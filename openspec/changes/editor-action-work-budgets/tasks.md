Start after the read catalog and warning tools. Use a short stack for sections 1–3. Section 4 can start after section 1.

## Local feedback spike

- [x] Observe session reads before mount. Test selection, toolbar slots, subscriber removal, and bookmark commands at two sizes.
- [x] Check closed and open dialogs in React and Vue. Run the same tests locally, in the commit hook, and in CI.
- [x] Inject extra reads and check the reported caller, owner, and limit. Verify watch mode.
- [x] Warn on direct list reads in selection listeners. Test a new panel before any scenario mounts it.

## 1. Coverage PR

- [x] 1.1 Discover routes independently. Test added shortcuts and toolbar controls for existing commands, plus a changed gesture handler.
- [x] 1.2 Add the manifest and coverage command. Test base comparison, missing commands, stale entries, exclusions, and failing result checks.
- [x] 1.3 Connect existing [selection](../../../e2e/selection.bench.spec.ts), [typing](../../../e2e/edit-browser.bench.spec.ts), and [formatting](../../../scripts/bench/whole-document-format-gates.test.ts) scenarios. Report remaining gaps.
- [x] 1.4 Compare changed consumer sites with exercised callers. Test a new panel using an existing query and a dynamic subscription.

## 2. Profiling PR

- [x] 2.1 Correlate input and deferred phases. Test overlapping actions, cancellation, stale publications, and disposal.
- [x] 2.2 Verify the expected frame and next input. Inject delays before and after paint. Test both sides of 200 ms and equality.
- [x] 2.3 Measure disabled and enabled overhead, bundle size, and retained memory. Check report redaction.

## 3. Work checks PR

- [x] 3.1 Inject duplicate builds, cheap hits, hidden work, and eviction. Check owner and caller attribution.
- [x] 3.2 Vary one factor per generated pair. Start with pages, runs, table rows, nesting, scripts, fields, stories, and review ranges.
- [x] 3.3 Test exact limits and limit breaches. Verify CI failures and PR warning comparisons against a base with missing measurements.
- [x] 3.4 Document the commands and how to add a scenario. Link measured opportunities to the [engine plan](../incremental-document-reads/roadmap.md).

## 4. Coverage by feature

- [ ] 4.1 Add missing routes in separate PRs by feature. Include gestures, composition, lifecycle actions, and public reads.
- [ ] 4.2 Exercise successful commands, explicit refusals, and empty results. Verify the resulting state for each route.
- [ ] 4.3 Check that every applicable route has a passing scenario or a reviewed reason for exclusion.
