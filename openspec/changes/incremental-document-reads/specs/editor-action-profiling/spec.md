## ADDED Requirements

### Requirement: Actionable warnings

Development tools SHALL warn about supported cases of unnecessary work and identify the existing read owner. The benchmark SHALL distinguish experimental targets from enforced regression limits.

#### Scenario: An indexed lookup uses a linear scan

- **WHEN** core production code calls single-argument `indexOf` or `includes` on an imported `documentOrder` result or its direct constant
- **THEN** lint suggests the corresponding position or membership lookup
- **AND** unrelated arrays, slices, and searches with explicit offsets produce no warning

#### Scenario: Work moves to another jump

- **WHEN** the four generated jumps read any page twice without eviction
- **THEN** the report identifies the read, variant, steps, counter, maximum, limit, and occurrence count
- **AND** an eviction instead identifies the retention fallback

#### Scenario: History triggers index work

- **WHEN** the generated history sequence visits nodes to rebuild an index for restored inputs
- **THEN** the benchmark reports the visits without requiring a production cache

### Requirement: Deterministic work checks

Each migrated read SHALL have named counters and numeric work limits. CI SHALL check answers and limits in `scripts/bench/read-bench.test.ts` independently of elapsed time.

#### Scenario: Measurement fails

- **WHEN** a registered counter is missing, negative, nonintegral, or nonfinite in any step
- **THEN** the CLI and CI reject the measurement and identify the step and counter

#### Scenario: Counters contradict each other

- **WHEN** a complete index build reports no visits or a populated page read reports no fragments
- **THEN** the work check rejects the measurement

#### Scenario: A repeated traversal produces the right answer

- **WHEN** a read exceeds an enforced visit, plan, or build limit
- **THEN** the CLI and CI fail even if the answer and timing meet their targets

#### Scenario: History restores earlier inputs

- **WHEN** the benchmark runs a cold read, edit, Undo, and Redo
- **THEN** independent runs compare answers and report work separately for each step

### Requirement: Optional read timing

The benchmark SHALL time read boundaries only with `--profile`. An isolated read SHALL NOT establish browser latency.

#### Scenario: A developer requests work counts

- **WHEN** profiling is off
- **THEN** the benchmark records counts without reading the profiling clock or capturing a trace

#### Scenario: A browser verifies navigation

- **WHEN** a controlled run measures a jump and the next input
- **THEN** each input reaches its expected visible result in under 200 ms
- **AND** the run reports individual breaches even when the median passes

### Requirement: Benchmark isolation

Production builds SHALL exclude the registry and scenarios. Measurement JSON SHALL contain only aggregate measurements and generated scenario labels.

#### Scenario: A developer exports results

- **WHEN** the benchmark emits measurement JSON
- **THEN** it omits document paths, content, queries, node IDs, and traces
- **AND** catalog entries and local text warnings may include repository paths for owners and tests
