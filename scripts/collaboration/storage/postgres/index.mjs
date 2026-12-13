import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { sqlStore } from '../sql.mjs';

export async function open(command, t) {
  const postgres = (query) =>
    command('psql', '-U', 'postgres', '-Atq', '-v', 'ON_ERROR_STOP=1', '-c', query);
  await t.test('reject expired and replaced holds', () => checkPostgresHold(postgres));
  await postgres('CREATE TABLE rooms (id TEXT PRIMARY KEY, manifest TEXT NOT NULL)');
  return sqlStore(
    postgres,
    'ON CONFLICT DO NOTHING',
    (query) => `WITH saved AS (${query} RETURNING 1) SELECT count(*) FROM saved`
  );
}

// Keep server and content identical across acquisitions. Comparing only those
// two fields would let a delayed save overwrite the room after reacquisition.
async function checkPostgresHold(postgres) {
  await postgres(`CREATE TABLE held_room (
    server_id TEXT, acquisition UUID, expires TIMESTAMPTZ, state TEXT
  ); INSERT INTO held_room VALUES ('a', NULL, '-infinity', 'original')`);
  const acquire = (token) =>
    postgres(`UPDATE held_room
    SET acquisition='${token}', expires=clock_timestamp() + INTERVAL '1 minute'
    WHERE expires <= clock_timestamp() RETURNING acquisition`);
  const save = (token) =>
    postgres(`UPDATE held_room SET state='edited'
    WHERE server_id='a' AND state='original' AND acquisition='${token}'
    AND expires > clock_timestamp() RETURNING state`);
  const first = randomUUID();
  const second = randomUUID();
  assert.equal(await acquire(first), first);
  assert.equal(await acquire(second), '');
  // Move expiry into the past without a sleep or a change to the host clock.
  await postgres("UPDATE held_room SET expires=clock_timestamp() - INTERVAL '1 second'");
  assert.equal(await save(first), '');
  assert.equal(await acquire(second), second);
  assert.equal(await save(first), '');
  assert.equal(await postgres('SELECT state FROM held_room'), 'original');
  assert.equal(await save(second), 'edited');
}
