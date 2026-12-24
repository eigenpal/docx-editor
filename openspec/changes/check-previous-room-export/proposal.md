## Why

Two readers can show different letters from the same saved room. A matching digest only identifies the input bytes. Checking a new room against its export alone can confirm the same omission twice.

## What Changes

- Refuse migration while Yjs waits for updates, including a deletion alone.
- For the step from `1.6.6.2` to `1.6.7.2`, compare the export with a separate read of the stored records.
- Keep the original generation when the documents differ. A server must not choose which document the author intended.

## Capabilities

### Modified Capabilities

- `durable-collaboration-rooms` adds a check before a migration can create a replacement.

## Impact

This changes offline migration and automatic upgrades. Live reads, joins, the public API, and the format stay the same.
