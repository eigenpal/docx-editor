// Test-only single-writer transport. Use only the small, versioned fixtures.
// Every state and backup crosses the selected backend's conditional write.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { on } from 'node:events';
import { accessSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { catalog, verifyReleaseFiles } from '../catalog.mjs';
import { json, run, sha } from '../common.mjs';
import { assertIsolated } from '../installation.mjs';
import { Peer } from '../peer.mjs';

const worker = readFileSync(new URL('./room-worker.mjs', import.meta.url), 'utf8');
const encode = (data) => Buffer.from(data).toString('base64');
const decode = (data) => Buffer.from(data, 'base64');

// Keep different SDK versions and Yjs runtimes in separate processes.
async function server(cwd, storage, input) {
  const child = spawn(process.execPath, ['--input-type=module', '--eval', worker], {
    cwd,
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    serialization: 'advanced',
    timeout: 60000,
  });
  let result;
  try {
    const messages = on(child, 'message', { close: ['close'] });
    child.send(input);
    for await (const [message] of messages) {
      if (!message.method) {
        result = message;
        continue;
      }
      const { method, args } = message;
      assert.ok(Object.hasOwn(storage, method));
      child.send({ value: await storage[method](...args) });
    }
    assert.equal(child.exitCode, 0, 'SDK worker failed or timed out');
    assert.ok(result, 'The SDK worker exited without a result');
    return result;
  } finally {
    child.kill();
  }
}

// Reject the wrong installations before starting Docker. Preview builds may
// have the same npm version even when their collaboration formats differ.
function installedFormat(directory) {
  for (const path of [
    'worker.mjs',
    'node_modules/@docx-editor.dev/pro/package.json',
    'node_modules/@docx-editor.dev/core/package.json',
    'node_modules/yjs/package.json',
  ]) {
    accessSync(join(directory, path));
  }
  assertIsolated(directory);
  return run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import * as sdk from '@docx-editor.dev/pro/collaboration';
    if (typeof sdk.collaborationUpgradeActionOf !== 'function' ||
        typeof sdk.collaborationServerExtension !== 'function')
      throw new Error('Use an installed SDK with the room upgrade protocol');
    console.log(sdk.COLLABORATION_FORMAT_VERSION);
  `,
    ],
    directory
  ).trim();
}

export function prepareSmoke({ bridge, target, release }) {
  const entry = catalog().releases.find((item) => item.version === release);
  assert.ok(entry, 'Use a cataloged release on the bridge format');
  verifyReleaseFiles(entry);
  const fixture = json(entry.directory + '/fixture.json');
  assert.equal(installedFormat(bridge), entry.format, 'Bridge must match the release format');
  const to = installedFormat(target);
  assert.notEqual(to, entry.format, 'Target must change the collaboration format');
  console.log('Saved room:', release, entry.format, '→', to);
  return (store, restart) =>
    roomSmoke({ bridge, target, fixture, from: entry.format, to }, store, restart);
}

async function roomSmoke({ bridge, target, fixture, from, to }, { read, write }, restart) {
  const name = 'old-room'; // The fixture binds its document ID to this room.
  const id = Buffer.from(name).toString('hex');
  let observed;
  let record;
  async function load() {
    observed = await read(id);
    record = JSON.parse(
      inflateRawSync(Buffer.from(observed.value, 'hex'), { maxOutputLength: 1024 * 1024 })
    );
    return record;
  }
  function writeRecord(next) {
    const wire = deflateRawSync(JSON.stringify(next)).toString('hex');
    assert.ok(wire.length < 60000, 'Fixture exceeds the small CLI probe limit');
    return write(id, observed, wire);
  }
  async function commit(fields) {
    const next = { ...record, ...fields, revision: randomUUID() };
    if (!(await writeRecord(next))) return false;
    assert.deepEqual(await load(), next);
    return true;
  }
  const storage = {
    async load(room) {
      assert.equal(room, name);
      const data = await load();
      return {
        state: decode(data.state),
        export: data.docx ? { docx: decode(data.docx), stateDigest: data.digest } : null,
      };
    },
    async backUp(room, state) {
      assert.equal(room, name);
      assert.equal(encode(state), record.state);
      assert.ok(await commit({ backup: record.state }));
    },
    async save(room, { state, export: exported }, condition) {
      assert.equal(room, name);
      assert.equal(condition.replaces, sha(decode(record.state)));
      const fields = { state: encode(state) };
      if (exported) {
        assert.equal(sha(state), exported.stateDigest);
        Object.assign(fields, { docx: encode(exported.docx), digest: exported.stateDigest });
      }
      return commit(fields);
    },
  };
  assert.ok(await commit({ state: fixture.state }));
  async function refuse(reason) {
    const before = record;
    const result = await server(target, storage, { name });
    assert.ok(result.error);
    assert.equal(result.events.find((e) => e.type === 'room-upgrade-refused')?.reason, reason);
    assert.deepEqual(await load(), before);
  }
  await refuse('no-export');
  const ready = await server(bridge, storage, { name });
  assert.equal(ready.error, undefined);
  assert.equal(record.state, fixture.state);
  assert.ok(record.docx);
  const original = record;
  assert.ok(await commit({ digest: '0'.repeat(64) }));
  await refuse('stale-export');
  assert.ok(await commit({ digest: original.digest }));
  const beforeBackup = record;
  const interrupted = await server(target, storage, { name, failBackup: true });
  assert.equal(interrupted.error, 'saved-room-unavailable');
  assert.ok(
    interrupted.events.some(
      (event) => event.type === 'room-upgrade-refused' && event.code === 'backup-failed'
    )
  );
  assert.deepEqual(await load(), beforeBackup);

  // Another writer moves the revision after backup. Keep the SDK's original
  // observation so the backend must refuse the stale conditional replacement.
  let winner;
  const competing = {
    ...storage,
    async backUp(...args) {
      await storage.backUp(...args);
      winner = { ...record, revision: randomUUID() };
      assert.ok(await writeRecord(winner));
    },
  };
  const conflict = await server(target, competing, { name });
  assert.ok(conflict.error);
  assert.ok(conflict.events.some((event) => event.type === 'room-store-conflict'));
  assert.deepEqual(await load(), winner);

  const upgraded = await server(target, storage, { name });
  assert.equal(upgraded.error, undefined);
  assert.deepEqual(
    upgraded.events
      .filter((e) => e.type === 'room-upgraded')
      .map((e) => [e.from, e.to, e.hidden, e.backup]),
    [[from, to, 0, 'completed']]
  );
  assert.equal(record.backup, fixture.state);
  assert.equal(record.docx, original.docx);
  const before = record;
  const outdated = await server(bridge, storage, { name });
  assert.equal(
    outdated.events.find((e) => e.type === 'room-load-refused')?.code,
    'collaboration-format-mismatch'
  );
  assert.ok(outdated.error, 'Older SDK accepted an upgraded room');
  assert.deepEqual(await load(), before);
  const peer = new Peer(target, 'edited');
  const reopened = new Peer(target, 'reopened');
  try {
    await peer.request('open', { roomId: name, actor: 'alice', state: record.state });
    assert.deepEqual(await peer.request('snapshot'), fixture.expected);
    await peer.request('edit', { operation: { op: 'insertText', offset: 0, text: 'persisted ' } });
    const expected = await peer.request('snapshot');
    assert.equal(expected.paragraphs[0], 'persisted ' + fixture.expected.paragraphs[0]);
    const update = decode(await peer.request('state'));
    const saved = await server(target, storage, { name, update });
    assert.equal(saved.error, undefined);
    assert.notEqual(record.state, before.state);
    const edited = record;
    if (restart) await restart();
    assert.deepEqual(await load(), edited);
    const after = await server(target, storage, { name });
    assert.equal(after.error, undefined);
    assert.equal(
      after.events.some((e) => e.type === 'room-upgraded'),
      false
    );
    assert.equal(record.backup, fixture.state);
    assert.equal(record.digest, sha(decode(record.state)));
    await reopened.request('open', { roomId: name, actor: 'bob', state: record.state });
    assert.deepEqual(await reopened.request('snapshot'), expected);
    await reopened.request('open', { roomId: 'from-export', actor: 'bob', document: record.docx });
    assert.deepEqual(await reopened.request('snapshot'), expected, 'Saved DOCX lost the edit');
  } finally {
    await Promise.allSettled([peer.close(), reopened.close()]);
  }
}
