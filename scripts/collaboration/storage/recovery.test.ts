// Executable specification for the proposed recovery protocol. No network or SDK calls.
import { expect, test } from 'bun:test';

const recovery = {
  ownerEpoch: 'lease-2',
  generation: 'room-3',
  stateDigest: 'saved',
  exportDigest: 'saved',
  pending: ['alice', 'bob'],
};
const receipt = (replica: string) => ({
  replica,
  ownerEpoch: recovery.ownerEpoch,
  generation: recovery.generation,
  stateDigest: recovery.stateDigest,
});

function canAdvance(room: typeof recovery, receipts: ReturnType<typeof receipt>[]) {
  if (!room.stateDigest || room.exportDigest !== room.stateDigest) return false;
  const synchronized = new Set(
    receipts
      .filter(
        (r) =>
          r.ownerEpoch === room.ownerEpoch &&
          r.generation === room.generation &&
          r.stateDigest === room.stateDigest
      )
      .map((r) => r.replica)
  );
  return room.pending.every((id) => synchronized.has(id));
}

test('recovery requires the expected identities, even when counts agree', () => {
  const alice = receipt('alice');
  expect(canAdvance(recovery, [alice, alice])).toBe(false);
  expect(canAdvance(recovery, [alice, receipt('new-tab')])).toBe(false);
  expect(canAdvance(recovery, [alice, receipt('bob')])).toBe(true);
});

test('refuse stale receipts even when the same owner or content returns', () => {
  for (const change of [{ ownerEpoch: 'old' }, { generation: 'old' }, { stateDigest: 'old' }]) {
    expect(canAdvance(recovery, [receipt('alice'), { ...receipt('bob'), ...change }])).toBe(false);
  }
});

test('a later save invalidates the export and the recovery proof', () => {
  const next = { ...recovery, stateDigest: 'next' };
  const both = [receipt('alice'), receipt('bob')];
  expect(canAdvance(next, both)).toBe(false);
  expect(canAdvance({ ...next, exportDigest: 'next' }, both)).toBe(false);
  expect(canAdvance({ ...recovery, exportDigest: '' }, both)).toBe(false);
});

test('a missing replica blocks only its room', () => {
  const connected = [receipt('alice')];
  expect(canAdvance(recovery, connected)).toBe(false);
  expect(canAdvance({ ...recovery, generation: 'other', pending: [] }, [])).toBe(true);
});
