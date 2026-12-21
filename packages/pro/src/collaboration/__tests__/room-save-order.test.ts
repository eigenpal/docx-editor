/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, spyOn, test } from 'bun:test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import {
  collaborationServerExtension,
  type CollaborationRoomStorage,
  type StoredCollaborationRoom,
} from '../collaboration-server.ts';
import { readCollaborationDocument } from '../document-read.ts';
import { awaitingUpdates } from '../document/yjs-items.ts';
import { withCollaborationFormatParameter } from '../format-parameter.ts';
import { roomGenerationMessage } from '../room-generation.ts';
import { createPeerHarness, type Peer, zipDocument } from './document-peer-support.ts';
import { collectKind, loadPackage, nodeText } from './document-support.ts';
import { startServer, until } from './room-pending-transport.ts';

const name = 'room-save-order';
const harness = createPeerHarness(name, { offlineEditing: true }, { alice: 1, bob: 2 });
const docs = new Set<Y.Doc>();
afterEach(() => {
  harness.cleanup();
  for (const doc of docs) doc.destroy();
  docs.clear();
});

function copy(...updates: Uint8Array[]) {
  const doc = new Y.Doc();
  docs.add(doc);
  for (const update of updates) Y.applyUpdate(doc, update);
  return doc;
}
const digest = (state: Uint8Array) => createHash('sha256').update(state).digest('hex');
const paragraphs = (docx: Uint8Array) => collectKind(loadPackage(docx), 'paragraph').map(nodeText);
const text = (document: Y.Doc) => paragraphs(readCollaborationDocument(document));

// Capture the actual insertions separately. Undo can also publish bookkeeping that
// hides a lost deletion if the test supplies it along with the missing insertion.
// ECMA-376 Part 1 w:p (CT_P, §17.3.1.22), w:r (CT_R, §17.3.2.25),
// w:t (CT_Text, §17.3.3.31), and final w:sectPr (CT_SectPr, §17.6.17).
async function edits() {
  const { alice, bob, pause } = await harness.pair(
    zipDocument('<w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>D</w:t></w:r></w:p><w:sectPr/>')
  );
  pause();
  const seed = Y.encodeStateAsUpdate(alice.ydoc);
  function capture(peer: Peer, edit: () => void) {
    const events: Uint8Array[] = [];
    const record = (bytes: Uint8Array) => events.push(bytes);
    peer.ydoc.on('update', record);
    try {
      edit();
      peer.port.flushPendingJournals();
    } finally {
      peer.ydoc.off('update', record);
    }
    expect(events.length).toBeGreaterThan(0);
    return events[0]!;
  }
  function type(peer: Peer, row: number, offset: number, value: string) {
    const paragraphId = harness.paragraphIdAt(peer, row);
    return capture(peer, () =>
      harness.apply(peer, [{ op: 'insertText', paragraphId, offset, text: value }])
    );
  }
  const x = type(alice, 0, 1, 'X');
  const y = type(alice, 0, 2, 'Y');
  const z = type(bob, 1, 1, 'Z');
  const undo = capture(bob, () => expect(bob.room.session.undo()).toBe(true));
  expect(text(copy(seed, x, z))).toEqual(['AX', 'DZ']);
  expect(text(copy(seed, y, undo, x, z))).toEqual(['AXY', 'D']);
  return { seed, x, y, z, undo };
}

function delayed(seed: Uint8Array, pause: 'commit' | 'reply' | 'error' | 'conflict' = 'reply') {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const original = { docx: readCollaborationDocument(copy(seed)), stateDigest: digest(seed) };
  const rooms = new Map<string, StoredCollaborationRoom>();
  const current = (key = name) => rooms.get(key) ?? { state: seed, export: original };
  const writes: StoredCollaborationRoom[] = [];
  const events: string[] = [];
  const store: CollaborationRoomStorage = {
    load: current,
    async save(key, room, condition) {
      const first = key === name && writes.length === 0;
      if (key === name) writes.push(room);
      if (first) {
        started.resolve();
        if (pause !== 'reply') await resume.promise;
        if (pause === 'error') throw new Error('unavailable');
        if (pause === 'conflict') return false;
      }
      const previous = current(key);
      if (pause !== 'commit' && condition?.replaces !== digest(previous.state)) return false;
      rooms.set(key, { state: room.state, export: room.export ?? previous.export });
      if (first && pause === 'reply') await resume.promise;
      return true;
    },
  };
  const extension = collaborationServerExtension({
    storage: store,
    exportIntervalMs: 60_000,
    backfillExports: false,
    onEvent: (e) => events.push(e.type),
  });
  async function open(documentName = name) {
    const payload = { document: copy(), documentName, context: {}, clientsCount: 1 };
    await extension.onLoadDocument(payload);
    return payload;
  }
  return {
    store,
    started: started.promise,
    resume: resume.resolve,
    writes,
    events,
    current,
    original,
    extension,
    open,
  };
}

for (const pause of ['reply', 'commit'] as const) {
  test('a reconnect preserves the recovered room while storage delays the ' + pause, async () => {
    const { seed, x, y } = await edits();
    const { extension, open, started, resume, writes, current, events } = delayed(seed, pause);
    const room = await open();
    Y.applyUpdate(room.document, y);
    const unload = extension.beforeUnloadDocument({ ...room, clientsCount: 0 });
    await started;
    Y.applyUpdate(room.document, x);
    const save = extension.onStoreDocument!(room);
    try {
      const other = await open('another-room');
      Y.applyUpdate(other.document, x);
      await extension.onStoreDocument!(other);
      await extension.beforeUnloadDocument(other);
      expect(text(copy(current('another-room').state))).toEqual(['AX', 'D']);
      expect(writes).toHaveLength(1);
    } finally {
      resume();
      await Promise.all([save, unload]);
    }
    await extension.beforeUnloadDocument(room);
    expect(events).not.toContain('room-store-conflict');
    expect(writes).toHaveLength(2);
    expect(writes[0]!.export).toBeNull();
    const saved = current();
    expect(awaitingUpdates(copy(saved.state))).toBe(false);
    expect(text(copy(saved.state))).toEqual(['AXY', 'D']);
    expect(saved.export?.stateDigest).toBe(digest(saved.state));
    expect(paragraphs(saved.export!.docx)).toEqual(['AXY', 'D']);
  });
}

test('a single unload saves a pending deletion received while storage replies', async () => {
  const { seed, x, y, z, undo } = await edits();
  const { extension, open, started, resume, current, writes, original } = delayed(seed);
  const room = await open();
  Y.applyUpdate(room.document, y);
  const unload = extension.beforeUnloadDocument(room);
  await started;
  const vector = Y.encodeStateVector(room.document);
  Y.applyUpdate(room.document, undo);
  resume();
  await unload;
  expect(Y.encodeStateVector(room.document)).toEqual(vector);
  expect(current().export).toBe(original);
  expect(text(copy(current().state, x, z))).toEqual(['AXY', 'D']);
  expect(writes).toHaveLength(2);
  expect(writes.every((r) => !r.export)).toBe(true);
});

test('an unload that joins a queued store also waits for its last write', async () => {
  const { seed, x, y } = await edits();
  const { extension, open, started, resume, store, current, writes } = delayed(seed);
  const last = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const save = store.save.bind(store);
  store.save = async (...args) => {
    if (writes.length) {
      second.resolve();
      await last.promise;
    }
    return save(...args);
  };
  const room = await open();
  Y.applyUpdate(room.document, y);
  const initial = extension.onStoreDocument!(room);
  let unloaded = false;
  const unload = extension.beforeUnloadDocument(room).then(() => {
    unloaded = true;
  });
  await started;
  Y.applyUpdate(room.document, x);
  const burst = Array.from({ length: 100 }, () => extension.onStoreDocument!(room));
  resume();
  try {
    await second.promise;
    expect(unloaded).toBe(false);
  } finally {
    last.resolve();
    await Promise.all([initial, unload, ...burst]);
  }
  expect(writes).toHaveLength(2);
  expect(paragraphs(current().export!.docx)).toEqual(['AXY', 'D']);
});

test('a late edit survives a second unload without another store hook', async () => {
  const { seed, x, y } = await edits();
  const { extension, open, started, resume, current } = delayed(seed);
  const room = await open();
  Y.applyUpdate(room.document, x);
  const initial = extension.onStoreDocument!(room);
  const first = extension.beforeUnloadDocument(room);
  await started;
  Y.applyUpdate(room.document, y);
  const second = extension.beforeUnloadDocument(room);
  resume();
  await Promise.all([initial, first, second]);
  expect(text(copy(current().state))).toEqual(['AXY', 'D']);
  expect(paragraphs(current().export!.docx)).toEqual(['AXY', 'D']);
});

test('an unload behind an active store checks for a late change after that store', async () => {
  const { seed, x, y } = await edits();
  const { extension, open, started, resume, current, writes } = delayed(seed);
  const room = await open();
  Y.applyUpdate(room.document, x);
  const store = extension.onStoreDocument!(room);
  await started;
  const unload = extension.beforeUnloadDocument(room);
  Y.applyUpdate(room.document, y);
  resume();
  await Promise.all([store, unload]);
  expect(writes).toHaveLength(2);
  expect(text(copy(current().state))).toEqual(['AXY', 'D']);
  expect(paragraphs(current().export!.docx)).toEqual(['AXY', 'D']);
});

for (const result of ['reply', 'error', 'conflict'] as const) {
  test('the last save releases its transaction observer after ' + result, async () => {
    const { seed, y } = await edits();
    const { extension, open, started, resume } = delayed(seed, result);
    const room = await open();
    Y.applyUpdate(room.document, y);
    const on = spyOn(room.document, 'on');
    const off = spyOn(room.document, 'off');
    try {
      const unload = extension.beforeUnloadDocument(room);
      await started;
      // Reading the package also attaches a temporary observer. Only the save
      // should still observe transactions while storage holds its reply.
      const listeners = () => on.mock.calls.filter(([event]) => event === 'afterTransaction');
      const active = listeners().filter(
        ([, handler]) => !off.mock.calls.some(([, removed]) => removed === handler)
      );
      resume();
      if (result === 'error') await expect(unload).rejects.toThrow('unavailable');
      else await unload;
      expect(active).toHaveLength(1);
      for (const [event, listener] of listeners())
        expect(off).toHaveBeenCalledWith(event, listener);
    } finally {
      resume();
      off.mockRestore();
      on.mockRestore();
    }
  });
}

test('duplicate delivery during the last write does not require a second write', async () => {
  const { seed, x } = await edits();
  const { extension, open, started, resume, writes, current } = delayed(seed);
  const room = await open();
  Y.applyUpdate(room.document, x);
  const store = extension.onStoreDocument!(room);
  const unload = extension.beforeUnloadDocument(room);
  await started;
  Y.applyUpdate(room.document, x);
  resume();
  await Promise.all([store, unload]);
  expect(writes).toHaveLength(1);
  expect(text(copy(current().state))).toEqual(['AX', 'D']);
});

test('a failed save rejects its caller without discarding the next store', async () => {
  const { seed, x, y } = await edits();
  const { extension, open, started, resume, current, events } = delayed(seed, 'error');
  const room = await open();
  Y.applyUpdate(room.document, y);
  const unload = extension.beforeUnloadDocument(room);
  await started;
  Y.applyUpdate(room.document, x);
  const next = extension.onStoreDocument!(room);
  const failed = expect(unload).rejects.toThrow('unavailable');
  resume();
  await failed;
  await next;
  expect(events).not.toContain('room-store-conflict');
  expect(text(copy(current().state))).toEqual(['AXY', 'D']);
  expect(current().export?.stateDigest).toBe(digest(current().state));
});

test('a competing writer stops every queued save for the previous room', async () => {
  const { seed, x, y } = await edits();
  const { extension, open, started, resume, current, writes, events } = delayed(seed, 'conflict');
  const room = await open();
  Y.applyUpdate(room.document, y);
  const unload = extension.beforeUnloadDocument(room);
  await started;
  Y.applyUpdate(room.document, x);
  const save = extension.onStoreDocument!(room);
  resume();
  await Promise.all([save, unload]);
  await extension.beforeUnloadDocument(room);
  expect(events.filter((t) => t === 'room-store-conflict')).toHaveLength(1);
  expect(writes).toHaveLength(1);
  expect(current().state).toBe(seed);
});

test('a direct unload still saves when a configured server supplies the payload', async () => {
  const { seed, undo, z } = await edits();
  const { extension, open, resume, current, writes } = delayed(seed);
  const application = Object.freeze([extension]);
  const instance = {
    documents: new Map(),
    unloadingDocuments: new Map(),
    configuration: { extensions: application },
  };
  await extension.onConfigure({ instance });
  await extension.onConfigure({ instance });
  expect(application).toHaveLength(1);
  expect(instance.configuration.extensions).toHaveLength(2);
  const room = await open();
  Y.applyUpdate(room.document, undo);
  resume();
  const payload = { ...room, instance };
  await extension.beforeUnloadDocument(payload);
  expect(writes).toHaveLength(1);
  expect(text(copy(current().state, z))).toEqual(['A', 'D']);
});

test('a change to the unload chain stops the unsafe attempt and repairs the next one', async () => {
  const { seed, undo, z } = await edits();
  const { extension, open, resume, current, writes } = delayed(seed);
  const instance = {
    documents: new Map(),
    unloadingDocuments: new Map(),
    configuration: {
      extensions: [extension] as { beforeUnloadDocument: typeof extension.beforeUnloadDocument }[],
    },
  };
  await extension.onConfigure({ instance });
  const room = await open();
  const payload = { ...room, instance };
  instance.unloadingDocuments.set(name, Promise.resolve());
  const final = instance.configuration.extensions.at(-1);
  if (!final || final === extension) throw new Error('The final save hook was not registered.');
  const audit = {
    async beforeUnloadDocument() {
      Y.applyUpdate(room.document, undo);
    },
  };
  instance.configuration.extensions.push(audit);
  resume();
  await expect(extension.beforeUnloadDocument(payload)).rejects.toThrow('unload hooks');
  expect(writes).toHaveLength(0);
  expect(instance.configuration.extensions).toEqual([extension, audit, final]);
  for (const hook of instance.configuration.extensions) await hook.beforeUnloadDocument(payload);
  expect(writes).toHaveLength(1);
  expect(text(copy(current().state, z))).toEqual(['A', 'D']);
});

test('a failed interval save releases the reader but still requires a full export on recovery', async () => {
  const { seed, x, y } = await edits();
  const { extension, open, store, resume, current } = delayed(seed);
  resume();
  const room = await open();
  await extension.onStoreDocument!(room);
  const before = current();
  const write = store.save;
  const on = spyOn(room.document, 'on');
  const off = spyOn(room.document, 'off');
  try {
    Y.applyUpdate(room.document, y);
    store.save = async () => {
      throw new Error('write failed');
    };
    await expect(extension.onStoreDocument!(room)).rejects.toThrow('write failed');
    expect(current()).toBe(before);
    const listeners = on.mock.calls.filter(([event]) => event === 'afterTransaction');
    expect(listeners.length).toBeGreaterThan(0);
    for (const [event, listener] of listeners) expect(off).toHaveBeenCalledWith(event, listener);
  } finally {
    store.save = write;
    off.mockRestore();
    on.mockRestore();
  }
  Y.applyUpdate(room.document, x);
  await extension.onStoreDocument!(room);
  expect(paragraphs(current().export!.docx)).toEqual(['AXY', 'D']);
  expect(current().export?.stateDigest).toBe(digest(current().state));
});

for (const wait of ['storage', 'host hook', 'a hook added in onConfigure'] as const) {
  test(
    'a second client can deliver only an undo and leave while waiting for ' + wait,
    async () => {
      const { seed, x, y, z, undo } = await edits();
      const { store, started, resume, current, original, writes } = delayed(seed);
      const entered = Promise.withResolvers<void>();
      const leave = Promise.withResolvers<void>();
      let hooks = 0;
      const host = async () => {
        hooks++;
        entered.resolve();
        await leave.promise;
      };
      const storage = wait === 'storage';
      if (!storage) resume();
      const server = startServer(
        store,
        name,
        storage ? undefined : host,
        wait === 'a hook added in onConfigure' ? 'onConfigure' : 'host'
      );
      await server.configured;
      function connect(...updates: Uint8Array[]) {
        const document = copy(seed, ...updates);
        const provider = new HocuspocusProvider({
          url: withCollaborationFormatParameter(server.url),
          name,
          document,
        });
        provider.on('open', () => provider.sendStateless(roomGenerationMessage(document)));
        return provider;
      }
      const first = storage ? connect(y) : connect();
      let second: HocuspocusProvider | undefined;
      try {
        if (storage) await until(() => !!server.room()?.store.pendingStructs, 'the pending Y');
        else await until(() => !!server.room() && first.synced, 'initial sync');
        const document = server.room();
        first.destroy();
        await (storage ? started : entered.promise);
        second = connect(undo);
        await until(() => !!server.room()?.store.pendingDs, 'the pending deletion');
        expect(server.room()).toBe(document);
        second.destroy();
        await until(() => server.room()?.getConnectionsCount() === 0, 'both disconnects');
        expect(writes).toHaveLength(storage ? 1 : 0);
        resume();
        leave.resolve();
        await until(() => !server.room(), 'the final unload');
        expect(hooks).toBe(storage ? 0 : 1);
        expect(current().export).toBe(original);
        const reloaded = copy(current().state);
        expect(reloaded.store.pendingDs).not.toBeNull();
        Y.applyUpdate(reloaded, z);
        if (storage) Y.applyUpdate(reloaded, x);
        expect(text(reloaded)).toEqual([storage ? 'AXY' : 'A', 'D']);
      } finally {
        resume();
        leave.resolve();
        first.destroy();
        second?.destroy();
        await server.stop();
      }
    },
    20000
  );
}
