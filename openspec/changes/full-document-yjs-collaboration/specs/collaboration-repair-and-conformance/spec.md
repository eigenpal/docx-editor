## ADDED Requirements

### Requirement: Safe repair is deterministic and bounded

Every automatic collaboration repair SHALL be versioned, deterministic, idempotent, bounded, and equivalent on all replicas that observe the same shared state.

#### Scenario: Repairable invalid merge

- **WHEN** concurrent edits create a documented repairable invariant issue
- **THEN** every replica SHALL derive the same canonical repair under `ORIGIN_IDS.mutationRepair` without emitting competing shared updates

#### Scenario: Repair repeats

- **WHEN** the same repair pass observes an already repaired state
- **THEN** it SHALL produce no additional shared or canonical change

#### Scenario: Shared normalization is required

- **WHEN** repair requires changing the durable shared state rather than its canonical materialization
- **THEN** only an explicit versioned maintenance operation SHALL normalize that state idempotently

#### Scenario: Repair exceeds a resource bound

- **WHEN** a repair would exceed its element, recursion, allocation, or time budget
- **THEN** the session SHALL stop repair and enter `error`

### Requirement: Repair preserves authored semantics

Automatic repair SHALL NOT choose between conflicting user text, invent missing review intent, or silently discard unknown content.

#### Scenario: Unambiguous structural normalization

- **WHEN** invalid known placement can demote to a lossless generic node without dropping content
- **THEN** the repair MAY normalize the node and SHALL record an audit item

#### Scenario: Ambiguous review structure

- **WHEN** an orphan comment or revision boundary has no single semantics-preserving repair
- **THEN** the system SHALL NOT invent or delete review intent

### Requirement: Registry structural issues have fixed outcomes

Registry materialization SHALL report stable issue codes and SHALL never invent a parent for unreachable content.

#### Scenario: Reachable duplicate or cycle edge

- **WHEN** a child ID repeats, appears under another reachable parent, or creates a reachable back-edge
- **THEN** materialization SHALL keep the first valid preorder occurrence and report `duplicate-child`, `duplicate-parent`, or `cycle`

#### Scenario: Content becomes unreachable

- **WHEN** a concurrent delete, move, or cycle leaves live authored content unreachable
- **THEN** materialization SHALL preserve its shared record and report `orphan-with-content`, without a status change

#### Scenario: Materialization exceeds depth

- **WHEN** registry traversal exceeds the configured tree depth
- **THEN** materialization SHALL report `cycle`, and the session SHALL enter `error`

### Requirement: An error keeps the last valid canonical revision

A shared state that a replica reports as `error` SHALL never replace its last valid canonical package.

#### Scenario: Remote unrepairable update

- **WHEN** validation finds an unrepairable merged state
- **THEN** the session SHALL retain its previous canonical revision, enter `error` with a typed failure code, and refuse edits, undo, and redo

#### Scenario: Save in error

- **WHEN** a person saves the document while the replica is in `error`
- **THEN** the save SHALL return the last valid canonical package, and the package SHALL open again

#### Scenario: A later update completes shared state

- **WHEN** the error is marked `recovering` and a later update makes shared state valid
- **THEN** the session SHALL publish that state and return to its earlier status

#### Scenario: Terminal error

- **WHEN** the error is not marked `recovering`
- **THEN** the session SHALL stay in `error`, and a new replica SHALL be needed to join the room again

### Requirement: Repairs and errors are auditable

The system SHALL publish structured audit facts for every repair, error, restore, migration, and destructive reset without logging document content.

Managed actor attribution SHALL come from authenticated receipts and the immutable client-ID registry. Yjs origin, awareness identity, and document author strings SHALL NOT serve as trusted audit identity.

#### Scenario: Automatic repair record

- **WHEN** a repair changes canonical materialization or shared state
- **THEN** the audit record SHALL include room, rule version, issue codes, origin, actor when applicable, and affected logical IDs

#### Scenario: Error record

- **WHEN** a replica enters `error`
- **THEN** the status snapshot SHALL include the failure code and a bounded detail, and SHALL keep them as `lastFailure` after recovery

### Requirement: Actor-scoped collaborative undo

Collaborative sessions SHALL use actor-scoped shared undo for every admitted mutation and SHALL exclude remote, repair, migration, bootstrap, checkpoint, awareness, and projection origins.

#### Scenario: Actor undoes compound edit

- **WHEN** Alice undoes one compound edit that changed text, formatting, and structure
- **THEN** one undo action SHALL reverse Alice's transaction without removing Bob's accepted changes

#### Scenario: Repair follows actor edit

- **WHEN** Alice's edit caused a deterministic repair
- **THEN** Alice's undo SHALL NOT directly undo the repair origin or invalidate current shared structure

#### Scenario: CC-73 Two participants redo the same paragraph join

- **GIVEN** `[A][][D]` and an offline participant who types `XY` in the empty paragraph
- **WHEN** two other participants independently remove the first break and then both undo the join
- **THEN** delivery SHALL restore `[A][XY][D]`
- **AND** redoing either join SHALL show `[AXY][D]`, including when the offline typing arrives after Redo
- **AND** undoing only one of two active joins SHALL keep `[AXY][D]`
- **AND** undoing the last join SHALL restore `[A][XY][D]` before further edits to the joined text
- **AND** connected editors, a fresh participant, and reopened documents SHALL agree at each step after delivery

#### Scenario: The destination of a pending join changes

- **GIVEN** `[A][XY][D]` after Undo and a pending Redo that joins the first two paragraphs
- **WHEN** another participant replaces `A` with `C`
- **THEN** redoing the join SHALL show `[CXY][D]`
- **AND** moving the destination SHALL keep the join with the surviving text or paragraph boundary
- **AND** removing the destination without a surviving position SHALL disable Redo for the entire step
- **AND** removing a table that contains the destination SHALL also disable the entire step until the table returns
- **AND** a refused Redo SHALL leave the shared state and history unchanged
- **AND** a later edit that another participant superseded SHALL NOT let Undo or Redo skip the destination check
- **AND** restoring the destination SHALL allow a retry of the entire step

#### Scenario: Tracked revision content

- **WHEN** an actor undoes creation of a tracked revision
- **THEN** undo SHALL reverse that actor's shared transaction and SHALL NOT accept, reject, or alter another actor's revision

#### Scenario: CC-67 A restored character has several copies in one paragraph

- **WHEN** two writers edit the same moved text after adjacent joins and a participant undoes a join
- **AND** one writer undoes and redoes an edit before or after the join update arrives
- **THEN** the identity lookup and the displayed text SHALL select the same paragraph for each surviving character
- **AND** the paragraph SHALL use the priority of all its live copies and display the character once at the first copy
- **AND** an explicit character deletion SHALL hide every copy until the author undoes the deletion
- **AND** live editors, fresh readers, and reopened files SHALL preserve the surviving characters in order

#### Scenario: Replica is rebuilt

- **WHEN** checkpoint restore, generation replacement, or NACK recovery creates a new `Y.Doc`
- **THEN** its undo stack SHALL start empty unless a future explicit local persistence capability restores it

### Requirement: Conformance proves canonical convergence

Every admitted mutation class SHALL pass a maintained, finite multi-replica schedule corpus before it becomes supported.

#### Scenario: Delivery permutations

- **WHEN** deterministic seeded pairwise and three-replica schedules cover reversed, duplicated, delayed, disconnected, and generation-restored delivery
- **THEN** all replicas SHALL converge by canonical authored fingerprint and save/reopen semantic digest

#### Scenario: Unknown content

- **WHEN** fixtures contain unknown XML, unknown parts, and binary resources beside concurrently edited content
- **THEN** all replicas SHALL preserve the unknown content and package relationships

#### Scenario: Cross-runtime replicas

- **WHEN** browser, headless Bun/Node, peer-to-peer, and authorized server-only clients apply the supported corpus
- **THEN** they SHALL produce equivalent canonical packages and typed outcomes

### Requirement: Shared input is untrusted

The system SHALL treat every Yjs update, awareness value, checkpoint, blob, room identifier, authentication claim, and imported DOCX as attacker-controlled input.

#### Scenario: Oversized update

- **WHEN** an update exceeds configured transport or room limits
- **THEN** the receiver SHALL reject or disconnect before unbounded canonical allocation

#### Scenario: Hostile package value

- **WHEN** merged shared values contain unsafe URLs, invalid paths, excessive depth, prototype keys, or executable embedded instructions
- **THEN** the canonical trust boundary SHALL sanitize or reject them before any layout, paint, fetch, execution, or export sink

#### Scenario: Malformed binary reference

- **WHEN** a blob digest, media type, size, or relationship is invalid
- **THEN** the system SHALL reject canonical publication and SHALL NOT fetch an unapproved external resource

### Requirement: Performance regressions block capability admission

Collaboration performance gates SHALL run against the existing large-document fixtures and identity-sensitive layout caches. Deterministic work counters SHALL gate pull requests. Maintained benchmark runs SHALL gate hardware-sensitive timings and retained memory.

#### Scenario: Remote edit exceeds local ratio

- **WHEN** an admitted remote mutation exceeds its allocation, materialization, paint, or dirty-scope ratio
- **THEN** that mutation class SHALL remain experimental and unsupported

#### Scenario: No-change replay

- **WHEN** a duplicate or already-applied update produces no semantic change
- **THEN** the canonical revision, layout pages, and unaffected cache references SHALL remain unchanged

### Requirement: Typing follows recorded paragraph joins

If two participants remove adjacent breaks around an empty paragraph, the reader SHALL preserve concurrent typing in paragraph order. It SHALL prefer the nearest surviving character and follow only recorded joins. A deletion alone SHALL NOT redirect text. Reconstruction SHALL stop on cycles and at the existing depth limit.

#### Scenario: CC-72 A join targets a paragraph that another participant joins

- **GIVEN** paragraphs `[A][][][D]` and two disconnected participants
- **WHEN** one types `7` in the third paragraph and joins the first two
- **AND** the other types `0x` in the second paragraph and joins the second and third
- **THEN** both editors, a new participant, and reopened DOCX files SHALL show `[A0x7][D]` in either delivery order
- **AND** undoing the first join alone SHALL restore `[A][0x7][D]`
- **AND** undoing the second join alone SHALL restore `[A0x][7][D]`
- **AND** redoing either join SHALL restore `[A0x7][D]` without duplicates

#### Scenario: A third participant reconnects after a split

- **GIVEN** `[A][][][D]` and a third participant who types `7` in the third paragraph while offline
- **WHEN** the other participants type `XY` in the middle paragraph and remove both adjacent breaks
- **AND** one participant splits `AXY` after `X` before the third participant reconnects
- **THEN** the readers SHALL show `[AX][Y7][D]` after delivery
- **AND** undoing the split SHALL show `[AXY7][D]`
- **AND** redoing the split SHALL show `[AX][Y7][D]`

#### Scenario: A participant continues typing or deliberately deletes text

- **WHEN** the second participant adds `Q` after `0x` before reconnecting
- **THEN** the readers SHALL show `[A0xQ7][D]`
- **WHEN** the participant instead deletes `x` before reconnecting
- **THEN** the readers SHALL show `[A07][D]` and restore `x` only on Undo
