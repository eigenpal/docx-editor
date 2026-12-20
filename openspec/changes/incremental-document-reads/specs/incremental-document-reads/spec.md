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

#### Scenario: A navigation cursor exceeds its budget

- **WHEN** discarding completed IDs cannot bring retained state within budget
- **THEN** the reader releases the cursor, counts the fallback, and preserves the reference result
- **AND** the fallback does not retain unbounded maps through the live page list

#### Scenario: An edit can move a picture and its anchor character

- **WHEN** a picture follows a character horizontally and the page vertically
- **AND** an edit can change the line containing that character
- **THEN** the horizontal position and line breaks match a fresh layout, including after undo and redo
- **AND** an edit on a later page does not repeat the wrapping passes for the unchanged picture page
- **AND** an edit on the picture page lays out only the picture pages again, unless the picture moves or its wrap cycles

#### Scenario: An anchor moves without changing the picture rectangle

- **WHEN** an edit changes the anchor paragraph, text offset, or positioning frame
- **THEN** the layout checks which lines the picture can affect, even if its rectangle stays the same
- **AND** line breaks match a fresh layout after a split, Undo, and Redo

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
