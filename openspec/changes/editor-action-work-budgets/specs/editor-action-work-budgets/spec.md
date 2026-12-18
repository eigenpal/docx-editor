## ADDED Requirements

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
