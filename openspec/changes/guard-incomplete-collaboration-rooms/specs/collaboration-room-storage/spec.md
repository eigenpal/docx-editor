## ADDED Requirements

### Requirement: Preserve received updates in the original generation

The server SHALL retain both pending insertions and pending deletions when it saves a readable room. The server SHALL preserve the previous export until it can export the complete room.

#### Scenario: An update applies only in part

- **GIVEN** Alice types X in `[A][D]` and joins the paragraphs
- **WHEN** a server receives the join before X and reloads the room
- **THEN** it retains the pending update without changing generation
- **AND** after X arrives, a fresh reader and the saved DOCX both show `[AXD]`

#### Scenario: An undo triggers no store

- **WHEN** a deletion arrives before the inserted character and the last participant leaves
- **THEN** the server saves the pending deletion even if no change event triggered a store
- **AND** after reload and delivery of the insertion, the deleted character remains absent

#### Scenario: Another participant edits during the wait

- **WHEN** a participant types in an unrelated paragraph during an export interval
- **THEN** each successful store retains that edit and the pending update
- **AND** repeated typing checks reuse unaffected records
- **AND** the first successful store after recovery writes a complete export even inside the interval

#### Scenario: The waiting state cannot open

- **WHEN** the server cannot validate the applied content during the wait or at the first store after recovery
- **THEN** it preserves storage and reports the failure
- **AND** it blocks unload until it can save a readable room or another owner supersedes it

#### Scenario: An edit changes a stored relationship while another update waits

- **WHEN** a peer changes text under a relationship and the stored bytes would fail a fresh read
- **THEN** the server keeps the last readable snapshot even if a cached projection still looks valid

#### Scenario: An edit follows a split into a different part

- **GIVEN** a raw peer moves the split tail under a package relationship while an unrelated update waits
- **WHEN** text typed in the original paragraph follows the split and prevents a fresh export
- **THEN** the server preserves the previous state and a restarted server can still open that state
- **AND** the server can store a complete export after correction and delivery of the missing update

### Requirement: Check completeness before replacing a stored room

An export digest SHALL identify the input bytes. A matching digest SHALL NOT be sufficient evidence of a complete room.

#### Scenario: A stored export came from an incomplete snapshot

- **WHEN** a stored room contains a pending insertion or deletion and its export digest matches
- **THEN** direct and on-load compaction leave the generation unchanged
- **AND** backfill skips the room
- **AND** migration refuses the incomplete source without a replacement or backup write

#### Scenario: An offline export would replace the last complete copy

- **WHEN** the earlier build opens a file-backed room that still waits for an update
- **THEN** the example exporter reports the affected room and exits with a failure
- **AND** it preserves the room, the previous DOCX, and its digest
- **AND** check mode never writes files, even when the room is complete

#### Scenario: All missing updates arrive

- **WHEN** the source receives all missing updates and passes validation
- **THEN** backfill can supply its missing export
- **AND** a room that meets the size threshold can compact
- **AND** a complete room of a supported earlier format can migrate after its normal checks

### Requirement: Preserve received updates across overlapping saves

The server SHALL order stores and unloads for each live room. A successful unload SHALL preserve every update the server accepted for that room, including a pending deletion. The server SHALL keep storage operations for other rooms independent.

#### Scenario: Another participant supplies the missing insertion

- **GIVEN** a participant typed X and then Y after A, and the server received only Y
- **WHEN** another participant supplies X during the last save and both participants leave
- **THEN** a fresh reader and the saved DOCX both show AXY without either participant sending X again
- **AND** the next save uses the state from the preceding successful save as its replacement condition

#### Scenario: The reconnect supplies only another waiting update

- **GIVEN** an unload is saving a pending insertion
- **WHEN** another participant delivers a pending deletion and leaves before storage replies
- **THEN** the saved room retains both updates even if neither update triggered a content event
- **AND** the last complete DOCX stays unchanged
- **AND** after reload and delivery of the missing insertions, the deleted text remains absent

#### Scenario: The server accepts an update while another unload hook waits

- **GIVEN** the last participant leaves a clean room and another server hook delays unload
- **WHEN** a second participant delivers only a pending deletion and disconnects before that hook returns
- **THEN** the final save includes the deletion even if no other store runs
- **AND** supplying only the missing insertion after restart cannot restore the deleted text

#### Scenario: The host extends the unload sequence during configuration

- **GIVEN** the host registers an unload hook in `onConfigure` after the storage extension configures its save
- **WHEN** the host accepts connections and later unloads a room
- **THEN** the final save follows that hook, including edits received while the hook waits
- **AND** if the server detects an unsafe order after selecting the hooks, it retains the room for retry

#### Scenario: A save fails or another writer takes ownership

- **WHEN** storage reports a write error
- **THEN** the caller receives the error and a later save can still check the latest live state
- **AND** the server releases any cached reader but still checks and exports the first complete state
- **AND** if storage rejects the replacement condition, the server stops writing that room and reports the conflict

#### Scenario: A slow save affects one room

- **WHEN** storage delays a save for one live room
- **THEN** another room can save and unload before the delayed save finishes

### Requirement: Retain live edits after an export fails

A failed live export SHALL block unload for a seeded document, a previously saved room, or a failed write. The server SHALL keep the live edits available until a save succeeds. The server SHALL check the next store even within the export interval. A background export failure SHALL NOT imply that the server holds a live document.

#### Scenario: Invalid applied text followed by valid typing

- **GIVEN** a stored room contains AB and both pending queues are empty
- **WHEN** a peer supplies text that XML cannot represent and the export fails
- **AND** another peer types C after B
- **THEN** the next store leaves the previous state and export intact
- **AND** an unload attempt fails with `invalid-saved-room` while the document remains unreadable
- **AND** removing only the invalid text lets a fresh reader and the saved DOCX show ABC after unload

#### Scenario: No persisted state

- **WHEN** storage rejects a room's first valid write with a transient error and the next export fails
- **THEN** the server keeps the room available for repair and retry
- **AND** an empty room with no saved state, failed write, or pending work can still unload

#### Scenario: A participant creates a document before the first store

- **GIVEN** a participant creates AB in a room with no stored state
- **WHEN** the first export fails and another participant adds C
- **THEN** the server refuses unload and performs no write
- **AND** removing only the invalid character lets the first successful save store ABC

### Requirement: Check state before replacing the last readable save

Each state-only store SHALL check that the applied document can export. A failed check SHALL leave the previous state and export intact. Reader eviction SHALL NOT remove any pending recovery obligation or prevent a valid save.

#### Scenario: Invalid state between scheduled exports

- **GIVEN** storage holds a readable state and the export interval has not elapsed
- **WHEN** a peer adds invalid XML text, a duplicate relationship identifier, or an invalid attribute on a projected relationship
- **THEN** the server reports the failed check and refuses to replace the previous state
- **AND** a repair preserves intervening edits and lets a new reader reopen the saved state

#### Scenario: A reader leaves the cache

- **WHEN** the next save exceeds the reader count or encoded input limit
- **THEN** the server releases cached readers as necessary and checks the document before writing
- **AND** the first complete save after missing updates arrive still publishes a matching export
