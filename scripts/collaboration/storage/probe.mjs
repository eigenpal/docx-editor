// Disposable storage probes. Never accept a database URL or production credentials.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { parseArgs, promisify } from 'node:util';
import { test } from 'node:test';

import { exampleProbe } from './example.mjs';
import { select } from './select.mjs';

const exec = promisify(execFile);
const hex = (text) => Buffer.from(text).toString('hex');
const key = (tenant, room) => hex(JSON.stringify([tenant, room]));
const snapshot = (owner, state) => hex(JSON.stringify({ revision: randomUUID(), owner, state }));

const { values, positionals } = parseArgs({
  options: {
    bridge: { type: 'string' },
    target: { type: 'string' },
    release: { type: 'string' },
    changed: { type: 'string' },
    list: { type: 'boolean' },
    help: { type: 'boolean' },
  },
  allowPositionals: true,
});
if (values.help) {
  console.log(`Usage: node scripts/collaboration/storage/probe.mjs [services ... | --changed BASE] [--list]
Services: postgres mysql redis s3 (default: all)
--list prints the selection without starting Docker.

Optional saved-room check: --release VERSION --bridge DIR --target DIR
Use trusted installations from packCandidate(). See docs/architecture/collaboration-storage-plan.md.`);
  process.exit(0);
}
if (
  [values.bridge, values.target, values.release].some((v) => v !== undefined) &&
  !(values.bridge && values.target && values.release)
) {
  throw new Error(
    'Provide --release <version> --bridge <installation> --target <installation> together.'
  );
}
const services = select(positionals, values.changed);
console.log('Storage probes:', services.join(', ') || 'none');
if (services.length && !values.list) {
  const smoke = values.release
    ? (await import('./room-smoke.mjs')).prepareSmoke(values)
    : undefined;
  await test('collaboration storage', { concurrency: 2 }, async (t) => {
    await Promise.all(services.map((name) => t.test(name, (child) => probe(name, child, smoke))));
  });
}

// Each service owns one Compose project. Unselected services never load or pull images.
async function probe(name, t, smoke) {
  const project = 'room-probe-' + randomUUID();
  const compose = async (...args) => {
    const { stdout } = await exec(
      'docker',
      ['compose', '-p', project, '-f', name + '/compose.yaml', ...args],
      {
        cwd: import.meta.dirname,
        timeout: 180000,
      }
    );
    return stdout.trim();
  };
  const start = () => compose('up', '--detach', '--no-recreate', '--wait', '--wait-timeout', '120');
  const command = (...args) => compose('exec', '-T', name, ...args);
  const { open } = await import(`./${name}/index.mjs`);
  console.log(`Disposable Compose project for ${name}: ${project}`);
  try {
    await start();
    const store = await open(command, t);
    const reopen = await exampleProbe(name, compose, t);
    await checkStorage(store, name, t, smoke, async () => {
      await compose('kill', '--signal', 'SIGKILL');
      await start();
    });
    await reopen?.();
  } finally {
    await compose('down', '--volumes');
  }
}

async function checkStorage(store, name, t, smoke, restart) {
  // SQL and Redis compare the whole manifest. S3 compares the ETag from the
  // same read. Retain the original token even when another read intervenes.
  const read = async (id) => {
    const result = await store.read(id);
    return typeof result === 'string' ? (result ? { value: result, token: result } : null) : result;
  };
  const write = async (id, before, after) => {
    const result = await store.write(id, before?.token, after);
    assert.match(result, /^[01]$/);
    return result === '1';
  };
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
  if (smoke) {
    await t.test('upgrade and reopen ' + values.release, () =>
      smoke({ read, write }, name === 's3' ? undefined : restart)
    );
  }
  if (name === 's3') {
    t.diagnostic('Moto only. No AWS or restart guarantee.');
    return;
  }

  // Kill only this project's disposable database. Do not give it time to
  // flush on shutdown. Check both the data and the ability to write again.
  if (!smoke) await restart(); // The upgrade test restarts this database after the edit.
  const reopened = await check(reconnect);
  await reject(old, lateDisconnect, reconnect);
  const saved = snapshot(owner, 'after restart');
  assert.equal(await write(id, reopened, saved), true);
  await check(saved);
  assert.equal((await read(other))?.value, initial.value);
}
