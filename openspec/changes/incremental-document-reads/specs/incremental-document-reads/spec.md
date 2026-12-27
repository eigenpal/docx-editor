## ADDED Requirements

### Requirement: Discoverable read ownership

Each catalog entry SHALL identify the question, typed owner, inputs, lifetime, work, and test. Lifetime SHALL describe invalidation and retention. Production callers SHALL use the owner directly.

#### Scenario: An agent searches for an existing read

- **WHEN** the agent runs `bun run bench:reads --list`
- **THEN** the catalog distinguishes model order, display order, membership, and geometry
- **AND** it distinguishes measured reads from inventory-only entries

#### Scenario: An owner moves

- **WHEN** a registered owner is missing, private, a type, not a function, or already registered, or a registered test path disappears
- **THEN** `bun run check:reads` and the catalog test fail and name the read ID, the exact path, and the fix
- **AND** a missing or malformed owner or test path fails with the read ID and the value, and hides no other problem
- **AND** a type check in the CI test suite rejects a read ID that appears twice
- **AND** in watch mode, the registry check starts before every other waiting check, and never stops an active check
- **AND** in watch mode, a change to the registry, an owner, or a module that an owner loads reruns the registry check
- **AND** in watch mode, adding, deleting, or moving a registered test reruns only the registry check, and editing its content reruns nothing
- **AND** with `--watch` or `--jobs`, a passing registry check counts only when the source that it loaded and the tests that it found match the saved files at the end of its process, even if a save restored a file during the run
- **AND** a save with the same content, or a move away and back, does not rerun a passing registry check when the check recorded that source file or test
- **AND** a save of a preload, `package.json`, or `tsconfig.json` during the run reruns the check, because the check has no record of these files
- **AND** after three runs in total without a confirmed result, the check is not current and the summary fails
- **AND** a passing registry check does not show that a registered test exercises its owner

### Requirement: Safe and bounded reuse

Readers SHALL reuse answers only for equivalent inputs. Each reader SHALL bound retained state and recompute exactly after eviction or uncertain invalidation.

#### Scenario: Remove enclosed bookmarks

- **WHEN** a local edit removes many unambiguous bookmark pairs in one range
- **THEN** the preview and the edit each resolve the pairs once and rebuild shared ancestors once
- **AND** the resulting tree and bookmark order match individual removals
- **AND** an ambiguous match, protection, or a collaboration journal preserves the checks and effects of each removal

#### Scenario: A layout changes

- **WHEN** two layouts share paragraph IDs but have different page breaks
- **THEN** each lookup returns the position for its own layout

#### Scenario: A picture can replace a long text selection

- **WHEN** a local toolbar checks an untracked range of consecutive body paragraphs
- **AND** the editor proves that deleting each middle paragraph leaves no content or marks
- **THEN** the preview checks the two partial deletions, their join, and the drawing insertion
- **AND** a repeated check reuses the result only for the same part, endpoints, and field mode
- **AND** uncertain ranges, collaboration, and actual insertions use the existing complete checks

#### Scenario: A selection crosses a field boundary

- **WHEN** the editor checks an unchanged interval of body paragraphs with no field candidates
- **THEN** the next check inside that interval reads no body order positions
- **AND** extending the interval onto a field checks its actual offsets and lock state
- **AND** a partial read never skips fields in an unexamined suffix

#### Scenario: A paragraph contains cross-references

- **GIVEN** a paragraph with field instructions that cannot read document properties
- **WHEN** the editor checks whether property changes affect that paragraph
- **THEN** it skips the extra projection that would look for property fields
- **AND** it uses the full field reader for nested fields, hosted stories, or uncertain instructions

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

#### Scenario: An agent checks the colors of chart slices

- **WHEN** a format read resolves pie or doughnut chart colors
- **THEN** it reads each point a bounded number of times regardless of category count
- **AND** it preserves the first exact index match and the automatic color for unmatched categories
- **AND** it releases the point lookup after the read

#### Scenario: A document contains many links or pictures

- **WHEN** layout or export resolves the relationship of each text link, linked picture, or embedded picture in a story
- **THEN** the number of relationship entries it inspects grows with the number of relationships, not with its square
- **AND** missing and repeated IDs stay within the same limit
- **AND** each owner part keeps its own IDs, and the first matching entry supplies the target
- **AND** an edit that replaces the list cannot return a target from the earlier list

#### Scenario: Many relationship lists stay alive

- **WHEN** readers alternate between many parts, open documents, or packages in the undo history
- **THEN** a list with at most 16 entries, and the first read of a longer list, build no index
- **AND** the external targets keep indexes for at most two generations of 50,000 entries each
- **AND** the relationship records keep the same amount separately
- **AND** a list longer than 50,000 entries fills one generation alone
- **AND** no index keeps its list alive

#### Scenario: An edit follows a page that restarts footnote numbering

- **WHEN** the display text of a projected footnote mark differs from the number used to reserve space
- **AND** the mark has the same target, range, and geometry
- **THEN** the first edit on a later page does not repeat the reserve search from that mark
- **AND** the displayed marks and layout match a fresh layout

#### Scenario: A paragraph has no fields, text boxes, or symbols

- **GIVEN** a complete content scan of an immutable paragraph rules out these elements
- **WHEN** readers ask for LISTNUM fields, text box contents, and symbol fonts
- **THEN** the readers return empty results without reading the descendants again
- **AND** an incomplete scan leaves each reader and its limits in effect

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

### Requirement: Preserve moved sheets during paint

Paint SHALL preserve the content and geometry of every sheet it reuses after pagination.

#### Scenario: A viewport moves with its pages

- **WHEN** an edit adds or removes a page and all visible sheets can move intact
- **THEN** a viewport paint checks only materialized sheets for reuse and skips the document block index
- **AND** a full paint finds moved sheets in the same pass that finds moved blocks
- **AND** two targets with the same block list cannot take the same sheet in either visit order
- **AND** each moved sheet has the same content, page index, and geometry as a fresh paint
- **AND** a sheet with a picture, body page field, or content control does not move intact

### Requirement: Check image resources only when paint holds an image or URL

The painter SHALL skip drawing key collection when it holds neither image elements nor URLs after painting.

#### Scenario: An image enters and leaves the painted pages

- **WHEN** paint adds the first image or removes the last one
- **THEN** it retains only the image elements and URLs that the painted pages need
- **AND** the next paint without images adds no story reads for image cleanup

### Requirement: Locate the body caret during opening

When note pagination permits, the editor SHALL locate the body caret in the existing opening pass.

#### Scenario: An edit reaches a later page during opening

- **WHEN** the next opening step can stop at the body caret without changing note pagination
- **THEN** the editor finds the caret during the existing pass over body blocks
- **AND** the editor can show the caret page before it lays out the remaining steps
- **AND** moving the caret cancels priority for the old paragraph
- **AND** a following edit, Undo, and Redo produce the same result as a complete layout
