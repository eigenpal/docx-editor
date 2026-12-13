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

// All keys and values below are generated hex strings, never application input.
// Compare the whole small manifest, including a fresh revision on every transition.
async function sqlStore(service) {
  const pg = service === 'postgres';
  const sql = (query) =>
    pg
      ? command(service, 'psql', '-U', 'postgres', '-Atq', '-v', 'ON_ERROR_STOP=1', '-c', query)
      : command(service, 'mysql', '-uroot', '-BN', 'lab', '-e', query);
  await sql('CREATE TABLE rooms (id VARCHAR(255) PRIMARY KEY, manifest TEXT NOT NULL)');
  return {
    read: (id) => sql(`SELECT manifest FROM rooms WHERE id='${id}'`),
    async write(id, before, after) {
      const query = before
        ? `UPDATE rooms SET manifest='${after}' WHERE id='${id}' AND manifest='${before}'`
        : `INSERT INTO rooms VALUES ('${id}','${after}') ` +
          (pg ? 'ON CONFLICT DO NOTHING' : 'ON DUPLICATE KEY UPDATE id=id');
      return (await sql(query + (pg ? ' RETURNING 1' : '; SELECT ROW_COUNT()'))) === '1';
    },
  };
}

function redisStore() {
  const redis = (...args) => command('redis', 'redis-cli', '-e', '--raw', ...args);
  const replace = `if (redis.call('GET',KEYS[1]) or '') ~= ARGV[1] then return 0 end
    redis.call('SET',KEYS[1],ARGV[2]); return 1`;
  return {
    read: (id) => redis('GET', id),
    write: async (id, before, after) =>
      (await redis('EVAL', replace, '1', id, before, after)) === '1',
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
    result = s3.get_object(Bucket=bucket, Key=args[0])
    print(result['Body'].read().decode(), result['ETag'])
else:
    key, etag, body = args
    condition = {'IfMatch': etag} if etag else {'IfNoneMatch': '*'}
    try:
        s3.put_object(Bucket=bucket, Key=key, Body=body.encode(), **condition)
        print('ok')
    except ClientError as error:
        if error.response['ResponseMetadata']['HTTPStatusCode'] != 412:
            raise
        print('conflict')
`,
      ...args
    );
  await call('init');
  const tags = new Map();
  return {
    async read(id) {
      const [value, etag] = (await call('get', id)).split(' ');
      assert.ok(etag);
      tags.set(id + value, etag);
      return value;
    },
    async write(id, before, after) {
      const tag = before ? tags.get(id + before) : '';
      assert.notEqual(tag, undefined);
      return (await call('put', id, tag, after)) === 'ok';
    },
  };
}

const hex = (text) => Buffer.from(text).toString('hex');
const snapshot = (owner, state) => hex(JSON.stringify({ revision: randomUUID(), owner, state }));
const stores = {
  postgres: () => sqlStore('postgres'),
  mysql: () => sqlStore('mysql'),
  redis: redisStore,
  s3: s3Store,
};

try {
  await compose('up', '--detach', '--wait', '--wait-timeout', '120');
  for (const [name, open] of Object.entries(stores)) {
    await test(name, async (t) => {
      const { read, write } = await open();
      const id = hex('tenant-a/room');
      const other = hex('tenant-b/room');
      const race = async (before, left, right) => {
        const results = await Promise.all([write(id, before, left), write(id, before, right)]);
        assert.equal(results.filter(Boolean).length, 1, 'expected exactly one successful writer');
        const winner = results[0] ? left : right;
        assert.equal(await read(id), winner);
        return winner;
      };
      const initial = await race('', snapshot('a', ''), snapshot('b', ''));
      assert.equal(await write(id, '', snapshot('intruder', '')), false);
      assert.equal(await write(other, '', initial), true);
      const owner = JSON.parse(Buffer.from(initial, 'hex').toString()).owner;
      const current = await race(initial, snapshot(owner, 'one'), snapshot(owner, 'two'));
      assert.equal(await write(id, initial, snapshot('stale', 'bad')), false);
      // A room goes back to the same owner and content. Its old write must still fail.
      const returned = snapshot(owner, '');
      assert.equal(await write(id, current, returned), true);
      assert.equal(await write(id, initial, snapshot(owner, 'late')), false);
      assert.equal(await read(id), returned);
      assert.equal(await read(other), initial);
      // A late disconnect must not clear a newer recovery record. Only a
      // complete snapshot (including its revision) can replace the record.
      const blocked = snapshot(owner, { pending: ['alice', 'bob'], digest: 'first' });
      assert.equal(await write(id, returned, blocked), true);
      assert.equal(await read(id), blocked);
      const reconnect = snapshot(owner, { pending: ['bob'], digest: 'second' });
      assert.equal(await write(id, blocked, reconnect), true);
      assert.equal(
        await write(id, blocked, snapshot(owner, { pending: [], digest: 'first' })),
        false
      );
      assert.equal(await read(id), reconnect);
      if (name === 's3') {
        t.diagnostic('Moto only. No AWS or restart guarantee.');
        return;
      }
      await compose('restart', name);
      await compose('up', '-d', '--wait', name);
      assert.equal(await read(id), reconnect);
      assert.equal(await write(id, blocked, returned), false);
      assert.equal(await read(other), initial);
    });
  }
} finally {
  await compose('down', '--volumes', '--remove-orphans');
}
