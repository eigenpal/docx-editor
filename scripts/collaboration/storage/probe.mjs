// Disposable storage primitive probes only. Never accept a database URL or production credentials.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { test } from 'node:test';

const exec = promisify(execFile);
const project = 'room-probe-' + randomUUID();
async function compose(...args) {
  const { stdout } = await exec(
    'docker',
    ['compose', '-p', project, '-f', 'compose.yaml', ...args],
    {
      cwd: import.meta.dirname,
      timeout: 180000,
    }
  );
  return stdout.trim();
}
const command = (service, ...args) => compose('exec', '-T', service, ...args);

// Never report a malformed CLI response as an expected conflict.
function committed(result) {
  assert.match(result, /^[01]$/);
  return result === '1';
}

// SQL and Redis can compare the manifest directly. S3 compares the ETag
// returned by the same read. Retain the original token for delayed writes.
const observed = (value) => (value ? { value, token: value } : null);

const postgres = (query) =>
  command('postgres', 'psql', '-U', 'postgres', '-Atq', '-v', 'ON_ERROR_STOP=1', '-c', query);

// Keep server and content identical across acquisitions. Comparing only those
// two fields would let a delayed save overwrite the room after reacquisition.
async function checkPostgresHold() {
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

// All keys and values below are generated hex strings, never application input.
// Compare the whole small manifest, including a fresh revision on every transition.
async function sqlStore(service) {
  const pg = service === 'postgres';
  const sql = pg
    ? postgres
    : (query) => command(service, 'mysql', '-uroot', '-BN', 'lab', '-e', query);
  await sql(
    pg
      ? 'CREATE TABLE rooms (id TEXT PRIMARY KEY, manifest TEXT NOT NULL)'
      : 'CREATE TABLE rooms (id VARBINARY(255) PRIMARY KEY, manifest BLOB NOT NULL) ENGINE=InnoDB'
  );
  return {
    read: async (id) => observed(await sql(`SELECT manifest FROM rooms WHERE id='${id}'`)),
    async write(id, before, after) {
      const query = before
        ? `UPDATE rooms SET manifest='${after}' WHERE id='${id}' AND manifest='${before.token}'`
        : `INSERT INTO rooms VALUES ('${id}','${after}') ` +
          (pg ? 'ON CONFLICT DO NOTHING' : 'ON DUPLICATE KEY UPDATE id=id');
      return committed(
        await sql(
          pg
            ? `WITH saved AS (${query} RETURNING 1) SELECT count(*) FROM saved`
            : `${query}; SELECT ROW_COUNT()`
        )
      );
    },
  };
}

function redisStore() {
  const redis = (...args) => command('redis', 'redis-cli', '-e', '--raw', ...args);
  const replace = `if (redis.call('GET',KEYS[1]) or '') ~= ARGV[1] then return 0 end
    redis.call('SET',KEYS[1],ARGV[2]); return 1`;
  return {
    read: async (id) => observed(await redis('GET', id)),
    write: async (id, before, after) =>
      committed(await redis('EVAL', replace, '1', id, before?.token ?? '', after)),
  };
}

async function s3Store() {
  const call = (...args) =>
    command(
      's3',
      'python',
      '-c',
      `
import boto3, sys
from botocore.exceptions import ClientError
s3 = boto3.client('s3', endpoint_url='http://127.0.0.1:5000', region_name='us-east-1',
    aws_access_key_id='test', aws_secret_access_key='test')
bucket = 'room-probe'
op, *args = sys.argv[1:]
if op == 'init':
    s3.create_bucket(Bucket=bucket)
elif op == 'get':
    try:
        result = s3.get_object(Bucket=bucket, Key=args[0])
        print(result['Body'].read().decode(), result['ETag'])
    except s3.exceptions.NoSuchKey:
        print('missing')
else:
    key, etag, body = args
    condition = {'IfMatch': etag} if etag else {'IfNoneMatch': '*'}
    try:
        s3.put_object(Bucket=bucket, Key=key, Body=body.encode(), **condition)
        print('1')
    except ClientError as error:
        if error.response['ResponseMetadata']['HTTPStatusCode'] != 412:
            raise
        print('0')
`,
      ...args
    );
  await call('init');
  return {
    async read(id) {
      const result = await call('get', id);
      if (result === 'missing') return null;
      const [value, token] = result.split(' ');
      assert.ok(value && token);
      return { value, token };
    },
    async write(id, before, after) {
      return committed(await call('put', id, before?.token ?? '', after));
    },
  };
}

const hex = (text) => Buffer.from(text).toString('hex');
const key = (tenant, room) => hex(JSON.stringify([tenant, room]));
const snapshot = (owner, state) => hex(JSON.stringify({ revision: randomUUID(), owner, state }));
const stores = {
  postgres: () => sqlStore('postgres'),
  mysql: () => sqlStore('mysql'),
  redis: redisStore,
  s3: s3Store,
};

const start = (...services) =>
  compose('up', '--detach', '--no-recreate', '--wait', '--wait-timeout', '120', ...services);

console.log(`Disposable Compose project: ${project}`);
try {
  await start();
  await test('postgres rejects expired and replaced holds', checkPostgresHold);
  for (const [name, open] of Object.entries(stores)) {
    await test(name, async (t) => {
      const { read, write } = await open();
      const id = key('tenant/a', 'room');
      // These pairs collide if the key simply joins the two strings with a slash.
      const other = key('tenant', 'a/room');
      const check = async (expected) => {
        const observation = await read(id);
        assert.equal(observation?.value, expected);
        return observation;
      };
      const reject = async (before, attempted, expected) => {
        assert.equal(await write(id, before, attempted), false);
        await check(expected);
      };
      const race = async (before, left, right) => {
        const results = await Promise.all([write(id, before, left), write(id, before, right)]);
        assert.equal(results.filter(Boolean).length, 1, 'expected exactly one successful writer');
        return check(results[0] ? left : right);
      };

      assert.equal(await read(id), null);
      const initial = await race(null, snapshot('a', ''), snapshot('b', ''));
      await reject(null, snapshot('intruder', ''), initial.value);
      assert.equal(await write(other, null, initial.value), true);
      const owner = JSON.parse(Buffer.from(initial.value, 'hex').toString()).owner;
      const current = await race(initial, snapshot(owner, 'one'), snapshot(owner, 'two'));
      await reject(initial, snapshot('stale', 'bad'), current.value);

      // Discard the result as if the response was lost. Reread the exact attempted
      // revision and reject duplicate delivery, even with identical content.
      const returned = snapshot(owner, '');
      await write(id, current, returned);
      const restored = await check(returned);
      await reject(current, returned, returned);
      await reject(initial, snapshot(owner, 'late'), returned);
      assert.equal((await read(other))?.value, initial.value);

      // A replacement socket invalidates the first socket's disconnect.
      const pending = ['alice', 'bob'];
      const blocked = snapshot(owner, { pending, socket: 'old' });
      assert.equal(await write(id, restored, blocked), true);
      const old = await check(blocked);
      const reconnect = snapshot(owner, { pending, socket: 'new' });
      assert.equal(await write(id, old, reconnect), true);
      const lateDisconnect = snapshot(owner, { pending: ['bob'] });
      await reject(old, lateDisconnect, reconnect);
      if (name === 's3') {
        t.diagnostic('Moto only. No AWS or restart guarantee.');
        return;
      }

      // Kill only this project's disposable database. Do not give it time to
      // flush on shutdown. Check both the data and the ability to write again.
      await compose('kill', '--signal', 'SIGKILL', name);
      await start(name);
      const reopened = await check(reconnect);
      await reject(old, lateDisconnect, reconnect);
      const saved = snapshot(owner, 'after restart');
      assert.equal(await write(id, reopened, saved), true);
      await check(saved);
      assert.equal((await read(other))?.value, initial.value);
    });
  }
} finally {
  await compose('down', '--volumes');
}
