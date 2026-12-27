## ADDED Requirements

### Requirement: CC-68 checks the earlier generation before replacement

Migration SHALL refuse a saved room with pending updates. For the upgrade from `1.6.6.2` to `1.6.7.2`, migration SHALL also compare the export with the target reader's view of the same records. A disagreement SHALL leave the earlier generation in place.

#### Scenario: A deletion waits for an insertion

- **WHEN** the room holds a deletion whose insertion has not arrived
- **THEN** migration refuses with `remote-apply-failed` even if no insertion is pending
- **AND** the operator can supply the missing update on the earlier build and export again

#### Scenario: The state digest matches but a letter differs

- **WHEN** the target reader finds a missing, repeated, or reordered letter in the earlier export
- **THEN** direct migration refuses with `invalid-baseline` and returns no replacement
- **AND** automatic upgrade emits `room-upgrade-refused` without document text
- **AND** the server calls neither backup nor save, including during shutdown

#### Scenario: Both documents agree

- **WHEN** the same document uses different ZIP compression in the two exports
- **THEN** the target build seeds a replacement from the export and checks it against the export
- **AND** the usual version check still refuses a live read of the earlier room
