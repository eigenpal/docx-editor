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

#### Scenario: A selection crosses a field boundary

- **WHEN** the editor checks an unchanged interval of body paragraphs with no field candidates
- **THEN** the next check inside that interval reads no body order positions
- **AND** extending the interval onto a field checks its actual offsets and lock state
- **AND** a partial read never skips fields in an unexamined suffix

#### Scenario: A navigation cursor exceeds its budget

- **WHEN** discarding completed IDs cannot bring retained state within budget
- **THEN** the reader releases the cursor, counts the fallback, and preserves the reference result
- **AND** the fallback does not retain unbounded maps through the live page list

#### Scenario: An agent checks the colors of chart slices

- **WHEN** a format read resolves pie or doughnut chart colors
- **THEN** it reads each point a bounded number of times regardless of category count
- **AND** it preserves the first exact index match and the automatic color for unmatched categories
- **AND** it releases the point lookup after the read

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

### Requirement: Bound opening work after the first page

Progressive opening SHALL use the same body prefix for the first font request and layout. It SHALL preserve the final layout and accept edits to the visible text while opening continues.

#### Scenario: A long table follows a cover page

- **WHEN** a document opens with text, a visible manual page break, and a long table
- **THEN** the editor shows the cover before it measures the table rows
- **AND** later steps load the table fonts and place all cells
- **AND** edits, Undo, and Redo on the cover produce the same pages as a complete layout

#### Scenario: A table starts on the first page

- **WHEN** a long table starts the document or follows compact text or a break hidden by formatting or styles on the first page
- **THEN** the first layout includes the table

#### Scenario: A long table fills the first pages

- **WHEN** a long table fills the first pages during progressive opening, and the pass can restore its earlier state
- **THEN** the editor shows the first completed pages before it places all later rows
- **AND** the same layout pass then places all rows, so the final pages equal a complete layout
- **AND** a page count field shows its final value only when that pass ends

#### Scenario: Another layout pass can move table rows

- **WHEN** notes, floating objects, or column balancing can still move a table row
- **THEN** the editor waits for the pass to finish before it shows the row
- **AND** the first edit does not need to finish a paused trial layout

#### Scenario: An edit replaces the first layout in a numbered table

- **WHEN** a user types in a visible cell before the first layout finishes
- **THEN** the editor reuses the list count if the edit preserves the numbering sequence
- **AND** the layout can pause at the last visible table page when it contains the caret
- **AND** an edit that moves the caret past that page keeps the extra page for placement

### Requirement: Read table row sources only when needed

Paint SHALL defer reading the previous table rows until it needs to paint a body table fragment.

#### Scenario: An edit changes only text above an unchanged table

- **WHEN** a local edit leaves later pages unchanged
- **THEN** the row lookup reads no block maps from the unchanged pages
- **AND** the painted result matches a complete repaint

#### Scenario: An inserted row moves later rows across pages

- **WHEN** paint needs a body table fragment
- **THEN** it captures the previous rows before the first table repaint can replace them
- **AND** eligible rows keep their elements across page breaks

### Requirement: Check image resources only when paint holds an image or URL

The painter SHALL skip drawing key collection when it holds neither image elements nor URLs after painting.

#### Scenario: An image enters and leaves the painted pages

- **WHEN** paint adds the first image or removes the last one
- **THEN** it retains only the image elements and URLs that the painted pages need
- **AND** the next paint without images adds no story reads for image cleanup
