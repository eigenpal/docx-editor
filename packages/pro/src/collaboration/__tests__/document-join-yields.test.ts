/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A replica that joins a room receives the whole document in one update. Admitting the shared
// state, materializing the package, and writing its bytes each cost as much as the document is
// long. They run in separate tasks, so the joining page can paint and take input between them.

import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import {
  normalizeParagraphIdentity,
  readOoxmlPackage,
  TreePackageStore,
  writeOoxmlPackage,
} from '@docx-editor.dev/core/store';
import { createCollaborationDocumentPort } from '@docx-editor.dev/core/collaboration/replication';
import {
  ATTACH_WATCHDOG_MS_FOR_TESTS,
  createDocumentCollaboration,
  type CreateDocumentCollaborationOptions,
  type DocumentCollaborationHandle,
} from '../document-session.ts';
import type { CollaborationBootstrap } from '../types.ts';
import { collaborationDocx } from './support.ts';
import { packageFingerprint } from './document-support.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';

const DOC_ID = 'join-yields-room';

interface Replica {
  readonly ydoc: Y.Doc;
  readonly awareness: Awareness;
  room: DocumentCollaborationHandle | null;
}

const replicas: Replica[] = [];
const restores: (() => void)[] = [];

function replica(): Replica {
  const ydoc = new Y.Doc();
  const created: Replica = { ydoc, awareness: new Awareness(ydoc), room: null };
  replicas.push(created);
  return created;
}

function open(target: Replica, name: string, bootstrap: CollaborationBootstrap) {
  return createDocumentCollaboration({
    ydoc: target.ydoc,
    awareness: target.awareness,
    documentId: DOC_ID,
    identity: { actorId: name, name },
    bootstrap,
    [ATTACH_WATCHDOG_MS_FOR_TESTS]: 600_000,
  } as CreateDocumentCollaborationOptions).then((room) => {
    target.room = room;
    return room;
  });
}

/**
 * Count the tasks the bootstrap waits for: each one is a `MessageChannel`. `onTask` runs as
 * each task is asked for, with its number from 1.
 */
function countTasks(onTask?: (task: number) => void): { readonly count: () => number } {
  const Real = globalThis.MessageChannel;
  let count = 0;
  globalThis.MessageChannel = class extends Real {
    constructor() {
      super();
      count += 1;
      onTask?.(count);
    }
  };
  restores.push(() => {
    globalThis.MessageChannel = Real;
  });
  return { count: () => count };
}

function fingerprintOf(bytes: Uint8Array): string {
  const opened = readOoxmlPackage(bytes);
  if (!opened.ok) throw new Error(opened.reason);
  return packageFingerprint(opened.package);
}

const harnesses: ReturnType<typeof createPeerHarness>[] = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  for (const harness of harnesses.splice(0)) harness.cleanup();
  for (const open of replicas.splice(0)) {
    open.room?.destroy();
    open.awareness.destroy();
    open.ydoc.destroy();
  }
});

test('a join admits, materializes, and writes the room in separate tasks', async () => {
  const alice = replica();
  const created = await open(alice, 'alice', { kind: 'create', document: collaborationDocx() });
  const bob = replica();
  Y.applyUpdate(bob.ydoc, Y.encodeStateAsUpdate(alice.ydoc));
  const tasks = countTasks();
  const joined = await open(bob, 'bob', { kind: 'join' });
  // One task before the shared state is admitted, one before the package is materialized, and
  // one before its bytes are written.
  expect(tasks.count()).toBeGreaterThanOrEqual(3);
  expect(fingerprintOf(joined.document)).toBe(fingerprintOf(created.document));
  expect(joined.session.status()).toBe('ready');
});

test('a join that is aborted while it waits for a task stays aborted', async () => {
  const alice = replica();
  await open(alice, 'alice', { kind: 'create', document: collaborationDocx() });
  const bob = replica();
  Y.applyUpdate(bob.ydoc, Y.encodeStateAsUpdate(alice.ydoc));
  const controller = new AbortController();
  const joining = open(bob, 'bob', { kind: 'join', signal: controller.signal });
  // The room is already there, so the join waits only for its tasks.
  controller.abort();
  await expect(joining).rejects.toMatchObject({ code: 'initialization-aborted' });
  // A refused join leaves no observer on the caller's document.
  expect(bob.room).toBeNull();
});

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

test('an edit that lands while a join waits for a task reaches the joined editor', async () => {
  const harness = createPeerHarness(DOC_ID);
  harnesses.push(harness);
  const { alice } = await harness.pair(zipDocument(p('First') + p('Second')));
  const carolDoc = new Y.Doc();
  const carol: Replica = { ydoc: carolDoc, awareness: new Awareness(carolDoc), room: null };
  replicas.push(carol);
  Y.applyUpdate(carolDoc, Y.encodeStateAsUpdate(alice.ydoc));
  const forward = (update: Uint8Array): void => Y.applyUpdate(carolDoc, update, 'relay');
  alice.ydoc.on('update', forward);
  restores.push(() => alice.ydoc.off('update', forward));
  // Alice types after Carol materialized the package.
  countTasks((task) => {
    if (task !== 3) return;
    const paragraph = harness.paragraphIdAt(alice, 1);
    harness.apply(alice, [{ op: 'insertText', paragraphId: paragraph, offset: 0, text: 'Late ' }]);
  });
  const room = await open(carol, 'carol', { kind: 'join' });
  // The first read writes the handle's bytes, so they hold that edit but not a later one.
  const opened = readOoxmlPackage(room.document);
  if (!opened.ok) throw new Error(opened.reason);
  const reopened = readOoxmlPackage(writeOoxmlPackage(harness.packageOf(alice)));
  if (!reopened.ok) throw new Error(reopened.reason);
  expect(packageFingerprint(opened.package)).toBe(packageFingerprint(reopened.package));
  const paragraph = harness.paragraphIdAt(alice, 0);
  harness.apply(alice, [{ op: 'insertText', paragraphId: paragraph, offset: 0, text: 'Later ' }]);
  expect(packageFingerprint(opened.package)).not.toBe(packageFingerprint(harness.packageOf(alice)));
  const main = opened.package.parts.get(opened.package.mainDocumentPart)!;
  const store = new TreePackageStore(opened.package, normalizeParagraphIdentity(main));
  const port = createCollaborationDocumentPort(store, { documentId: DOC_ID });
  const detach = room.session.attach(port);
  restores.push(detach);
  // The attach publishes the shared state as it is now, with both edits.
  expect(packageFingerprint(store.currentPackage())).toBe(
    packageFingerprint(harness.packageOf(alice))
  );
});

test('a second seed that lands while a join waits for a task refuses the join', async () => {
  const alice = replica();
  await open(alice, 'alice', { kind: 'create', document: collaborationDocx() });
  const mallory = replica();
  await open(mallory, 'mallory', { kind: 'create', document: collaborationDocx('Other') });
  const bob = replica();
  Y.applyUpdate(bob.ydoc, Y.encodeStateAsUpdate(alice.ydoc));
  // Mallory's seed reaches Bob after Bob admitted the room.
  countTasks((task) => {
    if (task === 2) Y.applyUpdate(bob.ydoc, Y.encodeStateAsUpdate(mallory.ydoc));
  });
  await expect(open(bob, 'bob', { kind: 'join' })).rejects.toMatchObject({
    code: 'concurrent-seed',
  });
});
