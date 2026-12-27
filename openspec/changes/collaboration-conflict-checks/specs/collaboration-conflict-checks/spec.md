## ADDED Requirements

### Requirement: Discover affected conflict rules

The development check SHALL map changed paths to conflict rules, implementation owners, affected readers, and executable cases. It SHALL report missing coverage separately from successful checks.

#### Scenario: CC-01 A core edit changes how a paragraph join starts

- **WHEN** a core command changes without a change inside the collaboration package
- **THEN** the selector applies the compatibility path rules and follows the affected operations
- **AND** catalog, fixture, test, and manifest changes also select their cases

#### Scenario: CC-02 An edit changes a placement input

- **WHEN** a contributor changes the field that identifies a join destination
- **THEN** the report lists the writer, placement reader, invalidation, undo, late reader, and release checks
- **AND** each selection identifies its cause and a command that runs the case

#### Scenario: CC-03 A new path has no owner

- **WHEN** a contributor changes an unclassified collaboration source
- **THEN** the check runs all registered rules and reports an ownership gap
- **AND** it cannot report complete coverage

#### Scenario: CC-04 The catalog loses a dependency

- **WHEN** a catalog entry names an absent operation, owner, case, or test
- **THEN** the catalog check fails and names the broken reference

### Requirement: Verify the effect of each accepted edit

Each covered rule SHALL specify independent expected content, placement, order, and intentional removals. The check SHALL verify these outcomes separately from replica agreement. After a partial delivery, the check SHALL compare the expected paragraphs before the next edit that depends on their positions. If they differ, the check SHALL report that first difference and stop the schedule.

#### Scenario: CC-05 Every participant loses the same character

- **WHEN** one participant types X in an empty paragraph while another joins it into Second
- **THEN** the check requires SecondX exactly once in the surviving paragraph
- **AND** it fails if every participant and every reopened document shows Second

#### Scenario: CC-06 The actor deletes observed text

- **WHEN** a participant sees X, deletes it explicitly, and joins the empty paragraph
- **THEN** the check fails if a merge restores X

#### Scenario: CC-61 A join uses a paragraph that a peer's Undo restores

- **GIVEN** Alice and Carol independently join A and B in `[A][B][C][Z]`
- **AND** Bob receives Alice's join and Carol's Undo before Alice restores her deletion
- **WHEN** Bob joins C to the preceding paragraph and all participants exchange their updates
- **THEN** each editor, a fresh reader, and their saved files SHALL show `[ABC][Z]` with each original character once
- **AND** Bob's Undo SHALL give `[AB][C][Z]` and his Redo SHALL give `[ABC][Z]`
- **AND** bold B SHALL leave plain C unchanged
- **AND** deleting C instead of joining SHALL give `[AB][][Z]` after delivery and Redo

#### Scenario: CC-27 Redo repeats the deletion that emptied a cell

- **WHEN** Alice empties a cell and merges it with its neighbor in one undo group
- **AND** Bob deletes a tab or line break and undoes that deletion offline or after Alice undoes the group
- **THEN** after both undos and delivery, Alice can redo the group twice with an undo after each redo
- **AND** each redo removes the original content and each undo restores it at its original position
- **AND** the check also covers a deleted paragraph or nested table with a bookmark
- **AND** each editor, a fresh session, and the reopened exports meet the expected result at each cycle

#### Scenario: CC-29 Redo preserves typing in an omitted cell paragraph

- **WHEN** Alice merges cells across columns or rows and undoes the merge
- **AND** Bob types in a blank paragraph that the merge omitted from either cell
- **AND** Alice receives the edit before redo, either before or after undo
- **THEN** Alice cannot redo the merge and the shared state stays unchanged
- **AND** both editors, a fresh session, and the reopened DOCX keep the typing in its original cell
- **AND** once Bob undoes the typing, Alice can redo the merge
- **AND** typing in a paragraph the merge keeps still permits redo
- **AND** an explicit deletion in the same group may remove its original content but must preserve a replacement

#### Scenario: CC-07 The destination changes between joins

- **WHEN** two offline insertions occupy successive empty paragraphs
- **AND** a participant moves the first join destination before the second join
- **THEN** each insertion appears exactly once in the original paragraph order at the resulting boundary

#### Scenario: CC-08 A participant appends text after a join into an empty paragraph

- **WHEN** a join combines two empty paragraphs before a later join appends D
- **AND** X arrives from the removed empty paragraph
- **THEN** the result contains XD in that order

#### Scenario: CC-09 A split follows a join into an empty paragraph

- **WHEN** a participant types 01 in an empty paragraph while another joins DE into it
- **AND** either participant splits the merged 01DE between the digits
- **THEN** the first split and its redo must produce `[0][1DE]`
- **AND** undo restores `[01DE]` and further typing uses the visible positions

#### Scenario: CC-10 An edit separates two deliveries

- **WHEN** a participant receives only the right digit of `[A0][1]` after joining the originally empty right paragraph
- **AND** that participant formats the visible 1 in `[A1]` before 0 arrives
- **THEN** the check requires `[A01]` after delivery and after undo and redo of formatting
- **AND** reversing the delivery schedule checks the first partial result separately

#### Scenario: CC-11 The editor clears a table cell

- **WHEN** replacing a cell clears its extra paragraphs as another writer edits one of them
- **THEN** the replacement cannot inherit text from a cleared paragraph
- **AND** undo restores the paragraph and the other writer's text

### Requirement: Exercise independent readers and history

The check SHALL use real collaboration sessions and compare live, freshly joined, and saved and reopened content. It SHALL exercise actor history independently of update delivery.

#### Scenario: CC-12 An author restores an edit before another author restores the break

- **WHEN** Alice edits joined text to `AX!Y` while Carol's Z remains offline
- **AND** Alice undoes and redoes ! before Bob undoes the join
- **THEN** A stays on the left and X!Y returns with Z as `[A][X!YZ]` or `[A][ZX!Y]`
- **AND** subsequent typing on each side stays in the selected paragraph on every reader

#### Scenario: CC-28 Redo protects received text in a restored text box or note

- **WHEN** Alice deletes a text box or note reference, directly or with its container, and undoes the deletion
- **AND** Bob types in the restored content or changes equation text and Alice receives his edit
- **THEN** Alice cannot redo the deletion, even when Bob replaced a letter with an identical letter
- **AND** the shared document and history step remain unchanged
- **AND** after Bob undoes his edit, Alice can redo the original deletion, including deliberate deletions in the same group
- **AND** moving the box alone permits Redo, whether Alice receives the move before or after Undo
- **AND** the check compares both editors, a fresh session, and reopened DOCX files

#### Scenario: CC-30 Redo checks a restored part

- **WHEN** Alice replaces a document, removes a header, footer, footnotes, or endnotes part, and undoes the replacement
- **AND** Bob types in the restored part and Alice receives the edit
- **THEN** Alice cannot redo the replacement and both editors keep the received text
- **AND** after Bob undoes the typing, Alice can repeat the replacement
- **AND** the replacement still works without a peer edit
- **AND** an unrelated body edit does not repeat the search for new text in unchanged notes
- **AND** an edit inside those notes makes the editor check their text again
- **AND** the check includes both notes when the editors created the first footnotes concurrently
- **AND** the check includes a paragraph that a peer added while Alice removed its surrounding content control
- **AND** each saved and reopened document shows the received text once

#### Scenario: CC-31 Redo follows the original note references

- **WHEN** Alice deletes one of two references to a footnote and undoes the deletion
- **AND** Bob converts the footnote to an endnote and edits it
- **THEN** Alice can redo the deletion while the other reference still points to the edited endnote
- **AND** both editors, a fresh session, and their reopened DOCX files keep the remaining reference and text
- **AND** a surviving reference beyond the diagnostic scan limit still permits Redo
- **AND** a grouped conversion can remove every link when the group also removes the note
- **AND** after Undo, Redo can delete the field that contains a reference or repeat a control value change
- **AND** two successive local conversions with a reference deletion can repeat after undoing both steps
- **AND** deleting one reference between replacements preserves the other link in both editors and the saved document
- **AND** Redo can repeat a replacement that assigns a different number to an existing reference
- **AND** Redo can restore the original note text when a replacement reuses a converted note
- **AND** one step can reassign a reference and convert its new target again after Undo

#### Scenario: CC-43 A host listener interrupts undo recording

- **WHEN** the receiving editor joins two pairs of paragraphs in one group
- **AND** both joins reach the room, but a host listener throws before history records one join
- **THEN** the host receives the exception and both joins stay in the document
- **AND** Undo and Redo cannot apply a partial step or reach an older step
- **AND** the blocked commands send no update
- **AND** both participants, a fresh reader, and their reopened files retain every letter
- **AND** when Yjs finishes delivery, the author can undo and redo a later edit separately
- **AND** if history records the edit and delivery finishes, a later listener error leaves the step available
- **AND** if a listener interrupts Undo or Redo, the next Undo after a separate replacement restores the original text
- **AND** the next Undo after a separate join restores both paragraphs
- **AND** Redo reapplies only that replacement or join
- **AND** if a provider stops cleanup, the session refuses history commands immediately
- **AND** at the next microtask, an unconfirmed delivery leaves the session in error and blocks further edits
- **AND** the same checks apply if a provider interrupts an incoming update, Undo, or Redo during cleanup
- **AND** a listener that leaves a transaction open before the session sees it cannot let Undo modify that transaction

#### Scenario: CC-44 A listener stops a local edit before the shared write

- **WHEN** an editor commits text and a host listener throws before Yjs can write it
- **THEN** the host receives the exception and the session refuses further edits
- **AND** the editor can still save its local text and reopen the file
- **AND** a new participant sees the last shared text
- **AND** reconnecting the transport does not overwrite the local draft

#### Scenario: CC-45 A host reads history during delivery

- **WHEN** a Yjs update listener reads the recorded Undo and Redo steps after an ordinary edit
- **THEN** the host can show the same history buttons as it does after delivery
- **AND** both history commands return false if the listener calls them during delivery

#### Scenario: CC-46 A listener interrupts a history step that changes text

- **WHEN** a participant types, deletes, or replaces text and a listener interrupts Undo or Redo after the pop
- **THEN** the caller receives the error and every reader sees the complete result of the step
- **AND** the next character appears at the selected position when delivery completes
- **AND** an incomplete step cannot reach an older step after the undo manager restores the group boundary
- **AND** an interruption before a replacement repair leaves the replacement in the full state and local DOCX
- **AND** if delivery stops, the session blocks further edits and a fresh session can resume from that state

#### Scenario: CC-47 An interrupted Undo restores editable content

- **WHEN** a participant undoes a deletion and a listener throws after the repair writes a text box or note
- **THEN** after delivery, a peer can type in the restored content
- **AND** Redo leaves the full room state unchanged until the peer removes that edit
- **AND** both participants, a new reader, and reopened files keep the peer's text
- **AND** if delivery stops, a fresh session can recover the restored content from full state

#### Scenario: CC-48 An interrupted Undo restores merged cells

- **WHEN** a listener throws after the second or third write of Undo and a peer deletes the table
- **THEN** Redo refuses the merge until the peer restores the table
- **AND** the merged cells then cover the original grid in the saved document

#### Scenario: CC-49 An interrupted Undo removes a comment

- **WHEN** a listener throws after the second or third write of Undo on a comment
- **THEN** the comment and its markers disappear together from each view and the reopened file
- **AND** Redo restores the comment and its markers together

#### Scenario: CC-50 A listener interrupts a cell edit or its Undo

- **WHEN** a participant formats a cell and a host listener throws after the undo manager reverses the edit
- **THEN** the session keeps the selected cell and Redo restores the selection
- **AND** an Undo during delivery leaves the step available without blaming another participant

#### Scenario: CC-51 A listener joins paragraphs during a remote update

- **GIVEN** Alice and Bob disconnect with `[Seed][Red][Blue][Tail]` and Alice types `!` after Seed
- **WHEN** Bob joins Red and Blue in a change listener while receiving Alice's update
- **THEN** both editors SHALL show `[Seed!][RedBlue][Tail]` when delivery returns, before the next microtask
- **AND** a fresh reader and both reopened DOCX files SHALL show the same paragraphs after delivery, Undo, and Redo
- **AND** a later insert in the same listener SHALL preserve the join
- **AND** the next edit at offset 5 in RedBlue SHALL affect the joined paragraph
- **AND** a subsequent update listener SHALL still see the join after formatting a different paragraph
- **AND** three independent joins in one listener SHALL require no full rebuild and at most five incremental passes across both sessions

#### Scenario: CC-53 Undo keeps a peer's typing during local history capture

- **GIVEN** Alice types ! before Seed in `[Seed][A][B][C][D][Tail]`
- **AND** Bob joins A with B and C with D while receiving Alice's edit
- **WHEN** Carol's K arrives before Bob records the second join
- **THEN** Bob's Undo SHALL restore both breaks and keep `[K!Seed][A][B][C][D][Tail]`
- **AND** Redo SHALL give `[K!Seed][AB][CD][Tail]` without repeating K
- **AND** if Carol inserts KK before A and removes one K, Undo SHALL keep exactly one K
- **AND** an Undo SHALL preserve the identity of the surviving letter even after another local join moves it
- **AND** if Carol prefixes B with K and Bob joins Seed and AKB in the group, Undo SHALL restore `[!Seed][A][KB][C][D][Tail]`
- **AND** if Carol undoes that K first, Bob's Undo SHALL keep B without K
- **AND** all editors, a fresh room reader, and the reopened files SHALL agree at each step

#### Scenario: CC-55 An update listener edits a paragraph during a join repair

- **GIVEN** Alice and Bob each join Red and Blue offline in `[Seed][Red][Blue][Tail]`
- **AND** Alice undoes her join and inserts `##` before Seed
- **WHEN** Bob receives Alice's state in one update and deletes Se in his update listener
- **THEN** the listener SHALL see `##Seed` and both editors SHALL show `[##ed][RedBlue][Tail]` after delivery
- **AND** deleting the prefix instead SHALL leave `[Seed][RedBlue][Tail]`
- **AND** appending Z instead SHALL produce `[##SeedZ][RedBlue][Tail]`
- **AND** Undo SHALL restore `[##Seed][RedBlue][Tail]` and Redo SHALL restore only the edit Bob chose
- **AND** a fresh session and both reopened files SHALL match both editors at each step

#### Scenario: CC-57 A queued repair finishes after typing in a change listener

- **GIVEN** both participants join Green and Tail in `[Seed][Red][Blue][Green][Tail]`
- **AND** Alice undoes her join, deletes the second letter of Blue, and joins Bue and Green
- **WHEN** Bob receives the update and types abc before Seed from a change listener
- **THEN** both editors and their saved files SHALL show `[abcSeed][Red][BueGreenTail]`
- **AND** typing X before the final d SHALL produce `[abcSeeXd][Red][BueGreenTail]`
- **AND** when a listener splits Seed after See during a repair, the next change listener SHALL see `[See][d]` before typing

#### Scenario: CC-60 A local split triggers a join and a text edit

- **GIVEN** Bob splits the first paragraph in `[A1][B2][C3][D4]` after A
- **WHEN** a store listener sees the shared paragraph IDs, joins B2 and C3, and types ! before B
- **THEN** the editor and its saved document SHALL show `[A][1][!B2C3][D4]` when the split returns
- **AND** deleting B instead of inserting ! SHALL produce `[A][1][2C3][D4]`
- **AND** Undo SHALL restore all four original paragraphs and Redo SHALL restore the edited result
- **AND** a peer, a fresh reader, and their reopened files SHALL match at each step

#### Scenario: CC-56 A listener runs before the editor can publish edits

- **GIVEN** a document port installs the first shared view before it observes local journals
- **WHEN** a change listener tries to edit that view or a second view from a nested update
- **THEN** the session SHALL report `attached === false` and refuse the edit with `collaboration-session-not-attached`
- **AND** after attachment, a deletion at the updated position SHALL reach both editors, a fresh session, and reopened files
- **AND** Undo and Redo SHALL change only the accepted deletion
- **AND** if a listener sends another update on every refresh, the session SHALL bound synchronous work, stop edits, and retain the delivered updates in the room

#### Scenario: CC-58 Explicit groups include writes queued during delivery

- **GIVEN** Bob types P before Seed and receives Alice's edit to a different paragraph
- **WHEN** Bob types A before P in a delivery listener and B before A after the typing window in one server group
- **THEN** one Undo SHALL restore PSeed and keep Alice's edit
- **AND** Redo SHALL restore BAPSeed, leaving later ungrouped typing in its own step
- **AND** two groups closed inside one change listener SHALL remain separate from each other and adjacent typing
- **AND** one group containing a split during a join repair and typing after delivery SHALL undo both together
- **AND** a later complete write in an interrupted group SHALL remain reversible without crossing the incomplete step
- **AND** both sessions, a fresh session, and their reopened DOCX files SHALL agree at each checkpoint

#### Scenario: CC-64 Undo restores the position of an edit after a withdrawn word

- **GIVEN** Bob joins `[aa][bb]` while Carol independently types K between the two b characters
- **AND** Alice sees `[aabKb]` and types ! after K
- **WHEN** Bob receives Carol's Undo of K and Alice's typing, then undoes his join
- **THEN** all writers, a fresh reader, and their reopened files SHALL show `[aa][b!b]`
- **AND** Carol's Redo SHALL restore `[aa][bK!b]` and her next Undo SHALL remove only K
- **AND** Bob's Redo SHALL restore `[aab!b]` and a second Undo SHALL restore `[aa][b!b]`
- **AND** Alice SHALL retain control of ! through her own Undo and Redo
- **AND** for KQ with ! between K and Q, Carol's Redo SHALL restore `[aa][bK!Qb]`

#### Scenario: CC-65 An edit needs the result of a queued update

- **GIVEN** Bob sees `25 samples` and Alice prefixes 1
- **WHEN** Bob tries to remove 2 before his editor shows the incoming prefix
- **THEN** the session SHALL return `collaboration-session-not-ready` before it changes the document or records an Undo step
- **AND** Bob SHALL see `125 samples` after delivery
- **AND** a fresh deletion of 2 SHALL leave `15 samples`, Undo SHALL restore 125, and Redo SHALL restore 15
- **AND** the same rule SHALL protect a prefix typed in the original paragraph before Bob's join reaches its author
- **AND** if a queued Undo restores a break before CD, a listener SHALL wait before joining CD to E
- **AND** all editors, a fresh reader, and their reopened files SHALL agree at each checkpoint
- **AND** a listener that sees the installed prefix with no other pending update SHALL be able to edit it immediately

#### Scenario: CC-66 A peer receives Undo and Redo together after two joins

- **GIVEN** four paragraphs `[cc][dd][ee][ff]` and three writers
- **AND** Alice joins the first pair while Carol joins the last pair and then joins that text to `dd`
- **AND** Bob sees `[ccddeeff]` and types `X` between the two `e` letters before he receives Carol's undo of her joins
- **WHEN** Bob undoes his typing and then redoes it
- **THEN** readers of the undo show `[ccdd][ee][ff]`
- **AND** readers of the redo show `[ccdd][eXe][ff]` even if both updates arrive together
- **AND** typing `!` between the final letters gives `[ccdd][eXe][f!f]` on each peer, in a fresh room reader, and after reopening each DOCX
- **AND** a lookup SHALL check indexed restore marks without scanning an unchanged paragraph again
- **AND** a later operation in the same transaction SHALL use the marks that remain after an earlier edit
- **AND** reading a short range SHALL skip earlier changes of priority in logarithmic time

#### Scenario: CC-13 A placement field changes alone

- **WHEN** only placement metadata changes
- **THEN** open editors and a late participant show the expected content at the same position
- **AND** their canonical fingerprints and reopened semantic digests agree

#### Scenario: CC-14 Two participants remove the same break

- **WHEN** two participants make the same join and one undoes it
- **THEN** the other join remains effective and concurrent typing remains visible exactly once
- **AND** redo preserves that typing

#### Scenario: CC-15 A participant reconnects

- **WHEN** a third participant delivers offline edits after successive joins
- **THEN** all participants satisfy the expected checkpoints after synchronization
- **AND** duplicate delivery leaves the result unchanged

#### Scenario: CC-16 Another writer edits the text after a join

- **WHEN** a participant has edited the received text and the joining participant undoes the join
- **THEN** the check compares paragraph ownership and order against the stated undo rule
- **AND** matching character counts alone cannot pass the check

### Requirement: Compare representations with the same commands

The experiment SHALL replay identical command sequences on isolated readers. It SHALL distinguish text-only evidence from editor and DOCX results.

#### Scenario: CC-17 One writer changes the suffix before the next join

- **WHEN** Alice types X in the empty paragraph of `[P][][DEF]` offline
- **AND** Bob joins DEF into that paragraph, appends !, and joins the result into P
- **THEN** every reader must show `[PXDEF!]` after delivery and `[P][XDEF!]` after Bob's undo
- **AND** a failure names the first differing checkpoint and the observed paragraphs

#### Scenario: CC-18 A text model preserves content without a DOCX adapter

- **WHEN** a text-only model matches all selected paragraph examples
- **THEN** the result identifies missing editor, formatting, review, selection, and export evidence
- **AND** the result grants no production or migration approval

### Requirement: Reproduce and limit generated failures

The development check SHALL bound generated work and emit deterministic synthetic replays. It SHALL distinguish covered cases, known failures, unsupported cases, and missing evidence.

#### Scenario: CC-19 A contributor changes client identities

- **WHEN** the runner varies client IDs for the same seed
- **THEN** the commands, undo groups, and delivery plan remain fixed unless the case explicitly varies them

#### Scenario: CC-20 A known failure changes

- **WHEN** a required case fails at a different checkpoint or on another reader
- **THEN** local checks and CI reject the failure even if the case already has a baseline entry
- **AND** both checks reject missing required cases and obsolete entries

#### Scenario: CC-26 A fix reaches a later failure

- **GIVEN** a replay previously lost XY at the join and now fails only when the author undoes that join
- **WHEN** a contributor removes resolved failure records
- **THEN** the check retains that schedule and fails on the changed result
- **AND** changing the expected text or formatting to the observed failure cannot make the record eligible for removal
- **AND** the check includes later steps that the earlier failure prevented the runner from reaching
- **AND** a replacement exception requires a linked PB scenario and independent review of the before and after results

#### Scenario: CC-21 Delivery order reveals a failure

- **WHEN** a generated case fails
- **THEN** the report records the rule, seed, actor IDs, commands, deliveries, and first differing checkpoint
- **AND** replay preserves the same failure without private document data

#### Scenario: CC-22 A run exhausts its work limit

- **WHEN** the runner reaches its configured limit before it completes the selected cases
- **THEN** it reports the remaining cases as incomplete
- **AND** it never treats an incomplete check as a pass

### Requirement: Separate repair evidence from format decisions

The check SHALL associate changed shared behavior with the existing collaboration compatibility decision. The check SHALL NOT change version fields or authorize a release.

#### Scenario: CC-23 Released readers understand a corrected write

- **WHEN** released and candidate readers agree on corrected writes, ordinary mixed edits, and saved rooms
- **THEN** the report supplies that evidence for compatibility review without requesting a format change
- **AND** the two-writer check after undo verifies each seed, room creator, version assignment, and delivery order
- **AND** a missing or repeated check prevents a passing report

#### Scenario: CC-24 Equal shared state produces different content

- **WHEN** released and candidate readers interpret the same shared state differently
- **THEN** the report rejects a compatible classification and identifies the failing case
- **AND** migration checks verify refusal before mixed updates enter the room

#### Scenario: CC-25 Several fixes affect the same unpublished format field

- **WHEN** maintainers combine incompatible fixes for the next release
- **THEN** each change retains its decision and the batch shares one increment for that field
- **AND** the release check tests the combined candidate against published rooms
