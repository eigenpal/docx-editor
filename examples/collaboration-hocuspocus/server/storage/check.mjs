// Run only in the isolated network of a disposable Compose service, via probe.mjs.
// Use the actual example drivers, pinned workspace SDK sources, and a small DOCX.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import {
  collaborationMigrationNeed,
  collaborationServerExtension,
  createCollaborationState,
  readCollaborationDocument,
} from '@docx-editor.dev/pro/collaboration';
import { sampleDocument } from '../../../server-agent-review/server/sample.ts';
import { asEarlierFormat } from '../earlier-format.ts';
import { stateDigest } from '../room-files.ts';
import { openRooms } from './open.ts';
import { postgresPool } from './postgres/index.ts';
import { schema } from './postgres/room-storage.ts';
import { openS3, s3Client } from './s3/index.ts';

const postgres = 'postgresql://postgres@127.0.0.1:5432/postgres';
const bucket = 'room-probe';
const endpoint = 'http://127.0.0.1:5000';
const name = 'example-docker-room-123456789';
const service = process.argv[2];
const env =
  service === 'postgres'
    ? { COLLAB_POSTGRES_URL: postgres }
    : { COLLAB_S3_BUCKET: bucket, COLLAB_S3_ENDPOINT: endpoint };
const open = () => openRooms(env, randomUUID(), 'test');

function snapshot(byte) {
  const state = Uint8Array.of(byte, 0, 255);
  return { state, export: { docx: Uint8Array.of(80, 75, byte), stateDigest: stateDigest(state) } };
}

async function race(left, right) {
  const room = randomUUID();
  assert.equal(await left.known(room), false);
  assert.equal(await left.storage.load(room), null);
  const save = async (replaces, a, b) => {
    const results = await Promise.all([
      left.storage.save(room, a, { replaces }),
      right.storage.save(room, b, { replaces }),
    ]);
    assert.equal(results.filter(Boolean).length, 1, 'Expected one successful conditional save.');
    return results[0] ? a : b;
  };
  const initial = await save(null, snapshot(1), snapshot(2));
  assert.equal(await right.known(room), true);
  const replaces = initial.export.stateDigest;
  const next = await save(replaces, snapshot(3), snapshot(4));
  const other = right.storage;
  assert.equal(await other.save(room, initial, { replaces }), false);
  assert.equal(
    await other.save(room, initial, { replaces: next.export.stateDigest, serverId: 'old' }),
    false
  );
  await assert.rejects(() => other.backUp(room, initial.state), {
    reason: 'saved-room-unavailable',
  });
  assert.equal(
    await other.save(
      room,
      { state: initial.state, export: null },
      { replaces: next.export.stateDigest }
    ),
    true
  );
  const saved = await left.storage.load(room);
  assert.equal(stateDigest(saved.state), replaces);
  assert.equal(saved.export.stateDigest, next.export.stateDigest);
  assert.equal(stateDigest(saved.export.docx), stateDigest(next.export.docx));
  assert.equal(await other.save(room, next, { replaces: next.export.stateDigest }), false);
}

async function load(storage) {
  const live = new Y.Doc();
  const events = [];
  try {
    await collaborationServerExtension({
      storage,
      onEvent: (event) => events.push(event.type),
    }).onLoadDocument({ documentName: name, document: live, context: {} });
    return { docx: readCollaborationDocument(live), events };
  } finally {
    live.destroy();
  }
}

async function upgrade(storage) {
  const state = await createCollaborationState(sampleDocument(), { documentId: name });
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const docx = readCollaborationDocument(doc);
  doc.destroy();
  const older = asEarlierFormat(state);
  const oldDigest = stateDigest(older);
  assert.equal(await storage.save(name, { state: older, export: null }, { replaces: null }), true);
  await assert.rejects(() => load(storage), { reason: 'saved-room-unavailable' });
  assert.equal(stateDigest((await storage.load(name)).state), oldDigest);
  // A state-only update must leave the old export intact and make it ineligible.
  assert.equal(
    await storage.save(
      name,
      {
        state: older,
        export: { docx, stateDigest: oldDigest },
      },
      { replaces: oldDigest }
    ),
    true
  );
  const earlier = asEarlierFormat(older);
  const digest = stateDigest(earlier);
  assert.notEqual(digest, oldDigest);
  assert.equal(
    await storage.save(name, { state: earlier, export: null }, { replaces: oldDigest }),
    true
  );
  await assert.rejects(() => load(storage), { reason: 'saved-room-unavailable' });
  assert.equal((await storage.load(name)).export.stateDigest, oldDigest);
  const room = { state: earlier, export: { docx, stateDigest: digest } };
  assert.equal(await storage.save(name, room, { replaces: digest }), true);
  await assert.rejects(
    () =>
      load({
        ...storage,
        backUp() {
          throw new Error('backup unavailable');
        },
      }),
    { reason: 'saved-room-unavailable' }
  );
  assert.equal(stateDigest((await storage.load(name)).state), digest);
  const migrated = await load(storage);
  assert.deepEqual(migrated.events, ['room-upgraded']);
  assert.deepEqual(migrated.docx, docx);
  assert.equal(await storage.save(name, room, { replaces: digest }), false);
  return digest;
}

async function lostResponse() {
  const client = s3Client(endpoint);
  let interrupted = false;
  client.middlewareStack.add(
    (next, context) => async (request) => {
      const response = await next(request);
      if (
        context.commandName === 'PutObjectCommand' &&
        request.input.Key.endsWith('/manifest.json')
      ) {
        assert.equal(interrupted, false, 'Do not replay an ambiguous write.');
        interrupted = true;
        throw new Error('Simulated loss of the successful response.');
      }
      return response;
    },
    { step: 'initialize' }
  );
  const backend = await openS3(bucket, client);
  try {
    const room = randomUUID();
    const value = snapshot(9);
    assert.equal(await backend.storage.save(room, value, { replaces: null }), true);
    assert.equal(interrupted, true);
    assert.equal(stateDigest((await backend.storage.load(room)).state), value.export.stateDigest);
  } finally {
    backend.close();
  }
}

async function verifyBackup(storage, digest) {
  if (service === 'postgres') {
    const pool = postgresPool(postgres);
    try {
      const result = await pool.query('select previous from collaboration_rooms where name = $1', [
        name,
      ]);
      assert.equal(stateDigest(result.rows[0].previous), digest);
    } finally {
      await pool.end();
    }
    return;
  }
  const client = s3Client(endpoint);
  try {
    const read = async (suffix) => {
      const result = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: 'rooms/' + name + '/' + suffix })
      );
      return result.Body.transformToByteArray();
    };
    const manifest = JSON.parse(new TextDecoder().decode(await read('manifest.json')));
    assert.equal(manifest.previous, digest);
    assert.equal(stateDigest(await read('state/' + manifest.previous)), digest);
    await client.send(
      new DeleteObjectCommand({
        Bucket: bucket,
        Key: 'rooms/' + name + '/state/' + manifest.state,
      })
    );
    await assert.rejects(() => storage.load(name), { reason: 'saved-room-unavailable' });
    for (const suffix of ['state/' + manifest.state, 'manifest.json']) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: 'rooms/' + name + '/' + suffix,
          Body: 'corrupt',
        })
      );
      await assert.rejects(() => storage.load(name), { reason: 'saved-room-unavailable' });
    }
  } finally {
    client.destroy();
  }
}

async function reopen(storage) {
  const saved = await storage.load(name);
  assert.equal(collaborationMigrationNeed(saved.state), 'current');
  assert.equal(stateDigest(saved.state), saved.export.stateDigest);
  const reopened = await load(storage);
  assert.deepEqual(reopened.events, []);
  assert.equal(stateDigest(reopened.docx), stateDigest(saved.export.docx));
}

async function main() {
  assert.equal(
    process.env.ROOM_PROBE,
    'isolated',
    'Run through scripts/collaboration/storage/probe.mjs.'
  );
  assert.ok(['postgres', 's3'].includes(service));
  if (service === 'postgres' && !process.argv[3]) {
    await assert.rejects(open, /init:postgres/);
    const pool = postgresPool(postgres);
    try {
      await pool.query(schema);
    } finally {
      await pool.end();
    }
  }
  if (service === 's3') {
    await lostResponse();
    await assert.rejects(
      () => openRooms({ ...env, COLLAB_S3_BUCKET: 'missing-bucket' }, randomUUID(), 'test'),
      /Cannot open the S3 room bucket/
    );
  }
  const left = await open();
  try {
    if (!process.argv[3]) {
      const right = await open();
      try {
        await race(left, right);
      } finally {
        await right.close();
      }
      const digest = await upgrade(left.storage);
      const fresh = await open();
      try {
        await reopen(fresh.storage);
      } finally {
        await fresh.close();
      }
      await verifyBackup(left.storage, digest);
    } else {
      await reopen(left.storage);
    }
  } finally {
    await left.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
