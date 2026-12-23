## ADDED Requirements

### Requirement: Local feedback for editor changes

The development command SHALL report incomplete evidence, changed consumers, duplicate builds, and excess work without instrumenting production.

#### Scenario: Check the changed consumers

- **WHEN** a change adds a subscriber without an action check
- **THEN** the report identifies the source location and the strict command fails

#### Scenario: Distinguish an empty comparison from files without a changed consumer

- **WHEN** the report finds no changed consumer
- **THEN** it gives the number of source files that it inspected and the number that contain a changed consumer
- **AND** these counts cannot change the status or claim test coverage
- **AND** a comparison that stops early reports no counts

#### Scenario: Check a work failure

- **WHEN** a generated check detects repeated builds or an excess scan
- **THEN** the report identifies the action, inputs, caller, owner, and command to reproduce the problem

#### Scenario: Check incomplete evidence

- **WHEN** an action check fails or omits a measurement
- **THEN** the command fails and never reports a missing counter as zero

#### Scenario: Separate browser evidence

- **WHEN** a developer checks a change without running a browser
- **THEN** the report names the separate interaction and latency checks and marks them as unmeasured

#### Scenario: Compare work before and after a change

- **WHEN** a developer supplies a generated work report from before an edit
- **THEN** the report distinguishes increased warnings from existing findings and reports unavailable measurements separately
- **AND** incompatible reports and missing current measurements fail the check
