Use the [delivery plan](roadmap.md) to coordinate dependent PRs. Each section below has its own verification.

## 1. Development spike

- [x] 1.1 Add the discovery rule and catalog. Verify exported owners and test paths.
- [x] 1.2 Compare generated inputs through editing, Undo, and Redo.
- [x] 1.3 Test work limits, invalidation, eviction, and answer equality.
- [x] 1.4 Add optional timings and aggregate JSON.
- [x] 1.5 Document the commands, decision, and limitations.

## 2. Warnings

- [x] 2.1 Warn on linear searches of indexed body order. Test aliases, shadowing, slices, offsets, and reference tests.
- [x] 2.2 Report grouped warnings for excess visits, including work shifted to later jumps. Identify retention fallback separately.
- [x] 2.3 Enforce the engine baseline and the experimental limits in CI. Keep timing optional.

## 3. Leading-break navigation

- [x] 3.1 Preserve the full traversal in tests. Record baseline work for point reads and full enumeration in both orders.
- [x] 3.2 Implement one resumable layout reader. Preserve positions, complete map identity, and page numbers for existing consumers.
- [x] 3.3 Compare production results with the reference for split cells, repeated headers, columns, drawings, and trailing breaks. Enforce the [work limits](specs/incremental-document-reads/spec.md).
- [x] 3.4 Test page replacement, eviction, and disposal. Measure peak and retained memory over 100 revisions. Document the chosen budget.
- [x] 3.5 Verify jump destinations, first visible result, and next input in a controlled browser. Check cold opening for regressions.
- [x] 3.6 Verify remote selections with two real peers during concurrent editing, deletion, Undo, and Redo. Check convergence after save and reopen.
- [x] 3.7 After these checks pass, remove duplicate production walks and the superseded spike reader. Keep the independent reference and work tests.
