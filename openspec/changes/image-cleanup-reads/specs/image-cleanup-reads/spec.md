## ADDED Requirements

### Requirement: One check of the previous relationship

After a picture is deleted or replaced, the cleanup SHALL check the previous relationship once while the owner part stays unchanged. The media checks MAY read the owner part again when the relationship is shared or a second relationship targets the same media.

#### Scenario: Remove the last reference

- **WHEN** the only picture that uses a relationship is deleted or replaced
- **THEN** one check releases the relationship, its external target, and its unused media

#### Scenario: Keep a shared relationship

- **WHEN** another picture, a legacy shape, or an unselected compatibility branch refers to the relationship
- **THEN** the relationship, its external target, and its media stay

#### Scenario: Reach a scan limit

- **WHEN** the read stops at a limit before the end of the owner part
- **THEN** the cleanup keeps the relationship and its external target

#### Scenario: Change the owner during cleanup

- **WHEN** the cleanup replaces or removes the owner part
- **THEN** the external target check does not use the earlier answer

#### Scenario: Call the target check alone

- **WHEN** a caller asks only to remove an unused external target
- **THEN** the check reads the owner part itself
