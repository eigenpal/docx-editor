# Pipeline benchmark

Measures each stage of the one pipeline — bytes → parse → identity → store → layout → edit/relayout → save — on a long document, so stage-level regressions show up as numbers instead of anecdotes.

## Document reads

### Investigate a performance or interaction problem

1. Run `bun run check:reads --watch` while you edit. The tests name the action, the first excess read, and its caller.
2. Run `bun run bench:actions --triage` before you commit. Use `--base <revision>` to change the comparison from `origin/main`.
3. Fix a missing check before you change the measured code. Use generated fixtures and assert the visible result.
4. Reproduce the problem with one small document and one large document. Change one factor at a time.
5. Compare the result with a fresh layout or an independent full read. Check the first and repeated requests.
6. Make one change in the owning component. Verify edits, Undo, Redo, and a second session. Check save and reopen.
7. Run the same checks again. Reduce the limit when a test proves the smaller bound. Keep the original correctness assertions.

The triage command runs the read and formatting checks once. It writes one JSON report to stdout. Test failures and stack traces go to stderr. Check `status` and `reasons` first.

| Status | Exit code | Meaning |
| --- | --- | --- |
| `passed` | 0 | All checks finished without findings. |
| `review` | 0 | Check the listed consumers, duplicate builds, and work targets. |
| `failed` | 1 | A check failed, evidence is incomplete, or `--strict` found a review item. |

Add `--strict` to fail on all review items, including existing findings. A clean checkout can have these findings.

- `changedConsumers` lists unverified calls by source location. Test each listener while inactive, active, and after removal.
- `changedConsumers.total` counts new or changed query calls, `useEditorState` selectors, and `selectionChange` subscriptions. It also counts a subscription if the check can't read its event name. It doesn't count subscriptions to other named events.
- `changedConsumers.files.inspected` counts the source files that differ from the base. `changedConsumers.files.withChangedConsumers` counts the files that contain those calls.
- The inspected files are `.ts` and `.tsx` files in the core, React, and Vue `src` directories, including deleted and untracked files. A renamed file counts as two files. A file that Git lists as both deleted and untracked, such as after `git rm --cached`, counts once. The check skips tests, untracked files that Git ignores, and other packages.
- A zero `total` with a nonzero `inspected` means that the check found no new or changed call in those files. It isn't evidence that a test covers them. Run the tests for the changed code.
- If `inspected` is lower than you expect, check `base` in the report. It is the merge base of `HEAD` and the `--base` revision, so `--base HEAD` omits committed changes. To compare, run `git diff --no-renames --stat <base> -- packages/core/src packages/react/src packages/vue/src`. That list includes files that this check skips, such as tests, and it omits untracked files. Then pass an earlier revision to `--base`.
- `changedConsumers` is `null` if the check stops before it inspects every file.
- `observations` shows duplicate builds and violations of enforced limits. Check the owner and caller chain. A limit violation fails in either mode. One duplicate build can also exceed a work target. The two counts can overlap.
- For bookmark dialogs, check the adapter, dialog state, and request count. The closed dialog allows zero requests on selection. After Ctrl+Shift+F5, the open dialog allows one request on the next selection. To repeat one check, run `bun test ./packages/react/test/bookmark-dialog.test.tsx -t 'bookmark read limits'` or `bun test ./packages/vue/test/bookmark-dialog.test.ts -t 'bookmark read limits'`.
- `work.overBudget` lists measurements above advisory targets. Compare `peak` with `limit`. Unavailable sections are `null`.
- `routes` includes existing gaps. An unverified route can have other tests. Use `bun run bench:actions --coverage --browser --list` to inspect routes.

To compare work before and after an edit, use the same generated fixture and runtime version.

1. Before editing, run `bun run bench:actions --work > local/before.json`. Create `local/` first if necessary.
2. Run `bun run bench:actions --triage --compare-work local/before.json` after editing.
3. Check `work.comparison.changes` for new or increased warnings. Check `work.comparison.targets` for changes to a target, even if the new peak meets it.
4. Check `work.comparison.unavailable` for measurements without a baseline. Each entry in `work.comparison.removed` fails the check. Restore a missing measurement. For an intentional rename, retain the original measurement key while you compare the results.

With a compatible baseline, no `changed` reason means no new warnings, target changes, or unverified changed consumers. The comparison covers the rows from `--work`. Check `observations` separately for duplicate builds in other actions. Without a baseline, `work.comparison` is `null`. The `--base` revision selects code for coverage checks only.

The local report sets `browser.measured` to `false`. Run `bun run bench:edit:browser` for typing. Use `bun run bench:lifecycle:browser` to measure opening and saving.

Check the visible text, scroll position, focus, selection, and next input. Check again after pending work finishes. Check the 200 ms limit on an idle machine. Keep slow samples and report them.

Compare the same generated input on both revisions. Check the production build without tracing before you report a speed change. Keep diagnostic files local. Do not copy document text, user queries, or private paths into reports.

### Check an editor change

Run `bun run check:reads --watch` while editing or `bun run check:reads` once. The commit hook checks staged changes to core, React, and Vue sources, benchmark scripts, and the adapter tests that the `check:reads` script names. CI runs these tests in the test suite.

A single run checks every file in one process. Use `--jobs N` to run files in separate processes with up to N workers. Watch mode uses a pool by default. The pool checks available memory before it starts another process. On machines with up to four CPUs, the watcher groups script tests to share setup. On three or four CPUs, it groups adapter tests by package and leaves one CPU free. With one or two CPUs, all adapters share one group. Each group reruns together. Set `--jobs N` or supply an extra `-t` filter to run each watched file separately.

In watch mode, a save reruns the checks that depend on the changed file. A file can change the result of an import. For example, adding `helper.ts` next to `helper.js` can change which module loads. Adding, deleting, or moving a file reruns affected checks.

The watcher tracks the top-level directory of an unresolved relative import, even before that directory exists. It skips unresolved path aliases, symbolic links, and excluded directories such as `local/` or `node_modules/`. Save the importer to check again after adding such a module.

The runner stops outdated checks and verifies the inputs again before accepting a result. It compares input directories before and after each run. A file that was added or is missing when the run ends makes the result stale, even without a watch event. A file reader outside `KNOWN_READERS` makes its check run on every save.

The first failure appears on stderr while tests run. The summary counts both new and unchanged results. Each file must run a matching test by default. With an extra `-t` filter, at least one test must match across the selected files.

Put `read limits` in the name of each check that you add to a registered file. A registered script file fails when the filter skips one of its tests. A registered check with `test.skip` or `test.todo` fails in every file. To leave out a slow test or a test without a read limit, add a reason to [check-reads-omitted.ts](./check-reads-omitted.ts). One reason covers one test. The line number in a failure is a best-effort hint. The adapter files also hold other tests, so the runner cannot tell when a second check there loses its name. It cannot see a deleted check, an empty list of sizes, or a test that `test.only` hides. CI rejects `test.only`.

The first check reads the [registry](./read-registry.ts). It fails for each of these problems and names the read ID, the path or value, and the fix:

- An owner or a test path is missing or malformed.
- An owner has no file, isn't an exported function, or appears twice.
- A registered test file doesn't exist.

The watcher starts this check before the other checks that wait. It reruns the check after you change the registry, an owner, or a module that an owner imports. It also reruns the check after you add, delete, or move a registered test, but not after you edit one. On a small machine, this check stays out of the script group. To run only this check, use `bun test ./scripts/bench/read-registry.test.ts`.

With `--watch` or `--jobs`, the registry check records the source that it loads and the tests that it finds. When a passing check ends, the runner compares this record with the saved files. If they differ, the check runs again, even if you restored the files while it ran. The check also runs again if you save a file without a record during the run, such as a preload, `package.json`, or `tsconfig.json`. The check runs at most three times in total. If the third run isn't confirmed, the summary lists the check as not current and fails.

This comparison has limits:

- The comparison happens when the check process ends. With `--watch`, a later save runs the affected checks again. With `--jobs` and without `--watch`, the runner doesn't see a later save. Run the command again after you save.
- Every other check compares only the saved files before and after its run. If you change and restore a file during that run, restart the watcher or run the command again.
- The runner can't see a `package.json` or `tsconfig.json` that exists only during the run. Without `--watch`, it also doesn't compare `bun.lock`, `bunfig.toml`, or `.bun-version`.
- In both modes, the runner doesn't check `node_modules`. It can also miss a change in another file that a `tsconfig.json` extends. The watcher recognizes only names that match `tsconfig*.json`. Without `--watch`, the runner compares only files named `tsconfig.json`. After one of these changes, restart the watcher or run the command again.
- `bun run check:reads` without these options, and a direct `bun test` command, don't compare files.

If a file goes away and comes back while a check fails, only the registry check runs again. For any other check, or when a whole directory goes away and comes back, restart the watcher to clear the failure.

The registry check doesn't run the registered tests, so it doesn't prove that a test exercises its owner. Run the test yourself after you change the owner. The check can't see a repeated read ID, because the last entry replaces the first. The CI test suite finds it with a [type check](./check-reads-registry.test.ts).

The package script registers the files. A path in it that is not a test file fails the run. You can add files, directories, and test options after `bun run check:reads`. The rule above does not apply to the files that you add, or to any file when you add a `-t` filter. In a direct `bun scripts/bench/check-reads.ts` call, the words before the first option are the registered files. A direct call without `-t` runs every test and doesn't report skipped tests.

The runtime reads the `check:reads` script at startup. When that script or a runner module changes, the runner stops and prints a restart command. Review the change before you restart. If the script uses shell syntax, add your original arguments to the printed command. The runner doesn't stop when you edit [check-reads-loaded.ts](./check-reads-loaded.ts), because only the check processes load it. Restart the watcher after you edit that file or install dependencies.

Other `package.json` fields and configuration changes rerun all checks. The watcher then follows the new import targets, such as a changed path alias. It recognizes `package.json`, `tsconfig*.json`, `bun.lock`, `bunfig.toml`, and `.bun-version`. Restart the watcher after you change `jsconfig.json` or another file that a `tsconfig.json` extends. Also restart it after you replace a directory that holds one of these files, or move in a directory above the target of a missing path alias. If a path alias has several targets, restart the watcher after you add a file at a target that takes priority over the current one. If a save temporarily breaks the JSON or removes a runner module, the watcher withholds the summary. It reports the result when it can read the original script and modules again. A direct `bun scripts/bench/check-reads.ts` call keeps its own file list.

Watch mode also previews edits to `.ts` and `.tsx` files in core and both adapters. It compares saved files with the commit at startup. Restart the watcher after you switch branches. The preview names changed consumers, possible duplicate calls, and collection reads while the generated tests run. Follow the file and line to the caller. Check the named owner before you copy a collection. Use `bun run bench:actions --consumers` to check the caller against the generated actions.

When you save a file that declares a read owner from the [registry](./read-registry.ts), the preview prints the command for the owner's registered test. It distinguishes a change to the owner from a change elsewhere in the file. If the file exports the owner from another declaration, or might export it through `export *`, the preview also prints the command for the registry check. That check accepts a re-exported function and fails if no file defines the owner. If the file no longer declares or exports the owner, the preview asks you to update the registry. The preview reads the registry at startup. Restart the watcher to update the preview after you change the registry, even though the runner doesn't stop. The registry check reads the saved registry and needs no restart.

The preview follows fixed local aliases, nested destructuring, and calls through `bind`, `call`, or `apply`. It skips queries on the browser Permissions API. An editor parameter can shadow a browser global.

A preview is advisory. Calls in separate branches can look identical. The preview can miss mutable aliases, data passed across files, and later copies of a stored list. The preview doesn't run a registered test. That test might not run the changed line, and it doesn't verify the owner's callers. The preview ignores comments between top-level statements, but not comments inside a function. It doesn't report a new call to an owner unless it already recognizes that read. Only the generated checks measure executed work. If the preview cannot start, the tests still run.

Run `bun lint --no-script <file>` for a new selection listener. The `docx/review-selection-read` warning flags document lists in selection listeners and `useEditorState` selectors. It follows one local helper call and `useCallback` wrappers. Check that a mounted consumer needs each read. A warning does not prove a regression. The Go To tests check selection moves before opening, while open, and after closing in both adapters.

The [action check](./action-work.test.ts) moves a selection, reads each toolbar slot twice, and exercises bookmark queries and commands. The [React](../../packages/react/test/bookmark-dialog.test.tsx) and [Vue](../../packages/vue/test/bookmark-dialog.test.ts) tests check a closed and an open dialog. This covers those paths only. It does not measure browser latency.

- A failure names the action and exceeded limit. Follow the caller to the requesting feature. Find the owner with `bun run bench:reads --list`.
- An advisory shows existing work above the target. Lower the limit in the same change that removes the work.
- To cover another consumer, add an `action` case under `read limits`. Verify its result. Unspecified counters have a zero limit. Test the consumer off, on, and off again. Vary unrelated content while holding the requested output fixed.

See the [design](../../openspec/changes/editor-action-work-budgets/design.md) for the selection example and coverage checks.

The [adapter selector check](./action-selector-case.ts) mounts two control components in each adapter. It moves the caret into and out of a bookmark, and it switches to viewing mode and back. Then it removes the controls, moves the caret, mounts the controls again, and moves the caret again.

- The [recorder](./action-selectors.ts) wraps `useEditorState` in the test only. It identifies each hook instance with `useRef` or an object that the component creates during setup. A stable selector keeps a stable wrapper.
- The recorder attributes every selector to its first adapter frame, in source or in the adapter test. A run with no adapter frame fails as unattributed.
- Each action compares every site with its exact count of hook instances. A missing site, an extra site, a changed count, a second run of one instance, and a changed selector identity fail. Two instances that share one selector are not a duplicate.
- The limits table lists the host chrome and one control component. The check scales the controls by the number of mounted copies. After the controls unmount, any run at a control site fails as a leak.
- A proper tail call to `useEditorState` can remove the hook from the stack. The note checks then count the two test callers. The coverage runner keeps full stacks for read checks. It requires the two hook locations before it credits the note selectors.
- A measured defect in one mode gets an exact run count in `runs`. In the hook adapter, `ImageInsertProvider` creates a new `isEqual` function on each render. Its selector runs twice when the mode changes. A fix or a regression fails the check.
- Only a check that passes every action records caller evidence for `bench:actions --consumers`.
- To cover other controls, add a limits table and a case module. Reuse `watchSelectors`. The [fault tests](./action-selectors.test.ts) check the recorder itself.

The [drawing check](./action-drawing-selectors.ts) moves the caret from text to a chart, a picture, and a shape. It checks each control and the picture dialog as the selection changes. It counts calls per hook, chart reads, and command checks in both adapters. A hook that repeats a read stays unverified. Removing the controls must stop the reads. The built-in chart pane reads data once. A custom pane gets separate data and format results.

### Check duplicate reads and scans

The [list and table checks](./action-list-table-case.ts) use the context menus and dialogs in both adapters. They count each selector and query by its source line. Only the visibility selectors run while all menus and dialogs are closed. The checks track calls and hook instances separately. This identifies repeated reads in one mounted component. Run them with `bun test ./packages/react/test/action-list-table.test.tsx ./packages/vue/test/action-list-table.test.ts`.

The runtime can omit a function that ends in `return useEditorState(...)` from the call stack. The checks use its caller only when the function contains that return alone and the line calls no other hook. Set `BUN_JSC_useTailCalls=0` to keep these frames during investigation.

Run `bun run check:reads`. The [action recorder](./action-attribution.ts) groups requests by owner, input identity, and mode. Two requests can share one result. Multiple builds for the same live inputs produce one warning per group. The report shows the callers and the work. The larger fixture supplies the advisory examples. Both sizes enforce the limits.

The [Find cases](./action-work.test.ts) count story walks separately from visits to the cached paragraph list. Frame discovery and matching each visit the list. A warm query must skip both visits. The tests vary paragraph count and run count independently. They check addresses after insertion, Undo, and Redo. The [engine plan](../../openspec/changes/incremental-document-reads/roadmap.md) lists the Find and bookmark work that these checks measure.

The [generated variants](./action-shapes.ts) keep 16 paragraphs and one result. Each variant changes pagination, table rows, nesting, scripts, fields, stories, or tracked insertions. A query must build no index, including the first header highlight. The truncation tests stop counting a single query after the first extra match. A second query in the batch can still reach the last paragraph.

The [header jump check](./action-story-jump.ts) measures four actions separately: `header Find`, `first header jump`, `repeated header jump`, and `edit after header jump`. No action can index the header, because the ID of a parsed node names its place in the story. Each jump must show and select the match and scroll to it. The edit is an `insertText` command, not a key press, and the check excludes the search refresh that follows it. A failure gives the command for its case, such as `bun run check:reads -t 'header jump read limits with 8 paragraphs and 1 runs in each'`.

When you add an owner, count builds at the owner and requests at its callers. Add a positive control for each probe and a failure case for extra work. Pass a boundary for known eviction, invalidation, or required validation. The recorder discards input keys on completion or cancellation. Incomplete samples fail the check. The synchronous checks exclude work that runs after the action returns.

### Check page visits during selection

The [page checks](./action-pages.ts) keep the caret on the last page of two generated documents. They count visits to each page and to both paragraph orders. The checks include six public reads, twelve keyboard bindings, and selection changes with zero, one, and two listeners.

Run `bun run check:reads`. Check the first vertical move and range extension. In plain text, a selection notification must not read other pages to find a floating drawing. The tests limit each earlier page separately. A page count needs no page visits. Page geometry can visit each page once. The report counts visits to earlier pages as `otherPageVisits`. Its target is zero for a local selection.

The 128-page check prints one advisory for each counter with work above its target. The advisory names every such action. For example, `127/0` after an action means 127 visits against a target of zero. In the pointer report, the second number is the enforced limit instead. An action leaves the line when it reaches its target. The other actions stay visible. Both document sizes check that the advisories name each measured action above its target.

The advisory lists callers from all of its actions. To see the callers of one action, run `bun run bench:actions --work`. Find the row with that action and `size` 1024, the paragraph count of the 128-page document. This command keeps tail-call frames, so it can name a different line in the same call path. To repeat only this check, run `bun run check:reads -t 'keyboard read limits with 128 pages'`.

The same test then edits the document, undoes the edit, and sends PageUp and PageDown twice. It checks the exact paragraph and offset after each key. In a new layout, the first key to a page looks up each paragraph on the target page whose lines the layout doesn't know. PageUp looks up eight paragraphs. PageDown looks up seven, because the layout knows the paragraph where the caret started. In these generated documents, each of these lookups needs a search of every page. A layout can use one index of all pages after 32 lookups. These documents stay below 32 lookups, so the check doesn't cover the index. The searches grow with the page count. The enforced limits record that existing work, and the advisory target stays zero. For these keys, `otherPageVisits` excludes both the start page and the target page. A repeated key must not read any other page.

When a page or a paragraph order passes its limit, the line after `from` made that read. It can be an existing reader, and several features can share one reader. The message therefore groups the listed reads of that page or order by call path and gives a count for each path. A path starts at the reader, and the line after each `<` is its caller. A caller in the same file shows only its line number. If the list has more than one path and all paths end with the same outer callers, the last line gives those callers one time. Look for a path or a caller that your change adds. If a change removes a search, lower the limit in that change.

The paths are evidence and don't always identify the cause:

- The message describes only the first page or order that passes its limit.
- The list ends at the first read above the limit. Its heading compares the number of listed reads with all reads of that page or order. Later reads aren't in the list. With a limit of zero, the list has one read. PageUp and PageDown have that limit for both orders. After you fix the read, run the check again to find the next one.
- If an existing line repeats a read, only the count of its path changes. To see the normal counts, remove your change, lower that limit by one, and run the check again. When the limit equals the normal number of reads, the list then shows all of them.
- The runtime can remove a function that ends in a call from the stack. The command in the message sets `BUN_JSC_useTailCalls=0` to keep such a function.

These checks count synchronous reads of the page list and the two paragraph orders. They don't count walks of the document tree, scans of the painted page, reads of cached page records, or work that runs after the event returns.

### Check line reads after typing

The [line check](./action-line-reads.ts) types 51 or 2,000 words into one paragraph, and then one key. It counts how often each caller reads the paragraph's line list. A caller that reads the complete list again makes the next key slower as the paragraph grows.

Run `bun run check:reads -t 'line read limits'`. A failure names the action, the phase, the source file, the reader, both locations, the count, and the limit.

- **A listed reader is above its limit:** remove the repeated pass. If one failure lists several locations, compare their counts with the limit.
- **A reader is new:** reuse an answer that the action already has, such as the caret geometry. If the read is necessary, add the source file and the reader to `EACH_ACTION`, and explain why.
- **A read is in `later tasks` or `geometry request`:** do the work once, in the edit. These phases have a limit of zero, so moving work to the next frame or a zero-delay timer doesn't pass the check. If the read must be later, give the phase its own limit, and explain why.
- **An advisory says to lower a limit:** the reader does less work than its limit. The check passes. Lower the limit in the same change. The message gives the current `before` and `after` passes, or their sum if both lists have the same length.
- **The probe saw no edit reads:** the edit no longer reads the new lines through `paragraphLinesFor`, or the spy misses the reads. Check the spy, or update the control.

`EACH_ACTION` records existing work, including repeated passes. It isn't a target. For example, `surface-pages.ts` requests the caret position for both ends of the selection, even when they are the same. Limits add up for each source file and reader, so a removed pass can hide a new pass in the same file.

The check covers synchronous reads through `paragraphLinesFor`, for one local user and one body paragraph in a viewport one page tall. It mounts the page surface without `createDocxEditor`. It doesn't limit reads in longer timers or idle callbacks, later reads for the public editor state, adapter renders, deferred layout, documents with following paragraphs, remote carets, or code that reads page fragments directly. It doesn't count characters, shaping, or a copy of the list that a caller reads again.

### Compare action work

Run `bun run bench:actions --work > work.json` for aggregate measurements on generated documents. The [performance workflow](../../.github/workflows/bench.yml) compares the same action, fixture, size, phase, and runtime version. It reports new or increased warnings and changed targets. Each list shows at most five measurements and counts the rest. A missing head case fails the run.

If measurements have no baseline, the comment gives the reason. If the read check failed on the base commit, run the same command on the commit that the comment names. It can pass on the head. For a pull request from a fork, check the workflow annotations or `comment.md` in the `edit-bench-report` artifact.

Keep the advisory target separate from the enforced test limit. For example, Find can visit each paragraph twice. The target is one visit per paragraph. Register each reported action in [action-report.ts](./action-report.ts). Change the fixture version when you change its content or interpretation. Reports contain relative caller paths and counters. They exclude document text, queries, and object identities.

### Check action coverage

Run `bun run bench:actions --consumers` to check changed queries and selection subscriptions with the read tests. The check follows local selector alternatives, event constants, query arguments, and aliased hooks. It checks destructured parameters, bracket access, and bound methods. Mutable aliases and wrappers in other files can escape this check. The commit hook compares your files with `HEAD`. Other runs use the merge base with `origin/main`. Use `--base <ref>` to change the comparison.

Run `bun run bench:actions --coverage --list` to see uncovered routes. This runs the read and formatting tests. CI adds `--browser` to verify dragging and typing in order. Coverage checks the result and work limits. The standalone benchmarks also check timing. Each run starts with empty evidence. Skipped browser cases remain unverified.

Use `bun run bench:actions --consumers --list` for all matching sites in the engine and both adapters. It includes untracked files. It reports sites without a matching action check, including dynamic calls. Other tests may still cover these sites. The commit hook checks only changed sites.

The consumer report lists editor input listeners from `addEventListener`, `onWindow`, and `onDocument`. The watch preview reports a changed listener with its event, file, and line.

- For an unregistered callback, add the handler to `action-handlers.json` and test the event in a mounted editor.
- For an unresolved event or callback, check the binding. Inline functions, object methods, and ambiguous aliases can need manual inspection.
- For a registered callback without evidence, check the runner and each required case in `action-cases.json`.

A captured callback can serve several events. Check each event separately. A callback capture alone cannot verify which event fired.

The [probe](./action-routes.ts) reads commands, toolbar slots, menus, and the public API report. It tests both platform shortcut sets in editable and read-only body text. Table and form contexts need separate cases. A toolbar state check cannot verify a toolbar click.

1. Add your scenario to [action-cases.json](./action-cases.json). Specify the runner, generated fixture, expected result, limits, and exact routes.
2. Check the result and work in the runner. Call `checked` after the assertions. A failed process invalidates its evidence.
3. Call `observeCaller(kind)` from the adapter test spy. Use `observeCaller(kind, source)` for a specific core source path. List the source path and query or subscription in `callers`.
4. For each changed input handler, update [action-handlers.json](./action-handlers.json) and its case in [action-cases.json](./action-cases.json). For unchanged routes, add the reported file key and reason to `reviews`.
5. In a mounted test, capture `editorFrames()` inside a spy that the handler calls. Pass those frames to `checked` after you verify the result. The check matches the source file, line, and column to the handler. Use each capture once. Give each check a distinct name. For a `create…` factory that returns an object, also claim the callback that ran, as in [Check a callback from a factory](#check-a-callback-from-a-factory).
6. List each size and variant separately in `checks`, such as `picture-40` and `picture-1024`.

#### Check a callback from a factory

A registered factory such as `createDirectionChordHandler` returns several callbacks. Its own route means that at least one of them ran. Each callback also has a route with its name, such as `handler:surface-direction-chord.ts:createDirectionChordHandler.keyup`. Only a frame inside that callback verifies the route.

Coverage and triage count a callback without evidence as unverified. To list the names, run `bun run bench:actions --coverage --list`. Both commands fail with `New gap` when you add a callback, even if a check runs another callback from the same factory. When you change a callback, they ask for its own evidence or a reason in `reviews`. `--consumers` doesn't make this comparison.

To verify a callback, pass its route, the route of its factory, and a frame from the callback to `checked`. Add both routes to the case, because a change to a callback also changes its factory. A read of an event property can also supply the frame. For example, `keydown` of the direction shortcut reads `event.location`, so its check puts a getter on that property of the dispatched event. Check the result of the action too, because the read shows only that the callback ran. If the callback makes no call and no read that a test can spy on, leave the gap and check its result in a separate test. For example, `disarm` only clears a variable. The [direction tests](../../packages/core/src/editor/__tests__/paragraph-direction.test.ts) check that a pointer press and a loss of focus cancel the shortcut.

A frame can verify a callback only if one named function in the factory supplies it. Use a method, a function in the property, a `const` function, or a function declaration that nothing reassigns. A callback stays unverified in these cases:

- `let` declares it, or the code assigns it again.
- A spread, a computed name, an accessor, or a wrapper such as `debounce(onKey)` supplies it.
- One function has two names, or two `return` statements supply one name.
- The function is outside the factory, or the factory returns the object through a variable.

A part of the object without a readable name gets a name such as `[unknown 1]`. No frame can verify any of these forms. Return one named function, or add a reason in `exclusions`. The number follows the order in the object, so an exclusion for `[unknown 1]` can pass to a different part. Check that exclusion again when you change the object. When you change a file that has such a callback, coverage and triage ask for a reason in `reviews`. Any edit to the file counts, even a comment, because any code there can supply the callback. The comparison doesn't follow imports.

A route shows that the callback ran. It doesn't show which event or branch ran. If a callback sends another event, a frame from the inner callback verifies both, because both are running. A change to a helper in the factory asks for evidence of the factory only, and a case for any callback can supply it. Test each callback that uses the helper.

`bun run check:reads` can miss a deleted check or a size that is absent from a table. Run `bun run bench:actions --consumers` to find these. It prints `Missing result check` with the case, the route, and each lost check, such as `picture-1024`. The command runs `bun run check:reads` first. If a read check fails, the command stops with that error. Fix the check, and then run the command again.

The commit hook runs the same command when you stage files in `scripts/bench`, in the source of core, React, or Vue, or in an adapter test that the `check:reads` script names. It checks your working tree, not the staged version, so an unstaged fix can hide a staged problem. If you change only the `check:reads` script, or a test helper outside `scripts/bench`, run the command yourself. The command compares the read checks with the current `action-cases.json`, so it cannot find a check that you also remove from that file. Run `bun run bench:actions --coverage` to compare the file with the base. It prints `Lost coverage` for the removed check, and it also covers the formatting check. Add `--browser` to cover dragging and typing.

`--consumers`, `--coverage`, and `--triage` also fail when a check records a name that no case declares for its runner. They print `Unknown result check` with the name and the runner. Add the name to `checks`, or correct the name passed to `checked`. A case without `checks` uses its case ID. A renamed check prints both `Missing result check` and `Unknown result check`.

The [keyboard checks](./action-keyboard-input.test.ts) send Left, Shift+Right, text input, and both Ctrl+Shift direction shortcuts to the painted pages. They check the selection, text, paragraph direction, Undo, and Redo. Viewing must preserve the document. Each handler needs a separate capture, including the key listener and the callback that it calls.

Run `bun test ./scripts/bench/action-keyboard-input.test.ts` to check two and eight pages. It also checks Tab and Shift+Tab between table cells on four and 12 pages. If a read exceeds its limit, the test shows the action, limit, and lines that read it. Check the Ctrl+Shift advisory for repeated searches through the paragraph IDs.

The same file centers two paragraphs on the last page and checks two rounds of Undo and Redo, with and without a scroller. The caret moves to page one before each step, so the step must bring back the selected range. The [limits](./action-history-range.ts) count reads of each page in the old and new layouts. They do not count paragraphs or time. Each step also checks the saved alignment, the position of each line on the last page, and the scroll position. If a step reads less than its limit, it passes and prints an advisory with the lower number.

The monitor reads the paragraph order before each step, which caches it. So only the first Undo returns to a tree without a cached order, and a later step cannot show that the engine builds this order again. The page limits do not count the work to build an order. Run `bun test ./scripts/bench/action-history-range.test.ts` to check that one more read of any page fails. These checks use one local editor. They do not cover collaboration.

A failure lists every line that read a page, not only the line with the new read. To find the new read, get the same list from the base branch. On the base branch and on your branch, temporarily replace `verifyHistoryRange(name)` in `action-keyboard-input.test.ts` with this call:

```ts
verifyHistoryRange(name, ({ index, limit, run }) =>
  run(index === 0 ? { target: 0, other: 0, total: 0 } : limit)
);
```

Set `index` to the failing step: 0 for the first Undo, 1 for the first Redo, 2 for the second Undo, and 3 for the second Redo. Run the test on both branches and compare the counts by line. An added line is a new read. A higher count on the same line shows a repeated call of its function. Line numbers can differ between the branches. Then restore the call.

The [editing key checks](../../e2e/edit-browser-typed-keys.ts) press Enter, Backspace, Delete, their Ctrl combinations, Shift+Enter, Ctrl+Z, and Ctrl+Y in Chromium. Run `bun run bench:actions --coverage --browser` to include them. They use a caret in plain body text with no queued formatting. Each edit must give the exact text, breaks, and caret. Undo must restore the original, and Redo must restore the edit. A reopened save must keep the text and breaks. Viewing must refuse each key.

These checks observe the result of each key. They do not show that the `pendingBreak` hook ran. Test queued formatting, selections, tables, lists, and Meta or Alt combinations separately.

To run only the editing key checks, create a directory for the results and name it in `ACTION_EVIDENCE_DIR`. Without this variable, Playwright does not register the test.

```bash
mkdir -p local/editing-keys
ACTION_EVIDENCE_DIR=local/editing-keys bun run bench:edit:browser -g 'coverage for editing keys'
```

Each passing run adds one line to `local/editing-keys/results`.

The [pointer checks](./action-pointer.test.ts) press, drag, cancel, and extend a selection in editing and viewing modes. They verify that pointer release and cancellation end capture. They also right-click a field in a text box and check that the caret enters the field. Those page limits include the layout of the open text box. The table divider check counts calls to the divider search and names the listener that made each call. It allows one search for each move over the pages or the resize handle. The [composition checks](./action-composition.test.ts) cover queued typing, input method text, cancellation, paragraph joins, and viewing mode. They also check that Ctrl+Enter waits for the composition to finish before inserting a page break.

The [lifecycle checks](./action-lifecycle.test.ts) replace an edited document and check the new text on the page. A load reads the package once. The counter includes `readOoxmlPackage` and the start of each stepped package read. It excludes other ZIP and XML operations. A main document part of at least 256 KiB defers opening until after a painted frame. The checks cover a save during that delay and a save after opening. Run `bun test ./scripts/bench/action-lifecycle-witness.test.ts` to check that bypassed handlers get no credit.

The checks edit the replacement document, save twice, edit again, and reopen the saved bytes in a fresh editor. They verify the saved XML independently. A save reads no package and visits each saved element and text node once, plus one visit per paragraph. After one edit, the limit is two visits per paragraph plus eight. A repeated save without an edit visits no nodes. Negative controls bypass handlers and inject an extra parse or serialization.

The [cell save checks](./action-save-scans.ts) edit one paragraph in a large table cell and save the package in steps. One document has a nested table with many rows. The other has many paragraphs in one cell. Both have unformatted text. The checks compare the saved body with the generated markup. They count element visits, not time or layout.

In `bun run bench:actions --work`, look for these reads:

- `store.blockScan`: Visits by the export checks in the first save step and in later steps. A first save scans each element at most once. After an edit, the limit is 64 visits with the nested table and 1,024 in the wide cell. A repeated save scans nothing. A scan that moves to a later step does not fail the check, but the report shows it above its target of zero. `repeatVisits` counts elements that one save scans again. The first location repeats the read, and the second one read the element first. Check both.
- `store.markup`: Visits by the part serializer. A first save reads each element twice, and a save after an edit reads each one once.
- `store.save`: All visits, and `otherVisits` outside both owners. More than 64 `otherVisits` fail the check, at every size.

A loop that reads only the direct children counts as one visit. It counts as zero on an element that the edit replaced. Keep `node.children` in a variable, or a recursive loop counts the parent again.

Lost reuse above a limit fails the check. Use `--triage --compare-work` to find scans that move to a later step. To repeat only these checks, run `bun run check:reads -t 'cell save read limits'`. To check them with injected faults, run `bun test ./scripts/bench/action-save-scans.test.ts`.

Each step uses the [handler witness](./action-handler-witness.ts) to check which handlers ran. A capture identifies only the innermost handler. An outer handler needs a separate capture from its own code. Each check uses one capture from a step that verified its handler.

The [page monitor](./action-gesture-pages.ts) counts reads of the target page, each other page, and the paragraph order. Composition steps also monitor layouts and orders that the step publishes. Counting starts at the first cache lookup for a layout and the cache insertion for an order. It excludes earlier reads inside layout. The monitor keeps the target page number across layouts. If a break moves text onto another page, the monitor counts those reads against that page's limit.

A failure shows each source line over the limit and the calling handler when available. The composition test also calls `flushPendingInput()` directly. Reads from this call have no event handler. The [commit queue test](../../packages/core/src/editor/__tests__/composition-commit-queue.test.ts) checks that the editor commits composed text in a later task without this call. The totals exclude reads in that later task.

Each composition step has an exact net total for the other pages. `passes` and `addedPageReads` in [action-composition.test.ts](./action-composition.test.ts) set it. More reads and fewer reads both fail `bun run check:reads`. Each page limit leaves room above the reads of the step, so it can miss one extra scan. It catches reads that collect on one page. An added read and a removed read can cancel out, so the total can hide an equal swap.

- **If the reads increase:** Compare the reported lines with main, and remove the extra scan. To list the lines on main, set `passes` to `0` for that step there, and run the test.
- **If the reads decrease:** Run `bun test ./scripts/bench/action-composition.test.ts` to include 128 pages. The drop on 128 pages shows whether to lower `passes` or `addedPageReads`.

A control adds one scan to each step and checks that the total refuses it. The page limits don't apply to this control.

`bun run check:reads` checks a press, drag, release, and selection change on two and eight pages. The pointer report shows actual reads outside the target page and the total limit, such as `3/4`. The eight-page fixture catches extra reads spread across pages even when no page exceeds its own limit. On page eight, the table check measures entry, movement between tables, movement back to text, and the hide timer. During composition, the total also covers the page that Ctrl+Enter adds. Run `bun test ./scripts/bench/action-pointer.test.ts ./scripts/bench/action-composition.test.ts` to include 128 pages. Run `bun test ./scripts/bench/action-gesture-witness.test.ts` to test the monitor with injected faults.

The [clipboard checks](./action-clipboard.test.ts) send copy, cut, and paste events to documents with two and eight pages. They exercise the same commands and verify the clipboard formats, selection, text, Undo, Redo, and the next edit. Both paste routes must use the HTML from a cut when the plain text differs. The read limits distinguish a caret that you place from the caret after an edit.

Each size and mode claims only the commands that succeed through `commands.exec` in a measured step on its own editor. Setup outside a step and clipboard events do not count. If `bun run bench:actions --consumers` reports `Missing result check: clipboard command:cut. No evidence from clipboard-8`, restore the measured cut step for eight pages. The two paste steps have separate check names, so one step cannot hide the loss of the other. The cut event also has its own check names, such as `clipboard-cut-8`, because a copy event doesn't verify `onCut`.

A copy of 400 paragraphs writes plain text immediately. The check counts reads during that event and waits for both clipboard formats. Two more checks copy a document two times, with a footnote in each of its last 40 paragraphs. One has 64 paragraphs on eight pages. The other has 400 paragraphs on 50 pages, so its HTML follows the event in one clipboard write. The viewport paints the first two pages, and the selection adds the last page. The second copy reads no page. The check doesn't see a clipboard write that starts after two rounds of the browser queues. Other checks cover empty selections, empty pastes, viewing mode, a text-only clipboard, and write failures. Run `bun test ./scripts/bench/action-clipboard-witness.test.ts` to check the diagnostics with injected faults.

The [text box check](./action-textbox-opening.ts) types the first key in a text box while the document is still opening. It counts reads of each body paragraph that is not displayed yet, from the body or from the block list that `storyBlocks` returns. A read counts with or without a cache lookup. Fixed lookups of the first and last of these paragraphs have no limit.

The text box check counts the reads that make a private copy or index, but not later loops over that copy or index. For example, ten loops over a new copy count as one read of each paragraph. It also misses loops over a list that `storyBlocks` has not returned yet, loops that stop at the displayed paragraphs, and work after `flushPendingInput()`. It covers only the first key, and its document has no `REF` or `LISTNUM` fields. Test documents with these fields separately. Don't stop a scan at the displayed pages, because later paragraphs can hold these fields and their targets.

Only the browser drag and typing checks use visible results in place of handler frames. Their exceptions name both the check and the route. Key routes, including the editing keys, need no source frame. A different handler needs a mounted test. The coverage check ignores changes to spacing in case descriptions.

The [format checks](./action-format-results.test.ts) run 13 commands and 19 toolbar slots on four characters in the second of three paragraphs. They compare the saved file, a reopened copy, the painted text, and the reported state with fixed values. They also check Undo, Redo, and a second press of each mark and list. Each second press records its own name, such as `second-press-list.bullet`. Separate checks verify that Viewing refuses each action and that the same action works in Editing.

These checks call the toolbar functions and don't click a control. The font, size, color, highlight, line spacing, and style controls take a value and need separate checks. A second press of an alignment or direction slot isn't checked, and neither is a switch between two marks or list kinds. The checks don't prove the position of a paragraph on the page, and they set no limit on document reads. Undo keeps an unused list definition in the saved file. Run `bun test ./scripts/bench/action-format-results.test.ts` to see the command and the first difference. If a command refuses or throws, the output includes the reason.

Coverage reports that each declared route has evidence. It doesn't measure how many values or documents a check tries, and it can't detect a removed assertion. When several steps share a route, record a name for each step, such as `format-color` and `invalid-color`, and list the names in `checks`. Give invalid values and unavailable actions their own cases, so a removed step or test prints `Missing result check`. Run `bun run bench:actions --coverage` to find these. `--consumers` runs only the read checks.

New gaps, stale cases, and lost checks fail CI. Use `exclusions` for routes with a reviewed reason. Existing gaps stay visible. A new query in another panel needs its own test. Dynamic calls and unmatched sites produce advisories. A source location alone cannot establish excess work.

The [review control check](./action-review-controls.test.ts) mounts the review module, which other read checks leave out. It types inside and beside a content control, and it accepts and rejects a change beside the control. It covers one editor and two connected editors, with an empty and a populated review queue. Each decision also runs Undo and Redo.

An edit moves the node index to the new document. A lookup by ID in the previous document builds a complete second index, so the limit is zero builds for the control question. After a vertical cell merge, the index can't tell that its IDs are unique. The limit is then one build per key, and the check fails if a key reads the complete review list instead. A key inside a control changes the control, so each editor can read that list once.

A failure names the count, its limit, the source lines that asked, the owner, and the owner's test. The limits are upper limits, so an edit that costs less still passes. `check:reads` uses up to 256 paragraphs. Run `bun test ./scripts/bench/action-review-controls.test.ts` to include 1,024 paragraphs and the injected faults. To count the sibling blocks that one answer reads, run `bun test ./packages/core/src/binding/__tests__/review-patch-controls.test.ts`.

### Check visible typing and the next input

Run `bun run bench:actions --profile` to measure typing in the browser. Use `--controlled` on a dedicated machine to build the production example and enforce the 200 ms ceiling. The default development run reports every breach. Add `--self-test` to inject a delay on each side of the first frame in separate trials.

The [probe](../../e2e/action-profile.bench.spec.ts) types five pairs after one warmup on the generated long document. It checks the model, painted caret, and visible prefix at a rendering opportunity and in the following task. It verifies all painted text in the target paragraph after layout finishes. This estimates presentation time from a trusted keydown. It cannot measure display hardware latency.

The probe sends the next input without waiting for layout to finish. Check `overlappingInputs` before drawing conclusions about deferred work. Pair completion includes driver time and a final layout check. The heap change includes edit history. This case does not replace the [typing acceptance tests](../../openspec/changes/sub-frame-large-document-typing/specs/large-document-typing-acceptance/spec.md).

### Test opening and a large paste

Run `bun run bench:actions --profile --large` to build the production example and generate a numbered document in memory. Read `opening.visibleMs` from fixture delivery to the first visible list number and its paragraph. Compare it with `opening.readyMs` for full layout. This second time includes waiting for the shaped font measurer and the next test driver poll. The [browser test](../../e2e/large-input.bench.spec.ts) dispatches three 50,000-character clipboard events. Each paste gets a real key and two Undo commands. It checks the model, text at the selected offset, caret position, final layout, and both Undo results, including the visible caret and selection. `throughNextMs` measures each paste through the next visible key. It includes the time to send the key from the test driver. Use `issues` to find every response at or above 200 ms. Add `--controlled` on a dedicated machine to enforce the limit. The clipboard events bypass system clipboard access. Browser measurements use a rendering opportunity and the next task.

The same command measures five full copies of the generated document. Each sample reports two times from the copy event. `eventMs` ends when the editor supplies plain text. `formattedMs` ends when both clipboard formats are ready. It includes the event time. The test checks the text, list markup, and embedded fragment without using the system clipboard. Compare the first copy separately from later copies.

### Trace overlapping edits

Run `bun run bench:actions --profile --controlled --self-test` to compare two production builds of the example. Both builds run the same typing pairs. The first build excludes the recorder and tests the injected delays. The second build adds the [layout recorder](./action-deferred.ts) through a [test configuration](../../e2e/action-profile.vite.ts). Without `--controlled`, the self-test reports timing breaches without failing on them.

Compare `scriptBytes`, `heapChangeBytes`, and the first and next input timings. The script size includes lazy chunks. The heap measurement follows garbage collection and includes edit history. Repeat the run before attributing a small difference to recording.

The [overlap cases](../../e2e/action-profile-deferred.bench.spec.ts) split the first of 4,097 generated paragraphs. They hold the layout continuation until the browser delivers the next key. Typing supersedes the first pass. A caret move lets that pass finish. Both cases check the model, painted text, and caret.

- `beginMs`, `returnMs`, and `endMs` start at the initiating keydown. They mark layout entry, preview or synchronous return, and publication or termination.
- `foregroundSteps` and `deferredSteps` count generator advances. The time to publication includes waiting. Use the separate visible result for input latency.
- The recorder rejects missing results, unfinished passes, and more than 16 passes per run. It exports no paragraph text or identifiers.

### Inspect an individual read

Find an existing reader before adding a traversal or cache. Run these commands from the repository root.

```bash
bun run bench:reads --list
bun run bench:reads
bun run bench:reads --large --profile --runs 5 --json
bun test ./scripts/bench/read-bench.test.ts
```

The [registry](./read-registry.ts) identifies owners, inputs, lifetimes, tests, and measured counters. Use `--list --json` for tools. Entries without counters describe existing readers outside this experiment.

`bun run lint` warns when a linear search bypasses the index on `documentOrder`. Use `paragraphIndexIn` for positions or `indexPositions(order).has(id)` for membership.

The benchmark generates separate documents for the engine and the [experimental TOC reader](./read-spike.ts). Both variants use the engine for navigation. It checks both against the expected answers after opening, editing, Undo, and Redo. Use `--runs` for 1 to 25 pairs. The first implementation alternates between pairs.

- `toc` measures the first removal step for fully covered tables of contents. The engine checks coverage at each step. A complete index build or a visit during that build fails the generated benchmark.
- `front`, `chain`, `repeat`, and `tail` measure navigation in that order. `maxReadsPerPage` counts visits to the most frequently read page. Fragment counts include all fragments on each page read.
- `retentionFallbacks` counts navigation cursors discarded after they exceed 10,000 retained entries.
- `--profile` adds elapsed milliseconds per read. Setup, editing, layout, and paint fall outside these timings.

The benchmark groups [warnings](./read-warnings.ts) by severity, reader, variant, counter, and limit. Check the peak and affected steps. Use the read ID with `--list` to find the owner and test. JSON includes a `warnings` array.

An `advisory` identifies work above the experimental target. A `regression` exceeds an enforced limit and fails the command and [CI test](./read-bench.test.ts). Missing or invalid counters also fail both checks.

Start with the caller. For example, `toc.indexVisits` counts work in `store.node` during `editor.toc` planning. Inspect repeated planning before adding a node cache.

Use the [design](../../openspec/changes/incremental-document-reads/design.md) and [delivery plan](../../openspec/changes/incremental-document-reads/roadmap.md) for migrations. Run `bun run bench:edit:browser` separately to check visible interaction latency.

### Check navigation work

Run `bun test ./packages/core/src/layout/__tests__/leading-break-reads.test.ts` to compare destinations and both lookup orders. The first jump reads one page. The break chain reads two more. The repeat reads none. The jump to the end finishes the same walk.

Run `bun scripts/bench/leading-break-retention.ts` for 100 generated revisions. Compare retained maps first. The heap samples include runtime work and garbage collection. Use `bun x playwright test --config e2e/navigation-bench.config.ts` for opening, a bookmark jump, and the next input. Set `NAVIGATION_CONTROLLED=1` on a dedicated machine to enforce the 200 ms ceiling for both inputs.

## Client startup

Install Playwright Chromium and run `bun run build:packages`. Run the benchmark from the repository root.

```bash
bun run bench:startup
bun run bench:startup 10 4 sample
bun run bench:startup 10 1 blank 20
```

The arguments specify the run count, CPU slowdown, document, and download speed in Mbps. The defaults are five runs, normal CPU speed, a blank document, and no network limit. A positive download speed also adds 35 ms of latency. The sample uses `e2e/fixtures/comprehensive-element-test.docx`.

The benchmark builds production Vite apps from the package exports. It uses the default chunk settings. Each run uses a fresh browser context and compressed files from a local HTTP server. The document bytes are already available. Compare runs on the same machine under similar load.

| Measurement | What it measures |
| --- | --- |
| `initialRouteGzipBytes` | Compressed JavaScript before opening a separate editor route. The initial route uses `customFonts` and `blankDocumentBytes` or the adapter's `useDocxSource`. |
| `fullEditorGzipBytes` | Compressed JavaScript for a first screen with the full editor. Both sizes count static imports and exclude CSS, fonts, and dynamic imports. |
| `initialScripts`, `largestScriptBytes` | Number of initial scripts and size of the largest script before compression. |
| `loadedMs` | Navigation to the end of module initialization. |
| `readyMs` | Navigation to the first editable frame with a visible page, toolbar for adapters, and text for the sample. |
| `typedMs`, `keyToTextMs` | Time to the first frame with the typed character, from navigation and from keydown. |
| `fontMenuMs` | First click to the frame with visible font choices in React or Vue. |
| `settledMs` | Navigation to the frame when the remaining pages finish layout. This can include edits during layout. |
| `firstPages`, `finalPages` | Page counts at the first editable frame and after layout finishes. |

Times are medians in milliseconds. Each app must support typing, undo, and redo without another script request. The benchmark checks the font menu and Escape in both adapters. It also delays a separate document request until the loading indicator and toolbar appear.

The benchmark rejects initial helper routes over 100 KiB compressed. It also rejects builds with an initial script over 3 MiB before compression. The default editor must exclude the ProseMirror projection and standalone React select controls.

## Bulk revision benchmark

Compare filtered accept/reject with individual review decisions at 100, 1,000, and 10,000 revisions. See [Bulk revision benchmark and review](./bulk-review.md) for commands, measurements, and scope.

## Editing regression benchmark

For repeatable optimization work on the repository-owned, synthetic 200-page reviewed fixture:

```bash
# Human-readable medians, p95s, and deterministic layout-work counters
bun run bench:edit

# Capture before/after results
bun run bench:edit --json > /tmp/edit-before.json
bun run bench:edit --compare /tmp/edit-before.json

# Override the fixture or repetition counts
bun run bench:edit path/to/document.docx --runs 15 --warmup 3

# Rebuild or verify the deterministic synthetic fixture
bun scripts/create-synthetic-long-edit-fixture.mjs
bun scripts/create-synthetic-long-edit-fixture.mjs --check
```

There are also two deterministic 500+ page fixtures for the structural-edit scenarios (Enter, Backspace-join, Ctrl+Enter). They are generated on demand — too large to commit — and their SHA-256 is pinned by the gates, so regeneration is byte-identical:

```bash
bun scripts/create-synthetic-massive-edit-fixture.mjs
bun run bench:edit e2e/fixtures/generated/synthetic-massive-multisection.docx
bun run bench:edit e2e/fixtures/generated/synthetic-massive-singlesection.docx
```

`synthetic-massive-multisection.docx` is the repeated-copy shape a user produces by pasting a template until the document passes 500 pages: 105 sections, ~8.4k top-level blocks, repeated multi-page tables with `w:tblHeader` rows. `synthetic-massive-singlesection.docx` is the same content as one section with chapter-style `w:pageBreakBefore` headings. Both can also be loaded in the demo (`?fixture=synthetic-massive-multisection.docx`) after copying them into `e2e/fixtures/`.

The command runs fixed edits at fixed early and middle-document paragraphs against a fixed text measurer. Every measured round starts from a fresh store and a warmed layout session, so edits do not accumulate between samples. It reports two kinds of evidence:

- **Work counters** (`placed/total`, reused pages, full passes, cache hits/misses/evictions) are hardware-independent and reveal algorithmic improvements or regressions.
- **Median and p95 timings** measure the user-facing cost but remain hardware-sensitive. Compare repeated runs on the same machine; no wall-clock benchmark can be independent of CPU load, power mode, or thermal state.

The scenarios cover one-character typing, a text insertion that wraps onto new lines, and explicit hard breaks at middle and early positions. Baseline comparisons verify the fixture's SHA-256, so changed document bytes cannot masquerade as a performance change. The normal test suite pins their deterministic work counters; wall-clock timings stay a manual comparison. This benchmark intentionally excludes browser paint, React, and DOM selection; use the demo Perf HUD when validating those layers.

Run timing comparisons sequentially. Concurrent benchmark processes compete for CPU and can hide or exaggerate timing changes; the structural work counters remain deterministic either way.

## PDF export benchmark

Measures `exportPdf` in the built `@docx-editor.dev/docx-to-pdf` package, from DOCX bytes to a finished PDF. The command generates its documents, uses packaged fonts, and needs no network access. It accepts no document path, so a report never contains customer data.

```bash
mkdir -p local
bun run build:pdf
bun run bench:pdf

# A long document: fewer repetitions keep the run short
bun run bench:pdf --pages 500 --rounds 1 --runs 1

# Save the report, or keep the DOCX and PDF files in a new directory
bun run bench:pdf --json > local/pdf-before.json
bun run bench:pdf --keep local/pdf-bench

# Confirm that the checks report known defects
bun run bench:pdf --self-test --pages 3
```

Run the build again after each source change. The command refuses a build when a declaration file is older than its package sources, or a script is missing or older than a source file in its build record. It compares file times only, so it cannot detect a build that was edited by hand. `--keep` creates its directory and refuses a name that exists, so it never replaces your files. Use another name for each run.

Both documents have the same pages, paragraphs, runs, tables, and letters. `repeated` has the same words on each page. `varied` rearranges the letters of each word on each later page. If only `repeated` becomes faster, repeated content is one possible reason. One comparison does not prove the cause: repeat it at another size, and use a profiler.

Each time is a median. The import, first export, and warm export rows also show the range of their samples. Treat a difference that is smaller than the range as noise. The JSON report has every sample.

- **Import and first export:** each round starts a new Node.js process for each document, with `NODE_ENV=production`. The operating system can still hold package files in memory.
- **Warm export:** later exports in the same process. Each one gets a new copy of the same bytes. The earlier PDF is released first, without a forced garbage collection.
- **Phases:** `open`, `layout`, `paint`, and `save` come from `result.timings`, in whole milliseconds. The phase medians might not add up to the median total.
- **Peak memory:** the largest resident memory since the process started. It includes Node.js, the package, and every earlier export in that process. It never decreases, and it is not the memory of one export. Linux reports it as `VmHWM`. Other systems use `maxRSS`, which can also include memory from the process that started the export.

The command does not compare times or memory with a target. Exports use the default limits of the package, which the JSON report lists in `settings.exportLimits`. An export that exceeds a limit, such as 60 seconds, stops the command with code 1 and no report. Use fewer pages in that case. Each process also has a limit of 30 minutes. Compare results only from the same idle machine with the same `settings` and input `sha256` values. An output hash changes when the PDF changes, which can be correct.

The command exits with code 1 when an output check fails:

| Check | What to look for |
| --- | --- |
| `file` | An incomplete file, or one that a PDF reader rejects. |
| `pages` | Missing or additional pages in the PDF, or a wrong `pageCount` from any export. The generator sets the expected count. |
| `text` | Missing, repeated, or reordered text. The message names the first page and character. |
| `position` | A wrong page size, or text outside the margins. |
| `fonts` | A font that is missing or embedded more than once. |
| `unused-objects` | Page or font output that is in the file, but that no page uses. |
| `diagnostics` | A problem reported for content that the converter supports. |
| `same-output` | An export of the same bytes that does not produce the checked PDF. |
| `font-resolutions` | A document that is opened more than once in one export. |
| `compressions` | Page or font output that is compressed, but is not in the PDF. |

A separate process counts work, so the counts do not affect the times. The JSON report lists the counts and diagnostic codes of a first and a warm export in `documents[].work`, also when all checks pass. These values do not depend on the speed of the machine. Later warm exports get the page count, size, hash, and diagnostic checks, but the command does not count their work. It cannot detect duplicate work that starts only in a later warm export.

If you interrupt the command, end it with `SIGTERM`, or close its terminal, it stops the export and removes its temporary directory. During the check of a finished PDF, it stops when that check ends. Closing the terminal also stops a command that you start with `nohup`. A `--keep` directory always stays.

A forced stop, such as `SIGKILL`, runs no cleanup. It can leave a `docx-pdf-bench-` directory in the system temporary directory, and an export that is running can continue until it finishes or reaches a limit. The command never removes a directory from another run, because that run can be active. Remove it yourself after you check that no benchmark is running.

The checks read the text and structure of the PDF, not its appearance. They cannot detect:

- Text at the wrong place inside the margins, or lines that overlap.
- Invisible text, such as white or covered text.
- Wrong glyph shapes, missing table borders, or a page with a rotation.
- Discarded output that is not compressed with `deflate` or `deflateSync` from `node:zlib`. The `compressions` check does not count other functions, such as `gzip` or `deflateRaw`.
- Layout work that is discarded. `packages/docx-to-pdf/test/pdf-bench.test.ts` counts the layout requests of each export instead.

To find the cause of a slow phase, pass a kept DOCX file to a profiler:

```bash
node --cpu-prof --cpu-prof-dir=local/pdf-bench \
  packages/docx-to-pdf/scripts/benchmark-node.mjs local/pdf-bench/varied.docx 3
```

## Huge-document benchmarks

Prefer these when the question is typing latency. The synthetic fixtures above are built for deterministic work-counter gates; they are small enough that a whole-document regression hides inside their noise floor. The huge-document section runs the pinned 521-page reproduction (`e2e/fixtures/typing-perf-521pp.docx`, SHA-256 in `e2e/fixtures/typing-perf-521pp.manifest.json`): 12,820 paragraphs, 81 sections, tables, drawings, notes and TOCs — the shape where per-keystroke costs that scale with the document actually show. A change that looks flat on a 5-page example and saves 50 ms per keystroke here is a change worth landing; the reverse is a regression the small fixtures cannot see.

```bash
# Headless: keystroke-to-settled latency through the FULL mounted surface —
# input, flush, layout, paint, selection — on the pinned huge fixture.
bun run bench:huge

# Capture before/after results
bun run bench:huge --json > /tmp/settle-before.json
bun run bench:huge --compare /tmp/settle-before.json

# Split paragraphs until the page count changes on the pinned fixture.
bun run bench:huge --key enter --warmup 5 --keystrokes 30

# Any other document, or shorter runs
bun run bench:huge path/to/document.docx --keystrokes 10 --warmup 1

# Browser: the same fixture through the real demo UI (needs `bun run dev` on :5173).
# Fail-closed — latency prints only when the structural evidence validates.
bun run bench:huge:browser
```

Use the same key, warmup count, and measured key count for both runs. The report separates synchronous mount time (`mountMs`) from the wait after mount (`openMs`). Check `slowest` for the longest delay, including layout, paint, selection, and the page count before and after that key. Use `samples` in the JSON report to compare the same keystroke across runs. A single page change can take longer than the 95th percentile.

The headless half runs under happy-dom with the fixed measurer, so its absolute paint milliseconds are inflated relative to a browser: compare runs on the same machine and read the work counters as the hardware-independent evidence. Pagination is deterministic, so `settle-bench-gates.test.ts` pins the per-keystroke work (placed paragraphs, reused pages, full passes) inside `bun run test` — a regression on the huge document fails CI even though the wall-clock numbers stay a manual comparison. The browser half is `typing-url-audit.mjs`, which validates that trusted input reached a painted revision before it reports anything.

The same fixture also leads the CI browser benchmark: `edit-browser.bench.spec.ts` runs a `521pp-*` scenario pass on it and lists those rows FIRST in the PR-comment typing-latency table, with its work counters pinned in `edit-browser-bench-gates.ts` (`PINNED_HUGE_EXPECTED_LAYOUT_WORK`). The table itself leads with the FRAME median — the time from the input event until two animation frames later — because the input-task median it used to lead with pinned at the clock floor (0.00–0.05 ms) once typing buffered its work off the input task, and a table led by it colored nothing.

## Wasted-layout-work benchmark

```bash
bun run bench:scope-waste
bun run bench:scope-waste --keystrokes 20 --json
```

The editing benchmark measures how much one layout pass costs. This one measures how many passes the engine computes and then throws away, which is a different failure and one that timings hide: a discarded pass is paid for in full and repeated, so a small fixture lays out twice per keystroke while every median still looks ordinary.

That waste is also a correctness signal, which is why it is a gate rather than a report. A pass discarded as stale leaves the painted DOM one revision behind the model, so the post-edit caret cannot be written into the nodes on screen and the next repaint reads the pre-edit caret back — the cursor jumps to the start of the story. That was issue #361.

Each scenario types a fixed burst into a DIFFERENT story — body, table cell, a header and footer declared in the file, a header edited after a package-level op, a header created in the session, and a footnote — and reports the passes discarded during the burst. `scope-waste-bench-gates.test.ts` pins every one of them at zero, so the normal test suite fails on a regression. Every counter is hardware-independent.

Types into one story only, and you measure nothing: each story part counts its own revisions, and the body's happens to match the package's until a non-body edit or a package-level op moves one without the other. Adding a scenario means adding its name to `EXPECTED_SCENARIOS` in the gate, which fails if the list and the report disagree.

### CI performance-benchmark comment

`.github/workflows/bench.yml` runs two benchmarks on every PR that changes shipped package source, the `examples/vite` benchmark host, the benchmark fixtures, or the benchmark scripts. Test-only and documentation-only PRs skip it. Each benchmark runs twice: once on the PR merge ref (the PR merged into current `main`) and once on the `main` tip that merge ref was built against (using that commit's own copy of the scripts, in a separate worktree), so the delta isolates exactly what merging the PR changes:

- the browser typing-latency test from `e2e/edit-browser.bench.spec.ts` — keystroke handler and frame latency through the real adapter, review rail, and paginated DOM: the number a typing user feels;
- `bench:edit --runs 10` — the headless engine pipeline with deterministic work counters.

The two sides run INTERLEAVED (head, base, base, head): a whole benchmark run inherits the machine's momentary state, so back-to-back one-shot runs systematically favor one side. `scripts/bench/edit-bench-comment.mjs` aggregates each side's runs (mean of medians), renders all reports into a single sticky PR comment — the typing-latency table first, the engine table below it, plus any work-counter changes — and refuses to color a delta smaller than the observed same-side spread, so the comment measures its own noise instead of reporting it as a result. Comparability is guarded per report by the fixture SHA-256: if the fixture changed on the PR, or the baseline predates a benchmark, that section degrades to head-only numbers.

The comment compares work counters across every round of both benchmarks:

- **Unchanged** means that every round on both sides recorded the same counts. It covers only counters that have a complete pair. It never covers `staleDiscards` and `cancelledRuns`, which depend on scheduling.
- **Incomplete** lists missing, unstable, and invalid counters, scenarios whose edit differs between rounds, and excluded rounds. An unstable counter shows the value of every round without a conclusion, even when the base and head values do not overlap. Read these entries before you trust the result.
- **Excluded** rounds have an unreadable report, or a different fixture from the first readable round on their side. The comparison leaves them out.
- **Not compared** gives the reason, such as an absent report or a side with no readable round.
- **Scheduling counters differ** is advisory. It lists `staleDiscards` or `cancelledRuns` when each side has at least two rounds and the base and head values do not overlap.
- **Round counts differ** means that the two sides supplied different numbers of reports. Check the workflow log for a failed round.
- **No baseline yet** lists scenarios and counters that only the head recorded.

The browser rounds table shows a note when only some rounds record that they read the engine timings at the frame. Don't compare the `paint` and `selection` rows in that case. The background pages alone don't change the `layout` rows. See [Browser editing benchmark](#browser-editing-benchmark).

The script exits with an error, and CI fails, when no head engine report is readable. A report that repeats a scenario name is unreadable.

Collapsed tables show each round's timings and counters. The full reports are in the `edit-bench-report` artifact.

Timings in that comment are informational: shared runners are noisy, so the job never fails on a head-vs-base wall-clock delta, and the single-sample timing tails run warn-only there (`EDIT_BROWSER_BENCH_TIMING_TAILS=warn` — one scheduler stall on a shared runner trips a max-sample gate). Deterministic gates still apply — `edit-bench-gates.test.ts` pins the engine work counters inside `bun run test`, and the browser spec's structural and median-based gates fail the job when the HEAD browser run trips them; a failing BASELINE browser run only degrades the comment to head-only numbers. Fork PRs cannot receive comments (read-only token); their reports are in the `edit-bench-report` workflow artifact.

On `main`, the same workflow runs once each night instead of on every merge. It compares `main` with `main` 24 hours earlier, adds twelve engine rounds, and keeps the reports in the `edit-bench-report` artifact. A night without merges skips the run.

### Large document interaction benchmark

Run this Chromium test on an idle machine with Playwright installed.

```bash
bunx playwright test --config e2e/selection-bench.config.ts
```

Both tests generate documents in memory. Each document has 48,000 cells and 128 bookmarks. The first test uses one large table. It checks selection, auto-scroll, navigation, deletion, formatting, clipboard operations, undo, and redo. It compares the restored document with the original. The second test uses three tables with preferred cell widths. It checks cell editing, navigation, and search in the full editor.

The tests time each key from its event to a task after the next animation frame. Clipboard commands use two frames. Each action and each frame gap during dragging must stay below 200 ms. Repeat with `--repeat-each=3` to check variation. Use an idle machine for timing runs. For a separate stress test, set `SELECTION_BENCH_AUTO_WIDTH=1` to edit the single table without preferred widths. A column resize can require layout of every row and exceed the same limit.

To investigate a slow action, run the same command with `SELECTION_BENCH_TRACE=1`. Open `interactions.json` from the test output in the Chromium Performance panel. Use the named intervals in the Timings track to inspect the CPU samples for each key. Run without tracing to measure latency, because profiling adds overhead.

### Whole-document formatting benchmark

Select All, Bold, Undo, and Redo through trusted keyboard input in the real React adapter, on a long document:

```bash
bun run bench:format:browser

# Another fixture from e2e/fixtures, more rounds, machine-readable output
WHOLE_DOCUMENT_FORMAT_BENCH_FIXTURE=synthetic-tracked-numbered.docx bun run bench:format:browser
WHOLE_DOCUMENT_FORMAT_BENCH_RUNS=5 WHOLE_DOCUMENT_FORMAT_BENCH_OUTPUT=/tmp/format.json bun run bench:format:browser

# Fail when a step's median longest task exceeds a value, on a machine you trust
WHOLE_DOCUMENT_FORMAT_BENCH_MAX_TASK_MS=1500 bun run bench:format:browser
```

Each step reports its longest main-thread task (how long the page did not respond) and the time until the pages after the screen finish laying out. The default fixture tracks changes, so Bold there is a tracked format change over every run. The structural gates hold on any machine: Bold reaches every text run outside a table of contents, on a document of 50 pages or more Bold leaves the pages after the screen to the background instead of laying out every page inside the keystroke, and Undo restores the document exactly. The timing gate is opt-in.

Run it on `synthetic-long-proposal-controls.docx` for a document like a template-generated proposal: the same 243 pages with 781 content controls, one around each section, one around the table of contents, and plain text controls in the body and table notes. Documents with content controls have costs that the other fixtures cannot show. A toolbar check once read every control again for each selected paragraph, and one keypress on this fixture took more than five minutes.

```bash
WHOLE_DOCUMENT_FORMAT_BENCH_FIXTURE=synthetic-long-proposal-controls.docx bun run bench:format:browser
```

`whole-document-format-gates.test.ts` runs inside `bun run test`. It builds the same document with six sections and counts content control property reads for Select All, toolbar state, Bold, and Undo. Toolbar state may read each control a few times, and Bold a few times for each paragraph. The count does not depend on the machine. Both fixtures come from `scripts/create-synthetic-long-proposal-fixture.mjs`; `--check` verifies both.

### Browser editing benchmark

`bench:edit` deliberately stops after the store and layout pipeline. The browser benchmark drives trusted Chromium input through the real React adapter, review module, toolbar, paginated DOM, selection synchronization, and review rail:

```bash
bun run bench:edit:browser

# Save machine-readable output or change the repeated sample count
EDIT_BROWSER_BENCH_OUTPUT=/tmp/browser-edit.json bun run bench:edit:browser
EDIT_BROWSER_BENCH_RUNS=11 EDIT_BROWSER_BENCH_WARMUP=3 bun run bench:edit:browser
EDIT_BROWSER_BENCH_SUSTAINED_EDITS=120 bun run bench:edit:browser

# Reproduce rapid typing/key-repeat backlog, or run the one-minute worst-case soak
EDIT_BROWSER_BENCH_BURST_MS=5000 EDIT_BROWSER_BENCH_BURST_HZ=30 bun run bench:edit:browser
EDIT_BROWSER_BENCH_BURST_SCENARIO=arrow-left bun run bench:edit:browser
EDIT_BROWSER_BENCH_BURST_SCENARIO=arrow-down bun run bench:edit:browser
EDIT_BROWSER_BENCH_BURST_SCENARIO=word-left bun run bench:edit:browser
EDIT_BROWSER_BENCH_BURST_SCENARIO=editing-ordered-type \
  EDIT_BROWSER_BENCH_BURST_MS=100 EDIT_BROWSER_BENCH_BURST_HZ=100 bun run bench:edit:browser
EDIT_BROWSER_BENCH_BURST_MS=60000 EDIT_BROWSER_BENCH_BURST_HZ=30 \
  EDIT_BROWSER_BENCH_BURST_SCENARIO=suggesting-backspace bun run bench:edit:browser

# Isolate review-rail cost; save the burst report separately when needed
EDIT_BROWSER_BENCH_REVIEW_RAIL=0 bun run bench:edit:browser
EDIT_BROWSER_BURST_OUTPUT=/tmp/browser-edit-burst.json bun run bench:edit:browser

# Self-test: every measured input task must include this artificial delay
EDIT_BROWSER_BENCH_DELAY_MS=25 bun run bench:edit:browser
```

It reports median/p95 input-task and two-frame presentation latency alongside engine layout/paint/selection timings, Event Timing when Chromium reports it, deterministic layout-work counters, and the materialized DOM size. It also types 20 warmup plus 180 measured consecutive characters without undo in editing and suggesting modes, comparing the first and last ten edits and reporting garbage-collected JavaScript heap growth. The environment is pinned to headless Chromium, 1440×1000 at 1× scale, light mode, reduced motion, one worker, a fixed fixture, fixed edit positions, warmups, and fresh undo between samples. A separate clipboard case measures copying one or many paragraphs and pasting small or 8 KB single-line payloads, asserting the exact transferred and resulting text.

A large edit lays out the visible pages first and finishes the later pages in background tasks, so one sample combines two moments:

- **At the frame**: the input-task, frame, `layout`, `paint`, and `selection` timings. The last three are the most recent durations that the engine recorded at that point. The background pages alone don't change `layout`. If a new layout interrupts them, it can have to finish them first, and its `layout` includes that time. `paint` and `selection` describe the last paint before the frame timing ends. That can be a small repaint that follows the edit's own paint, or the paint after the background pages if they finish that early.
- **After the background pages finish**: the work counters, which then cover the complete layout pass.

The frame timing ends two animation frames after the input. It doesn't check that the edited text is on screen. Each sample has one `paint` value, not a total. The report doesn't include an earlier paint that a repaint replaced, or a paint that follows the background pages after that point. A slowdown in either one doesn't show in `paint` or its gates.

Reports that follow these rules set `config.engineTimings` to `frame`. A report without that field doesn't record when it read the timings. Its `paint` and `selection` can describe the paint after the background pages, so don't compare them with a report that has the field. Some reports without the field predate background layout and have only one paint to describe. The field can't tell those apart.

The `huge-paste-50k` scenario inserts 50,000 characters with one `insertText` input. It measures one large text insertion. It doesn't dispatch a paste event or read the clipboard. To measure clipboard paste, use the clipboard case in the same file, or see [Test opening and a large paste](#test-opening-and-a-large-paste).

The burst scenarios dispatch trusted typing, Backspace/Delete, Arrow movement, word movement, and line/document-start navigation at a fixed rate without waiting for the preceding frame, which reproduces hardware key repeat instead of hiding backlog behind Playwright waits. They report requested versus processed events, handler and completion latency, post-dispatch drain time, Event Timing queue delay, long tasks, maximum frame gap, DOM size, peak heap, forced-GC heap change, and the final model selection. The ordered-typing scenario also asserts the exact resulting text and caret after a ten-digit burst while replaying delayed browser selection echoes. The test fails on dropped or reordered events, broken virtualization, or React's maximum-update-depth error.

Browser milliseconds cannot be hardware-independent. Use the exact work counters as the CI-safe algorithmic gate, and compare repeated browser runs on the same machine. The injected-delay mode verifies that the browser measurement itself responds to a known regression rather than merely printing plausible numbers.

#### CI gates and threshold rationale

The Playwright benchmark checks for regressions:

- **Deterministic layout work** — each latency scenario pins `placed`, `total`, and `reusedPages` to the same values as headless `bench:edit` on the synthetic fixture. Browser `fullPasses` counts every full layout since the document opened. Startup performs one, because the open resolves fonts before the first layout. The browser checks that this cumulative count is one and that each measured edit adds zero full passes. These counters are hardware-independent and catch a return to whole-document layout.
- **Self-calibrated timing tails** — for input task, frame, layout, paint, and selection, `p95` must stay within `max(3× median, median + 50 ms)`. This compares each metric to itself within a run rather than pinning absolute milliseconds, which would be flaky across CI machines.
- **Engine vs input bound** — the sum of layout/paint/selection medians must stay within `max(5× input-task median, 500 ms)`, catching cases where engine sub-steps dominate the input path without requiring a fixed wall-clock budget.
- **Cross-scenario sanity** — wrap typing median must stay within `6×` single-character typing on the same fixture, preventing wrap-specific blowups while allowing hardware variance.
- **Sustained typing** — the last ten edits may not more than double the first ten (`100%` median growth cap) for input task or frame latency; per-edit maxima are capped relative to the last window's `p95`. Post-GC heap growth after 180 edits stays below 50 MiB.
- **Burst handler tails** — navigation scenarios keep the existing `< 25 ms` handler median gate (the pre-index path was seconds). All burst scenarios require handler `p95 ≤ max(4× median, median + 40 ms)` and `maxFrameGapMs < 500 ms` so multi-second stalls fail even when medians look fine. With `EDIT_BROWSER_BENCH_TIMING_TAILS=warn`, these two tail gates print a warning instead of failing; the median gate stays hard. Arrow-up, word-left, line-start, and document-start run at 2 s instead of 5 s in the default suite to keep total runtime reasonable while still asserting selection movement and latency. Backspace scenarios use the same 2 s window from the paragraph midpoint so deletion counts stay assertable without end-of-paragraph coalescing swallowing the whole paragraph. The ordered-typing echo scenario stays opt-in via `EDIT_BROWSER_BENCH_BURST_SCENARIO=editing-ordered-type` because it uses a 100 ms / 100 Hz window rather than the default burst cadence.
- **Document state** — burst typing, suggesting typing, Backspace, and forward Delete assert exact paragraph text and caret offsets where the canonical tree changes; suggesting Backspace asserts unchanged canonical paragraph length with caret movement and undo availability because tracked deletions do not remove bytes until accepted. Editing Backspace runs from the paragraph midpoint and asserts the deleted character count matches processed events (rapid end-of-paragraph Backspace coalesces into larger deletes and remains a manual soak scenario).
- **Injected-delay self-test** — unchanged: measured handler/input deltas must include at least `0.8×` the configured artificial delay in both latency and burst modes.

### Document lifecycle benchmark

The lifecycle benchmark measures the steps around editing on a long document: the first load, a reload of the same document, a save, and a refresh update applied as one undoable edit (`createDocumentRefresh(editor).applyUpdate({ mode: 'edit' })`) with 1 and with 9 changed paragraphs. It uses `synthetic-long-proposal.docx`: 242 pages with 120 tables, a table of contents field, a header and a footer with pictures, a full-page picture behind the header, and inline pictures.

```bash
bun run bench:lifecycle:browser

# More runs, saved output, or another fixture
DOCUMENT_LIFECYCLE_BENCH_RUNS=5 DOCUMENT_LIFECYCLE_BENCH_OUTPUT=/tmp/lifecycle.json \
  bun run bench:lifecycle:browser
DOCUMENT_LIFECYCLE_BENCH_FIXTURE=synthetic-long-edit.docx bun run bench:lifecycle:browser
```

Each step reports its longest main-thread task and the time until every page is laid out and every picture on a painted page is decoded. It also reports the most picture placeholders that one frame painted. The structural gates do not depend on the machine: the pages lay out, each update is accepted and adds one undo step, and Undo restores the document exactly.

The regression gate compares each median with `e2e/document-lifecycle-baseline.json` and fails above `DOCUMENT_LIFECYCLE_BENCH_MAX_RATIO` times the recorded value (default `3`). Timings under 100 ms are not gated. Set the ratio to `0` on a much slower machine, and update the baseline in the same pull request as a change that moves it.

### Opening a document

The opening benchmark measures the time from the last byte of a document to its first visible text, to the first possible edit, and to the finished layout. It builds the production example once, then opens each document in a new Chromium browser. The generated documents each stress one cost, such as a table with thousands of rows, a long numbered list, floating tables, or many formatted runs. They hold random words only. Run `bun run bench:open --list` to see them.

Before the first run, install the dependencies with `bun install`, and install the browser with `bunx playwright install chromium`. A run of every generated document takes several minutes, so choose documents with `--case` while you work.

```bash
# Every generated document, or some of them
bun run bench:open
bun run bench:open --case table-huge,list-huge

# Your own document. The report shows its file name.
bun run bench:open --file path/to/document.docx
```

To find where the time goes, and to check a change:

1. Create the ignored `local/` directory if it doesn't exist: `mkdir -p local`. Then save the results before you edit: `bun run bench:open --keep-build local/open-base --json > local/open-before.json`. The build replaces an earlier build in that directory. It refuses a directory with other files.
2. Profile one document: `bun run bench:open --case table-huge --profile`. The report splits the work before and after the first text. It lists the stages, the functions with the most time of their own, and the functions with the most time in total.
3. Find who calls a function: add `--callers <text>` with a part of the function name.
4. Edit the code, then compare: `bun run bench:open --compare local/open-before.json`. The command fails if the layout of a page differs.
5. If a difference is small, measure both builds again without a new build. The last build is in `local/open-bench/build`:

   ```bash
   bun run bench:open --build local/open-base --runs 5 --json > local/open-before.json
   bun run bench:open --build local/open-bench/build --runs 5 --compare local/open-before.json
   ```

| Column | Meaning |
| --- | --- |
| `firstText` | The first text on a page in view. |
| `editable` | The document takes edits. In a very long document, the first page shows before this. |
| `complete` | Every page is laid out with the final fonts. |
| `longestTask` | The longest time that the page doesn't respond. |
| `blocked` | The part of each task above 50 ms, added up. |
| `heapMb` | JavaScript memory in use after the open. |

Add `--counts` to count the calls of each function. The counts don't depend on machine speed, so use them to prove that a change removes work. Add `--edit` to measure typing, Enter, Backspace, and Undo after each open. With `--profile`, it also profiles each of these edits. Use `--jobs` only for layouts, counts, and profiles, because parallel browsers slow each other down. With `--json`, the report also contains the engine's own `document.open` diagnostic and layout counters.

The profiles are in `local/open-bench/`. Open a `.cpuprofile` file in the browser's performance panel to see the call tree. A report names your document's file, so keep it local.

## Running it

```bash
# Build the 20x-length profiling fixture (gitignored; ~420 KB zip, 6 MB document.xml)
node scripts/create-sample-20x-fixture.mjs

# Run the staged benchmark
bun scripts/bench/pipeline-bench.ts            # table output
bun scripts/bench/pipeline-bench.ts --json     # machine-readable

# Attribute time to functions
bun --cpu-prof scripts/bench/pipeline-bench.ts # writes CPU.*.cpuprofile

# Review-path benchmark: the same document carrying ~1,080 comments and ~800
# tracked-change sites (gitignored fixture). It also measures the tracked-change
# predicate projection (cold, cached, and after keystrokes) and filtered layout.
node scripts/create-review-20x-fixture.mjs
bun scripts/bench/review-bench.ts
bun scripts/bench/review-bench.ts --json path/to/review.docx
```

Each review-bench time is one sample with no warm-up, so use the times to profile, not to gate. In `--json` output, a measured stage has `ms`. A stage that cannot run on the document has `skipped` with a reason and no `ms`. The `fixture` and `environment` entries have `info: true`. The `values` field holds deterministic counts:

- the queue size, and the full and one-paragraph review derivations of each read or keystroke round;
- the predicate calls of each projection read, and whether the read reused the previous queue, layout filter, and visible queue (`sameQueue`, `sameFilter`, `sameVisible`).

The bench counts full and one-paragraph derivations through the review model hooks. These counts exclude other tree walks. The [review benchmark test](../__tests__/review-bench.test.ts) checks the counts against the generated XML. It also checks that typing reuses the paragraph order. The editor runs without these probes.

The layout filter uses `surfaceRevisionFilter` in the default display mode. The bench mounts no surface, so it excludes paint and the review rail. If the revision edit cannot run, the bench skips the predicate stages that depend on it.

The generator repeats the body of `sample.docx` 20 times and assigns distinct bookmark, hyperlink, and drawing IDs. The fixture has about 12,700 paragraphs, 300 tables, 1,800 bookmarks, and 100 sections. Page counts depend on the layout and the measurer. The bench uses a fixed measurer. Profile browser work separately.

## 2026-08-06 optimization pass — results

Medians of 3 runs, Apple Silicon, Bun 1.3.14, 20x fixture (521 pages).

| Stage                          | Before  | After   | Change |
| ------------------------------ | ------- | ------- | ------ |
| `readOoxmlPackage` (parse)     | 1244 ms | 770 ms  | −38%   |
| `normalizeParagraphIdentity`   | 480 ms  | 330 ms  | −31%   |
| Layout, cold                   | 911 ms  | 755 ms  | −17%   |
| Layout, no-change warm pass    | 124 ms  | 53 ms   | −57%   |
| `transact` insertText (1 char) | 30 ms   | 26 ms   | −15%   |
| Layout, incremental after edit | 125 ms  | 78 ms   | −38%   |
| `writeOoxmlPackage` (save)     | 726 ms  | 475 ms  | −35%   |
| **Total**                      | 3691 ms | 2510 ms | −32%   |

What the profiler found, and what changed:

1. **XML preflight scanned per character** (`xml-reader.ts`): `preflightForbiddenXml` did a `slice(i, i+10).toUpperCase()` at every index of a multi-megabyte part and re-sliced the whole tail for the entity regex at every `&`. Everything it can object to starts at `<` or `&`, so the scan now skips every other character and anchors the entity check with a sticky regex. ~350 ms of parse.
2. **Namespace maps copied per element** (`ooxml-tree.ts`, `ooxml-validate.ts`, `ooxml-serialize.ts`): parse, validate and serialize each copied the inherited prefix→URI map for every node, though almost no node declares namespaces. All three walks are copy-on-write now. This was the single largest allocation source (~400 ms of `new Map` in parse alone) and also speeds up every `transact`, which re-validates the touched part.
3. **Validation path strings built eagerly** (`ooxml-validate.ts`): issue paths are now derived from a shared index trail only when an issue is reported; a valid document reports none.
4. **Paragraph cache keys rebuilt and re-hashed per pass** (`layout-cache.ts`): `nodeToken` walked every paragraph subtree on every layout pass, and the joined key was a fresh multi-kilobyte string whose hash the JS engine had to recompute on every cache `get`. Tokens are now memoized per immutable paragraph/table node, and the assembled key is memoized per node so unchanged paragraphs hand the SAME string object back to the cache. In a Chrome keystroke trace on the 20x document, `ParagraphLayoutCache.get` went from ~129 ms per keystroke of self-time to unmeasurable.
5. **Whole-tree scans repeated per layout pass** (`semantic-layout.ts`, `toc-layout.ts`): `contentControlContextToken` and the three TOC paragraph-id scans ran on every pass, including no-change passes that reuse every page. All four are memoized per immutable part reference.
6. **Tables read twice per pass** (`semantic-table.ts`): `readTableStructure` is a pure function of an immutable node and scalar inputs, called by document-order indexing, flow layout and row measurement. It now carries a single-entry memo per table node.
7. **Serializer assembled strings bottom-up** (`ooxml-serialize.ts`): `serializeNode` builds into a shared accumulator with one final join, and `significantChildren` short-circuits for the (dominant) element-only child lists.
8. **Package copy per staged op** (`ooxml-package.ts`): `withPart` copies the parts map directly instead of spreading it through an intermediate entries array.

Not changed, deliberately: deep-freezing of the canonical tree (an invariant the store's immutability contract and these very memos rely on), the full fail-open revalidation in `normalizeParagraphIdentity` (kept; made cheaper by items 2–3), and every validation or security bound — no rule was weakened, only recomputation of already-proven facts removed.

Browser (Chrome, dev server, same fixture): load-to-521-pages ≈ 7.5 s wall including Vite module loading; keystroke-to-paint median ~300 ms before AND after — the engine's share shrank (item 4), but dev-mode React overhead and per-revision whole-document derivations (content-control walk, revision projection, note references, drawing projection — each a full-tree scan per edit) dominate the interactive path. Making those derivations incremental is the next lever, and it is a design change, not a micro-optimization.

## 2026-08-06 review-scale pass — results

The review fixture is `sample.docx` with 50 comments (10 of them replies anchored over exactly the parent's range) and 40 tracked changes (15 insertions, 15 deletions, 5 delete+insert replacement pairs) injected, then the body repeated 20 times with comment and revision ids uniquified per copy: ~1,080 comments and ~800 tracked-change sites over 540 pages — the "long reviewed contract" shape. Before and after are the SAME bench script (its stage names below) run against the pre- and post-change engine; medians of 3 runs, Apple Silicon, Bun 1.3.14.

| Stage                                            | Before | After  | Change |
| ------------------------------------------------ | ------ | ------ | ------ |
| `collectReviewItems` (repeat, unchanged tree)    | 116 ms | 5 ms   | −96%   |
| `collectReviewItems` (fresh root, after an edit) | 117 ms | 52 ms  | −55%   |
| `revisionItemsOf` (repeat read)                  | 86 ms  | 3 ms   | −96%   |
| `locateSites` (repeat read)                      | 54 ms  | ~0 ms  | —      |
| `commentAnchorsOfStory` (repeat read)            | 12 ms  | 0.5 ms | −96%   |
| `paragraphOrderOfPart` (repeat read)             | 13 ms  | ~0 ms  | —      |
| `hasReviewContent` (after the queue was read)    | 17 ms  | 1 ms   | −94%   |
| `reviewItems()` after keystroke (local patch)    | 7.5 ms | 6 ms   | —      |
| `reviewItems()` cold (document open)             | 207 ms | 197 ms | ~same  |

The fresh-root path is what an accept, reject, comment write or undo pays before the rail repaints; the unchanged-tree path is what any second reader (automation, a re-render, the geometry pass) pays. The cold document-open read is deliberately reported as unchanged: the first derivation builds the per-node memos either way, and the win is every read after it. What the profiler found, and what changed:

1. **Every full-tree review fact was re-derived per call** even though each is a pure function of immutable nodes. `locateSites` merged 82,800 entries into a fresh `Map` per call on warm per-paragraph memos; `paragraphOrderOfPart` walked the whole tree three times per derivation (replacement pairing, the queue's merged order, the session's cached order); `commentAnchorsOfStory` re-walked every paragraph's markers. All are now memoized on the immutable node they are a function of — the part root for merged indexes, the paragraph for marker points, the table row for tracked-row anchors — the same pattern the 2026-08-06 layout pass established.
2. **`collectRevisionSites` memoized per paragraph only**, so a document of tables re-walked every `w:trPr`/`w:tcPr` per derivation. The memo now covers table subtrees too, which also feeds `hasReviewContent` and accept-all.
3. **`anchorTrackedRows` re-descended every paragraph** looking for table rows. A paragraph CAN hold one — a textbox in a run holds block content, tables included — so the subtrees are memoized per paragraph rather than pruned: the ordinary paragraph costs one cached empty answer, and a textbox table keeps its anchors.
4. **Replacement pairing scanned every insertion per deletion.** Pairing is exact end-to-start position equality, so insertions are indexed by their start position and the scan is one lookup.
5. **The content-control gate re-walked the whole document per keystroke** (`contentControlsIn` was cached per root, and every transaction makes a new root). Outside any control, a block's entries are a pure function of the block subtree, so the walk now composes memoized per-paragraph/per-table answers instead of descending.
6. **The layout lane carried its own `paragraphOrderOfPart` copy**, unmemoized; it now re-exports the store's.
7. **The revision CARDS were rebuilt per read even when every index hit.** A real heavily-tracked document (producers mint an id per editing burst) produces tens of thousands of cards from a few thousand wrappers, and assembling them cost ~40 ms per unchanged-tree read — more than everything the index memos saved. `revisionItemsOf` is memoized per part root now, bounded like the indexes; on such a document the unchanged-tree re-derive drops from ~48 ms to ~6 ms. The paragraph-scoped view the local patch derives is deliberately uncached (each keystroke would churn the ring).

Not changed, deliberately: the local-patch keystroke path (already sub-10 ms), every validation and security bound, and the derivation SEMANTICS — the queue, its order, its threading and pairing rules are byte-for-byte the same, only recomputation of already-proven facts was removed. The shared memoized `Map` instances (`locateSites`, `paragraphOrderOfPart`) keep their public signatures; callers must treat them as read-only, which every in-repo caller already did (declaring them `ReadonlyMap` is a follow-up, being a public signature change).

Two bounds keep the memos honest under adversarial input and long sessions: cached site arrays replay through a plain loop (a spread would hit the engine's argument-count limit on a table holding tens of thousands of tracked markers), and the per-ROOT caches are bounded to recent roots (`recent-root-cache.ts`) so the undo history's retained snapshots do not each pin an O(document) derived index — per-NODE memos are exempt, because unchanged nodes are shared across revisions.

## 2026-08-20 structural-edit pass — results

The trigger was a 500+ page document (a template repeated past 500 pages: 105 sections, ~8.4k blocks, ~17k paragraphs) where one Enter or Backspace re-laid the whole document (~1 s of layout per keypress in the browser) while plain typing stayed incremental. Medians of 3 runs, Apple Silicon, Bun 1.3.14, fixed measurer, `synthetic-massive-multisection.docx`.

| Scenario | Before | After |
| --- | --- | --- |
| `enter-split-middle` | 587 ms, placed 8400/8400 | 7.5 ms, placed 5, reused 624 |
| `backspace-join-middle` | 576 ms, placed 8398/8398 | 7.3 ms, placed 3, reused 624 |
| `enter-split-early` | 590 ms, placed 8400/8400 | 7.8 ms, placed 16 |
| `page-break-middle` | (full relayout, +1 page) | 11.6 ms, placed 43 |
| `wrap-middle-text` | 22 ms, cache cold every pass | 9 ms, cache warm |
| Typing pass (17k-paragraph repro) | layout ~54 ms + transact ~16 ms | layout ~31 ms + transact ~1.6 ms |

What the counters found, and what changed:

1. **The multi-section structure key embedded absolute block bounds** (`multi-section-layout.ts`): a split or join shifts `blockStart`/`blockEndExclusive` of every section after it, so the key changed and EVERY per-section session was thrown away — one Enter re-laid all 105 sections. The bounds are gone from the key; content changes are what the child sessions' own per-block keys detect.
2. **The per-section context embedded the raw document page index** (`semantic-layout.ts`): an Enter that added one page shifted `pageIndexStart` of every section below, making each of them incomparable and forcing full section relayouts. Page numbers re-project at finalize and page shells renumber at remap, so the index is out of the context; the one real dependence — page PARITY (even/odd headers, inside/outside anchored drawings) — is tracked on the session and checked separately. Table header-repeat line ids switched to section-local page occurrences for the same reason.
3. **Retention ran per section and evicted every other section's break cache** (`layout-cache.ts`): each section's pass called `retain` with only its own keys, so a multi-section document had a 0% cache hit rate across passes — every structural edit re-measured every paragraph. The orchestrator now retains once over the union (including table-cell keys recorded per table node), entries age out over generations instead of being evicted while live, the LRU cap never evicts the current working set, and the sweep runs on a stride of passes.
4. **Convergence required an exactly equal completed-page count** (`semantic-layout.ts`): an edit that added or removed a whole page could never reconverge, so everything below re-placed. When the in-page flow state matches at a checkpoint but the page count differs, the unchanged tail is now reused through `remapPage` — same page-relative fragments, new shells `delta` sheets over — gated by `convergenceTailShiftAllowed` (title page, parity, note reserves, wrap exclusion zones refuse the shift).
5. **Content-control boundaries re-indexed every span of every page per pass** (`content-control-boundary-layout.ts`, extracted from `semantic-layout.ts`): control collection now memoizes per top-level block node, and placed geometry memoizes per page record filtered to the paragraphs controls actually name — a typing pass walks the two pages it rebuilt, not 630.
6. **Every op's lock resolution walked the whole tree** (`tree-op-content-controls.ts`): `enclosingContentControls` re-descended from the root per target; it now climbs the part's id→parent index. `transact` on the 17k-paragraph document dropped ~10× .

Not changed, deliberately: every convergence guard that must hold exactly (fragment signatures, anchor state, defer counts), every content-control lock semantic (the climb returns byte-identical chains), and the bench's round-0 oracle — every incremental result above is byte-identical to a clean full pass, asserted per scenario on every gate run.

## Paragraph cache diagnostics

Run `bun scripts/bench/edit-bench.ts --cache-diagnostics --json` to include `cacheDiagnostics` alongside each scenario's existing `work` counters. Default benchmark runs perform no cache inspections. `beforeEdit` and `afterEdit` are lifetime-counter snapshots: subtract them to isolate the edit from cold layout and warmup. They distinguish soft/hard limit pressure, stale-generation eviction, one-shot releases and explicit clears. `payload` counts unique broken-line, span and drawing records reachable through the cache.

These inspections run in a separate replay after all scenarios finish their timing rounds, so diagnostic allocations cannot disturb later measurements. Replay work counters must match the measured scenario. Inspections do not touch LRU order or hit/miss counts. Key and span text bytes describe logical UTF-16 payload, not retained JS heap: object headers, interning, shared backing storage, property graphs, DOM and WASM resources are excluded. Use the browser heap benchmark for retained heap comparisons; do not add these logical counts to post-GC heap totals.

Internal callers can inspect built-in caches with `paragraphCacheDiagnostics(cache)` and line caches with `paragraphBreakPayload(cache)` from `layout/paragraph-cache-diagnostics.ts`. Custom cache implementations return `undefined`; the public cache interface is unchanged. Inspection walks the cache, so it belongs in an explicit diagnostic action rather than every keystroke or paint. Readers are weakly associated with their owning cache.

## Browser layout and paint benchmark

Build the Vite example in each checkout. Use a different absolute output directory for each build.

```bash
OUTPUT="$PWD/local/bench-build"
bun run build:packages
(cd examples/vite && bun run build --outDir "$OUTPUT")
```

Run the comparison from the repository root. Set `BEFORE` to the first build directory.

```bash
node scripts/bench/layout-paint-browser.mjs --before "$BEFORE" --after "$OUTPUT" --runs 5
```

The default cases include the 521-page fixture, a floating table, a list pagination case, and a generated table. The generated table has a repeating header and 2,000 data rows. Pass DOCX paths, `generated-table`, or `generated-floating-table` after the options to select cases. Both generated tables use the same rows. The floating table keeps the fixture's text anchor. The script uses local files and blocks external requests. It requires Chrome by default. Use `--channel chromium` for Playwright Chromium or `--channel headless-shell` for its headless shell.

Each build opens a warm-up file. The script alternates the build order and opens each document in a separate browser tab. The JSON report contains all run times and per-document medians in milliseconds. The improvement percentage compares the sums of the medians. The script checks page counts, layout records, visible text positions, and review items across runs. Both builds hide the review rail.

If output differs, the script lists the affected checks in `mismatches` and includes each run's checksums. It finishes the comparison and exits with code 1. Check those cases before you use the totals.

- `--mode editor` measures `editor.load()` in an active editor. It excludes the file read.
- `--mode page` measures from navigation and includes application startup.
- Both modes wait for shaped text, visible images, and two consecutive ready frames.
- The script measures 12 page jumps and 12 zoom changes on documents with multiple pages. Each sample includes synchronous style and layout work. It excludes GPU presentation time.
- Use `--open-only` to skip page jumps and zoom changes.

### Measure typing in the browser

Select a document with an editable target. Use `--type body` for a body paragraph. Use `--type cell` for a table or `--type field` for a text field.

For a protected form, use `--type field` where the document permits text entry. Add `--tracked` to a text input target to test tracked edits. The editor must permit tracked changes. The script fixes the revision timestamp for these comparisons.

Use `--type start` for the first body text on page one. Use `--type first-cell` for the first table text on that page. On either generated table, these options select the title and the repeated header, respectively.

Use `--type enter` for 45 Enter presses at the start of the middle paragraph. Select a document that permits paragraph splits there. The script checks paragraph order, text, and caret position after each split. Each sample includes the page counts before and after the edit. This test uses editing mode and does not accept `--tracked`.

For Enter, `completeMs` includes the time to finish pending layout work, such as offscreen page numbers. It equals `domMs` when the visible edit finishes all layout work.

```bash
node scripts/bench/layout-paint-browser.mjs --before "$BEFORE" --after "$OUTPUT" \
  --runs 3 --open-only --type body --tracked e2e/fixtures/typing-perf-521pp.docx
node scripts/bench/layout-paint-browser.mjs --before "$BEFORE" --after "$OUTPUT" \
  --runs 3 --open-only --type enter e2e/fixtures/typing-perf-521pp.docx
node scripts/bench/layout-paint-browser.mjs --before "$BEFORE" --after "$OUTPUT" \
  --runs 3 --open-only --type cell --tracked generated-table
node scripts/bench/layout-paint-browser.mjs --before "$BEFORE" --after "$OUTPUT" \
  --runs 3 --open-only --type start generated-table generated-floating-table
```

For text targets, the script places the caret once and sends 36 consecutive text inputs. Each input must update the model, visible text, and caret. The run fails if the editor refuses the target or a check fails. The script compares page counts, layout, visible text, and review items again after the last input. It leaves source files unchanged.

Both timers start at the trusted `beforeinput` event for text or `keydown` for Enter. The `domMs` sample ends at the first DOM mutation callback that sees the expected text or new paragraph. The `frameMs` sample ends after two animation callbacks and a timer. It includes the browser frame interval and does not measure GPU presentation. The report includes every sample and the median of each run's medians.
