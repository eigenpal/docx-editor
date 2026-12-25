## ADDED Requirements

### Requirement: Fast local feedback

`bun run check:reads` SHALL exercise common inputs without a browser. Local checks and CI SHALL enforce the same deterministic limits. Known costs above the target SHALL remain visible in the local report.

#### Scenario: An agent adds a selection listener before a test mounts it

- **WHEN** an inline or locally declared selection listener directly requests a known document list
- **THEN** lint and the commit hook warn at the call site and recommend a work check
- **AND** the warning alone cannot fail the commit or establish a regression

#### Scenario: An agent changes a document read during a watch run

- **WHEN** an agent saves a changed consumer or a recognized collection read
- **THEN** the watcher identifies its source and possible duplicate calls without waiting for the mounted tests
- **AND** the preview cannot verify a consumer or replace a measured work check
- **AND** a missing preview cannot change the exit status of the generated tests

#### Scenario: An agent changes a registered read owner during a watch run

- **WHEN** an agent saves code in a file that the read registry names for an owner
- **THEN** the preview names the owner, says whether its declaration changed, and prints the command for its registered test
- **AND** if the file exports the owner from another declaration, the preview prints one command for the registry check and the registered test
- **AND** if the file has only an `export *` that might supply the owner, the preview prints the same command and does not claim that another file defines the owner
- **AND** if the file no longer declares or exports the owner, the preview names the registry and the registry check instead of a registered test
- **AND** the preview neither runs that test nor treats the suggestion as evidence for the owner or its callers

#### Scenario: A registered script check stops matching the filter

- **WHEN** a rename or a skip leaves out a check while other tests in its script file pass
- **THEN** the run fails and names the file and the check
- **AND** it gives a best-effort source line when the test file contains part of the name there, and otherwise only the file
- **AND** a test with a reviewed reason stays out without a failure

#### Scenario: A read check disappears but its manifest entry stays

- **WHEN** an agent deletes a read check or one of its sizes and runs the consumer check
- **THEN** the run fails and names the case, the route, and each lost check without a second test run
- **AND** cases for runners that did not start, such as browser cases, cause no failure
- **AND** the coverage check against the base reports a check that the manifest also loses

#### Scenario: A commit changes only a registered adapter test

- **WHEN** an agent stages a change, a deletion, or a rename of an adapter test that the `check:reads` script names
- **THEN** the commit hook runs the consumer check once, before the slower gates
- **AND** a commit without such a test, `scripts/bench`, or editor source does not start the consumer check
- **AND** if the hook cannot read the registered names, it runs the consumer check

#### Scenario: A read check records a name that no case declares

- **WHEN** an agent adds a size or mistypes a check name, and no case for that runner declares the name
- **THEN** the consumer, coverage, and triage commands fail and name the check, its runner, and the correction
- **AND** a declared name that the run lost keeps its own error
- **AND** the commands use the evidence from the same run

#### Scenario: An inactive consumer requests a list

- **WHEN** selection changes with no bookmark consumer
- **THEN** a bookmark list request fails the check even if the elapsed time stays below 200 ms
- **AND** the error identifies the action, reader, observed work, limit, source, and reproduction command

#### Scenario: Selection moves with a subscriber

- **WHEN** the caret moves inside and outside one bookmark in two documents of different lengths
- **THEN** the check verifies membership and counts copied IDs independently of cache hits
- **AND** the check verifies that work stops after unsubscribe

#### Scenario: Toolbar formatting follows the caret

- **WHEN** a selection change places the caret in a paragraph of a long document
- **AND** the same toolbar read searches every page for the lines of that paragraph
- **AND** the first page that names the paragraph has its first line
- **AND** fewer than 32 other paragraphs have used the lines or the formatting of that layout
- **THEN** the formatting read visits no page before that page
- **AND** it can visit later pages that another formatting read in that layout has reached
- **AND** any other formatting read can start at the first page
- **AND** every read gives the same answer as a read from the first page of the same layout, also while its last pages still show the previous layout
- **AND** this limit does not include the search for lines

#### Scenario: An action serves multiple consumers

- **WHEN** a second subscriber reads bookmarks during the same selection change
- **THEN** the check counts the combined work against one action limit
- **AND** the report distinguishes list requests from copied paragraph IDs

#### Scenario: A caret in text has no floating drawing

- **WHEN** the caret moves through ordinary body text with zero, one, or two selection listeners
- **THEN** the first search for a selected floating drawing visits only the pages that draw the paragraph
- **AND** a repeated search on the same layout visits no page

#### Scenario: A caret needs the published drawings

- **WHEN** the paragraph anchors a drawing, joins another paragraph, or sits in a table, header, footer, or note
- **THEN** the first search visits page 1 through the page of the first matching drawing, and visits each page once
- **AND** it visits no other page, except as the next scenario states
- **AND** a search without a match visits every page once
- **AND** later searches on the same layout visit only the pages that no earlier search indexed
- **AND** a later search for another paragraph can visit that paragraph's own pages one more time
- **AND** an edit that publishes another layout discards these results
- **AND** the facts that placement stores for this search hold no document node, so a layout that outlives its document does not keep the document's content
- **AND** no search visits more pages than a search from page 1 that stops at the first match, except as the next scenario states

#### Scenario: A paragraph starts after the page of its drawing

- **GIVEN** a layout publishes a drawing for a paragraph on a page before the first page that draws that paragraph
- **WHEN** a search for that drawing is the first search on the layout that needs the published drawings
- **THEN** it visits page 1 through the page of the drawing, and one more page: the first page that draws the paragraph
- **AND** repeated searches on the same layout visit no page
- **AND** the extra visit occurs at most once per layout, and never after another search indexed a page
- **AND** the extra visit can occur again on a later layout
- **AND** this limit applies to every cause, including each revision view that joins paragraphs across pages: the proposed view for a tracked paragraph deletion or move source, and the original view for a tracked paragraph insertion or move destination

#### Scenario: The probe misses the measured reader

- **WHEN** a positive control cannot observe a known read
- **THEN** the check fails instead of reporting zero work

### Requirement: Verified action coverage

The development report SHALL identify uncovered routes. CI SHALL reject lost coverage and new routes without a scenario or justified exclusion.

#### Scenario: An existing gap and a newly introduced gap

- **WHEN** a branch adds an uncovered command alongside an existing uncovered command
- **THEN** the report names both and the coverage check fails on the added command

#### Scenario: Another route invokes an existing command

- **WHEN** a shortcut or toolbar control invokes a covered command through a new binding
- **THEN** the check detects the binding independently of the scenario manifest
- **AND** coverage for the old binding cannot satisfy the new one

#### Scenario: A procedural handler changes

- **WHEN** a change adds or modifies a gesture handler or its registration
- **THEN** CI requires an inventory update or a reviewed reason why the routes remain unchanged

#### Scenario: A handler factory returns several callbacks

- **WHEN** a check runs one callback that a registered factory returns
- **THEN** the report verifies the factory and that callback, and lists every other returned callback as unverified
- **AND** a callback that is absent from the base fails the coverage check until a case runs it or an exclusion gives a reason
- **AND** a changed callback needs its own evidence or a reviewed reason, even if a check runs another callback from the factory
- **AND** a callback stays unverified if no single function in the factory supplies it, or if two names share one function
- **AND** any edit to the file of the factory asks for a review of each callback that no single function in the factory supplies

#### Scenario: An input listener has no action evidence

- **WHEN** an agent lists editor input consumers
- **THEN** the report distinguishes missing registrations, unresolved bindings, and registered callbacks without action evidence
- **AND** the watch preview identifies changed input listeners by source location and event when known
- **AND** an ambiguous local name cannot borrow evidence from another callback

#### Scenario: A new subscriber uses a covered command

- **WHEN** a new selection subscriber requests an existing query outside the exercised scenarios
- **THEN** the coverage report flags the caller as unverified even if the command passes

#### Scenario: An action returns the wrong result

- **WHEN** a benchmark finishes without verifying the expected outcome
- **THEN** the route remains unverified and the benchmark fails

### Requirement: Work attribution

The benchmark SHALL attribute work to the initiating action. CI SHALL fail on missing counters, incomplete measurements, and exceeded work limits.

#### Scenario: Two callers request one answer

- **WHEN** both callers request the same read with equivalent live inputs
- **THEN** the report distinguishes requests from builds and identifies duplicate builds
- **AND** a shared answer with two lookups triggers no duplicate-build warning

#### Scenario: Input arrives during deferred work

- **WHEN** an earlier action finishes layout after a second action starts
- **THEN** the report attributes that layout to the earlier action
- **AND** a changed input, eviction, or required validation cannot cause a false duplicate warning

#### Scenario: An extra traversal finishes quickly

- **WHEN** visits exceed a scenario limit
- **THEN** the work check fails regardless of elapsed time

#### Scenario: A change moves an advisory target

- **WHEN** a comparable measurement has a different advisory target from its baseline
- **THEN** the pull request comment reports the change, even without a new warning
- **AND** each listed change shows its previous and current peaks and targets
- **AND** the comment gives no all-clear message
- **AND** a measurement with a new or increased warning appears only in the warning list

#### Scenario: A comment list exceeds its limit

- **WHEN** a comparison has more than five new or increased warnings, or more than five other target changes
- **THEN** the comment shows five entries of that list and counts the rest
- **AND** the warning count includes how many hidden warnings have a changed target
- **AND** the target change count includes how many hidden changes have a higher peak

### Requirement: Complete action timing

A controlled browser run SHALL check each visible result against the 200 ms ceiling and any stricter applicable budget.

#### Scenario: A fast preview delays typing

- **WHEN** a preview appears immediately and the next input takes at least 200 ms to appear
- **THEN** the controlled run fails and reports that input even if the median passes
- **AND** the report distinguishes preview, follow-up, and final completion

### Requirement: Bounded measurement

Disabled profiling SHALL add no per-node clock reads or trace allocations. Shared reports SHALL contain only aggregate work, timings, and approved labels.

#### Scenario: Instrumentation exceeds its recording limit

- **WHEN** an action exhausts the recording budget
- **THEN** collection stops for that action and the result identifies incomplete data
