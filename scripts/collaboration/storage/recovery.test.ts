// Executable specification for the proposed recovery protocol. No network or SDK calls.
import { expect, test } from 'bun:test';

// The server records this context after synchronization. Never trust a client
// to select its tenant, participant, socket, or the revision it has recovered.
const checkpoint = {
  tenant: 'tenant-a',
  room: 'room-1',
  acquisitionToken: 'lease-2',
  generation: 'generation-3',
  revision: 'revision-4',
  stateDigest: 'saved',
};
const alice = { participant: 'alice', replica: 'tab-1', socket: 'connection-1' };
const bob = { participant: 'bob', replica: 'tab-2', socket: 'connection-2' };
const recovery = {
  ...checkpoint,
  exportStateDigest: checkpoint.stateDigest,
  pending: [alice, bob],
  drained: true,
  until: 100,
};
const receipt = (connection: typeof alice, version = checkpoint) => ({ ...connection, ...version });
const both = [receipt(alice), receipt(bob)];

function canFinishRecovery(room: typeof recovery, receipts: typeof both, now = 90) {
  if (!room.drained || !(room.until > now)) return false;
  if (!room.stateDigest || room.exportStateDigest !== room.stateDigest) return false;
  return room.pending.every((expected) =>
    receipts.some(
      (r) =>
        r.tenant === room.tenant &&
        r.room === room.room &&
        r.acquisitionToken === room.acquisitionToken &&
        r.generation === room.generation &&
        r.revision === room.revision &&
        r.stateDigest === room.stateDigest &&
        r.participant === expected.participant &&
        r.replica === expected.replica &&
        r.socket === expected.socket
    )
  );
}

test('recovery requires the expected identities, even when counts agree', () => {
  expect(canFinishRecovery(recovery, [receipt(alice), receipt(alice)])).toBe(false);
  expect(canFinishRecovery(recovery, [receipt(bob), receipt(alice)])).toBe(true);
});

for (const field of Object.keys(receipt(bob))) {
  test(`a different ${field} invalidates the receipt`, () => {
    const wrong = { ...receipt(bob), [field]: 'other' };
    expect(canFinishRecovery(recovery, [receipt(alice), wrong])).toBe(false);
  });
}

test('a reconnect invalidates the old socket even for the same participant and replica', () => {
  const replacement = { ...bob, socket: 'connection-3' };
  const room = { ...recovery, pending: [alice, replacement] };
  expect(canFinishRecovery(room, both)).toBe(false);
  expect(canFinishRecovery(room, [receipt(alice), receipt(replacement)])).toBe(true);
});

test('each tab must finish synchronization, even when both belong to one participant', () => {
  const second = { ...bob, participant: alice.participant };
  const room = { ...recovery, pending: [alice, second] };
  expect(canFinishRecovery(room, [receipt(alice), receipt(alice)])).toBe(false);
  expect(canFinishRecovery(room, [receipt(alice), receipt(second)])).toBe(true);
});

test('a later save needs a matching export and fresh receipts', () => {
  const next = { ...recovery, revision: 'next', stateDigest: 'edited' };
  const fresh = [receipt(alice, next), receipt(bob, next)];
  expect(canFinishRecovery(next, fresh)).toBe(false);
  const exported = { ...next, exportStateDigest: next.stateDigest };
  expect(canFinishRecovery(exported, both)).toBe(false);
  expect(canFinishRecovery(exported, fresh)).toBe(true);
  expect(canFinishRecovery({ ...recovery, revision: 'back-to-original-content' }, both)).toBe(
    false
  );
});

test('a failed drain or expired hold blocks recovery even with all receipts', () => {
  expect(canFinishRecovery({ ...recovery, drained: false }, both)).toBe(false);
  expect(canFinishRecovery(recovery, both, recovery.until - 1)).toBe(true);
  expect(canFinishRecovery(recovery, both, recovery.until)).toBe(false);
  expect(canFinishRecovery(recovery, both, recovery.until + 1)).toBe(false);
});

test('a missing replica blocks only its room, and even an idle room needs a verified export', () => {
  expect(canFinishRecovery(recovery, [receipt(alice)])).toBe(false);
  const idle = { ...recovery, room: 'other', pending: [] };
  expect(canFinishRecovery(idle, [])).toBe(true);
  expect(canFinishRecovery({ ...idle, exportStateDigest: '' }, [])).toBe(false);
  expect(canFinishRecovery({ ...idle, stateDigest: '', exportStateDigest: '' }, [])).toBe(false);
});
