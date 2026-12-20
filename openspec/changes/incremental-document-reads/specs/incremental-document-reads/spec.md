## ADDED Requirements

### Requirement: Discoverable read ownership

Each catalog entry SHALL identify the question, typed owner, inputs, lifetime, work, and test. Lifetime SHALL describe invalidation and retention. Production callers SHALL use the owner directly.

#### Scenario: An agent searches for an existing read

- **WHEN** the agent runs `bun run bench:reads --list`
- **THEN** the catalog distinguishes model order, display order, membership, and geometry
- **AND** it distinguishes measured reads from inventory-only entries

#### Scenario: An owner moves

- **WHEN** a registered export or test path disappears
- **THEN** the catalog test fails and identifies the stale reference

### Requirement: Safe and bounded reuse

Readers SHALL reuse answers only for equivalent inputs. Each reader SHALL bound retained state and recompute exactly after eviction or uncertain invalidation.

#### Scenario: A layout changes

- **WHEN** two layouts share paragraph IDs but have different page breaks
- **THEN** each lookup returns the position for its own layout

#### Scenario: A picture can replace a long text selection

- **WHEN** a local toolbar checks an untracked range of consecutive body paragraphs
- **AND** the editor proves that deleting each middle paragraph leaves no content or marks
- **THEN** the preview checks the two partial deletions, their join, and the drawing insertion
- **AND** a repeated check reuses the result only for the same part, endpoints, and field mode
- **AND** uncertain ranges, collaboration, and actual insertions use the existing complete checks

#### Scenario: A picture selection crosses whole bookmarked paragraphs

- **WHEN** a local picture check encounters a single bookmark around a paragraph of literal text
- **THEN** the check uses the resolved marker pair for that part
- **AND** moving a boundary inside the checked interval reads only the two boundary paragraphs
- **AND** the boundary preview keeps both markers of a partially selected bookmark
- **AND** moving a boundary across whole bookmarks does not request another bookmark list
- **AND** the preview retains full bookmark indexes for at most eight recent roots
- **AND** an unresolved, empty, or ambiguous pair uses the complete plan

#### Scenario: A picture selection crosses formatted paragraphs

- **WHEN** a local picture check encounters paragraph styles, numbering, or direct run formatting
- **THEN** the check treats those paragraphs like literal text
- **AND** a formatted boundary paragraph uses the boundary join preview
- **AND** hidden text, revisions, section marks, frames, and unknown properties use the complete plan
- **AND** a style that can hide text uses the complete plan, including inherited properties and defaults
- **AND** changing only the styles invalidates any boundary decision that could change
- **AND** the check keeps hiding style indexes for at most eight recent styles roots

#### Scenario: A navigation cursor exceeds its budget

- **WHEN** discarding completed IDs cannot bring retained state within budget
- **THEN** the reader releases the cursor, counts the fallback, and preserves the reference result
- **AND** the fallback does not retain unbounded maps through the live page list

### Requirement: Incremental leading-break navigation

Within budget, point reads SHALL stop once the destination is certain. Full reads SHALL preserve the complete text-start map and page assignments.

#### Scenario: A sequence uses one immutable page list within budget

- **WHEN** the benchmark runs `front`, `chain`, `repeat`, and `tail` in order
- **THEN** the first jump reads one page, the break chain reads two more, and the repeat reads none
- **AND** the four jumps read each page at most once with zero fallbacks
- **AND** each destination matches an independent full traversal

#### Scenario: Navigation and full enumeration share work

- **WHEN** a caller requests all text starts before or after a point lookup within the same cursor budget
- **THEN** the reader processes each page at most once to derive leading-break facts
- **AND** repeated full reads return the same complete map
