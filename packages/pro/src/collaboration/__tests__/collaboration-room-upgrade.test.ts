/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The room upgrade protocol in a real Hocuspocus server, with real editors on real sockets.
//
// A deployment that replaces one collaboration format with a later one needs no person: a
// refused client learns which side is older, a server drains its clients before it stops, a
// later server does not upgrade a room that another server holds, an earlier server cannot
// store over an upgraded room, and each stored room gets the export that an upgrade needs.
import { formatDiagnostic } from '../room-upgrade.ts';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();

import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import * as Y from 'yjs';
import { Hocuspocus } from '@hocuspocus/server';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import {
  collaborationServerExtension,
  type CollaborationRoomStorage,
  type CollaborationRoomHolder,
  type CollaborationServerEvent,
  type CollaborationServerOptions,
  type StoredCollaborationRoom,
} from '../collaboration-server.ts';
import { collaborationUpgradeActionOf } from '../room-upgrade.ts';
import { DOCUMENT_COLLABORATION_VERSIONS } from '../document-compatibility.ts';
import { COLLABORATION_FORMAT_VERSION } from '../document-format.ts';
import { COLLABORATION_FORMAT_PARAMETER } from '../format-parameter.ts';
import {
  createCollaborationRoomId,
  createHocuspocusCollaboration,
  type HocuspocusCollaborationRoom,
} from '../hocuspocus.ts';
import { collaborationMigrationNeed } from '../room-migration.ts';
import { roomGenerationMessage } from '../room-generation.ts';
import { readCollaborationDocument } from '../document-read.ts';
import { zipDocument } from './document-peer-support.ts';

afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const TEXT = 'Indemnification cap';
const seed = () => zipDocument(`<w:p><w:r><w:t>${TEXT}</w:t></w:r></w:p><w:sectPr/>`);

const sha256Hex = async (bytes: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice())), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');

const bodyOf = (docx: Uint8Array) => strFromU8(unzipSync(docx)['word/document.xml']!);
const bodyXml = async (editor: DocxEditorInstance) => bodyOf(new Uint8Array(await editor.save()));

async function until(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * Rooms in memory, as a database would hold them, shared by every server of a test. It
 * compares on a conditional save, records holders, and lists its rooms.
 */
function memoryStorage() {
  const rooms = new Map<string, StoredCollaborationRoom>();
  const holders = new Map<string, CollaborationRoomHolder>();
  const backups = new Map<string, Uint8Array>();
  const storage: CollaborationRoomStorage = {
    load: (name) => {
      const room = rooms.get(name);
      return room ? { ...room, holder: holders.get(name) ?? null } : null;
    },
    save: async (name, room, condition) => {
      const stored = rooms.get(name);
      if (condition) {
        const held = stored ? await sha256Hex(stored.state) : null;
        if (held !== condition.replaces) return false;
      }
      if (condition?.serverId && holders.get(name)?.serverId !== condition.serverId) return false;
      rooms.set(name, { state: room.state, export: room.export ?? stored?.export ?? null });
      return true;
    },
    hold: (name, holder, owner) => {
      const current = holders.get(name);
      const active = current && current.until > Date.now() ? current.serverId : null;
      if (owner !== active) return false;
      if (holder) holders.set(name, holder);
      else holders.delete(name);
    },
    list: () => [...rooms.keys()],
    backUp: (name, state) => {
      backups.set(name, state);
    },
  };
  return { storage, rooms, holders, backups };
}

/**
 * A room server over Bun. Hocuspocus's own `Server` runs on the Node.js WebSocket adapter,
 * which refuses Bun; this is the same wiring over Bun's server.
 */
function startServer(
  storage: CollaborationRoomStorage,
  options: Partial<CollaborationServerOptions> = {},
  port = 0
) {
  const events: CollaborationServerEvent[] = [];
  const extension = collaborationServerExtension({
    storage,
    onEvent: (event) => events.push(event),
    ...options,
  });
  const hocuspocus = new Hocuspocus({
    extensions: [extension],
    quiet: true,
    debounce: 50,
    maxDebounce: 200,
  });
  type Socket = { request: Request; connection?: ReturnType<Hocuspocus['handleConnection']> };
  const server = Bun.serve<Socket>({
    port,
    hostname: '127.0.0.1',
    fetch(request, bun) {
      return bun.upgrade(request, { data: { request } }) ? undefined : new Response('ok');
    },
    websocket: {
      open(socket) {
        socket.data.connection = hocuspocus.handleConnection(
          socket as never,
          socket.data.request as never
        );
      },
      message(socket, message) {
        socket.data.connection?.handleMessage(
          typeof message === 'string' ? new TextEncoder().encode(message) : new Uint8Array(message)
        );
      },
      close(socket, code, reason) {
        socket.data.connection?.handleClose({ code, reason });
      },
    },
  });
  return {
    url: `ws://127.0.0.1:${server.port}`,
    port: server.port,
    events,
    extension,
    hocuspocus,
    /** Stop as a deployment does: store every open room, then close. */
    async stop() {
      hocuspocus.closeConnections();
      hocuspocus.flushPendingStores();
      await until(() => hocuspocus.getDocumentsCount() === 0, 'the rooms to unload');
      await extension.onDestroy();
      await server.stop(true);
    },
  };
}

/** Editors and rooms a test opened, destroyed together. */
function workspace() {
  const rooms: HocuspocusCollaborationRoom[] = [];
  const editors: DocxEditorInstance[] = [];
  return {
    async join(
      url: string,
      roomId: string,
      name: string,
      create = false,
      syncedTimeoutMs = 30_000
    ) {
      const room = await createHocuspocusCollaboration({
        url,
        roomId,
        identity: { actorId: `${name}-actor`, name },
        bootstrap: create ? { kind: 'create', document: seed() } : { kind: 'join' },
        syncedTimeoutMs,
      });
      rooms.push(room);
      const container = document.createElement('div');
      document.body.append(container);
      const editor = createDocxEditor({
        container,
        document: room.document,
        modules: [collaborationModule({ session: room.session })],
      });
      editors.push(editor);
      return { room, editor };
    },
    close() {
      for (const editor of editors.splice(0)) editor.destroy();
      for (const room of rooms.splice(0)) room.destroy();
    },
  };
}

const META_KEY = 'docx-package-meta-v1';

/** The same room under another format: `step` below this build's, or above it. */
function withFormat(state: Uint8Array, step: number): Uint8Array {
  const room = new Y.Doc();
  Y.applyUpdate(room, state);
  room
    .getMap(META_KEY)
    .set('sharedSchemaVersion', DOCUMENT_COLLABORATION_VERSIONS.sharedSchemaVersion + step);
  const changed = Y.encodeStateAsUpdate(room);
  room.destroy();
  return changed;
}

const formatWith = (step: number) => {
  const v = DOCUMENT_COLLABORATION_VERSIONS;
  return `docx-collaboration:${v.protocolVersion}.${v.sharedSchemaVersion + step}.${v.repairVersion}.${v.canonicalModelVersion}`;
};

const reasonOf = (session: HocuspocusCollaborationRoom['session']) =>
  session.statusSnapshot().reason?.code;

/** A stored room with one edit, written by a server that then stopped. */
async function storedRoom(memory: ReturnType<typeof memoryStorage>, text: string) {
  const desk = workspace();
  const roomId = createCollaborationRoomId();
  const server = startServer(memory.storage);
  try {
    const alice = await desk.join(server.url, roomId, 'Alice', true);
    expect(alice.editor.exec({ type: 'insertText', text }).ok).toBe(true);
    await until(
      () => bodyOf(memory.rooms.get(roomId)?.export?.docx ?? seed()).includes(text),
      'the edit to reach storage'
    );
  } finally {
    desk.close();
    await server.stop();
  }
  return roomId;
}

test('a refused client learns which side is older, when it holds the protocol', async () => {
  const memory = memoryStorage();
  const server = startServer(memory.storage);
  const roomId = createCollaborationRoomId();
  const refusedWith = (query: string) =>
    new Promise<string>((resolve, reject) => {
      const provider = new HocuspocusProvider({
        url: `${server.url}?${query}`,
        name: roomId,
        document: new Y.Doc(),
        token: 'token',
        onAuthenticationFailed: ({ reason }) => {
          provider.destroy();
          resolve(reason);
        },
        onSynced: () => {
          provider.destroy();
          reject(new Error('the client synced'));
        },
      });
    });
  const format = (step: number) =>
    `${COLLABORATION_FORMAT_PARAMETER}=${encodeURIComponent(formatWith(step))}`;
  try {
    expect(await refusedWith(`${format(-1)}&collaborationUpgrade=1`)).toBe(
      'collaboration-client-outdated'
    );
    expect(await refusedWith(`${format(1)}&collaborationUpgrade=1`)).toBe(
      'collaboration-server-outdated'
    );
    // A release without the protocol gets the code it reads.
    expect(await refusedWith(format(-1))).toBe('collaboration-format-mismatch');
    expect(await refusedWith(`${COLLABORATION_FORMAT_PARAMETER}=junk&collaborationUpgrade=1`)).toBe(
      'collaboration-format-mismatch'
    );
    expect(collaborationUpgradeActionOf('collaboration-client-outdated')).toBe('reload');
    expect(collaborationUpgradeActionOf('collaboration-server-outdated')).toBe('wait');
    expect(collaborationUpgradeActionOf('room-upgrade-pending')).toBe('wait');
    expect(collaborationUpgradeActionOf('collaboration-format-mismatch')).toBeNull();
  } finally {
    await server.stop();
  }
}, 30_000);

test('a drain stops editing, stores every edit, and editing resumes after a restart', async () => {
  const memory = memoryStorage();
  const desk = workspace();
  const roomId = createCollaborationRoomId();
  const first = startServer(memory.storage);
  const port = first.port;
  let second: ReturnType<typeof startServer> | null = null;
  try {
    const alice = await desk.join(first.url, roomId, 'Alice', true);
    const bob = await desk.join(first.url, roomId, 'Bob');
    // Typed right before the drain: the server has not stored it yet.
    expect(alice.editor.exec({ type: 'insertText', text: 'LASTWORD' }).ok).toBe(true);
    const drained = await first.extension.drain();
    expect(drained).toEqual({ rooms: 1, asked: 2, answered: 2 });
    for (const peer of [alice, bob]) {
      expect(peer.room.session.status()).toBe('disconnected');
      expect(reasonOf(peer.room.session)).toBe('room-upgrade-pending');
    }
    // No edit is admitted on hold: the next server could be of a later format.
    expect(bob.editor.exec({ type: 'insertText', text: 'TOOLATE' }).ok).toBe(false);
    await first.stop();
    const stored = memory.rooms.get(roomId)!;
    expect(bodyOf(stored.export!.docx)).toContain('LASTWORD');
    expect(stored.export!.stateDigest).toBe(await sha256Hex(stored.state));
    expect(memory.holders.has(roomId)).toBe(false);

    // A server of the same format takes over. The clients reconnect, and editing resumes.
    second = startServer(memory.storage, {}, port);
    await until(
      () => alice.room.session.status() === 'ready' && bob.room.session.status() === 'ready',
      'both editors to resume'
    );
    expect(bob.editor.exec({ type: 'insertText', text: 'RESUMED' }).ok).toBe(true);
    await until(
      async () => (await bodyXml(alice.editor)).includes('RESUMED'),
      'the edit after the restart to reach the other editor'
    );
    expect(await bodyXml(alice.editor)).not.toContain('TOOLATE');
  } finally {
    desk.close();
    await second?.stop();
  }
}, 30_000);

for (const hook of ['onLoadDocument', 'afterLoadDocument'] as const) {
  test(`a later ${hook} hook can refuse a room without holding it indefinitely`, async () => {
    const memory = memoryStorage();
    const roomId = await storedRoom(memory, 'RETRY');
    const extension = collaborationServerExtension({ storage: memory.storage });
    let deny = true;
    const server = new Hocuspocus({
      extensions: [extension],
      quiet: true,
      async [hook]() {
        if (deny) throw new Error('Rejected by host');
      },
    });
    try {
      await expect(server.openDirectConnection(roomId)).rejects.toThrow('Rejected by host');
      expect(memory.holders.has(roomId)).toBe(false);
      deny = false;
      const connection = await server.openDirectConnection(roomId);
      try {
        expect(memory.holders.has(roomId)).toBe(true);
      } finally {
        await connection.disconnect();
      }
    } finally {
      await extension.onDestroy();
    }
  });
}

// Drive the hooks directly: Hocuspocus 4.10 awaits afterUnloadDocument before it rejects a
// failed load, so a host refusal can no longer overlap the late write with a new claim.
test.each(['release', 'renewal'] as const)(
  'a late %s cannot change a new hold after the old lease expires',
  async (operation) => {
    const memory = memoryStorage();
    const roomId = await storedRoom(memory, 'RETRY');
    let finishOperation!: () => void;
    const finished = new Promise<void>((resolve) => {
      finishOperation = resolve;
    });
    let pending = false;
    const events: CollaborationServerEvent[] = [];
    const extension = collaborationServerExtension({
      serverId: 'server-a',
      holdMs: 1200,
      backfillExports: false,
      onEvent: (event) => events.push(event),
      storage: {
        ...memory.storage,
        async hold(name, holder, owner) {
          if (owner && (holder ? 'renewal' : 'release') === operation) {
            pending = true;
            await finished;
          }
          return memory.storage.hold!(name, holder, owner);
        },
      },
    });
    const documents: Y.Doc[] = [];
    const load = () => {
      const document = new Y.Doc();
      documents.push(document);
      return extension.onLoadDocument({ documentName: roomId, document, context: {} });
    };
    await extension.onConfigure({ instance: { documents: new Map() } });
    let unloading: Promise<void> | undefined;
    try {
      await load();
      if (operation === 'renewal') await until(() => pending, 'renewal to start');
      unloading = extension.afterUnloadDocument({ documentName: roomId });
      await until(() => pending, `${operation} to start`);
      // Storage would allow a new claim, but the delayed write still carries this server's ID.
      memory.holders.delete(roomId);
      await expect(load()).rejects.toThrow('room-upgrade-pending');
      expect(events).toContainEqual({
        type: 'room-upgrade-deferred',
        roomName: roomId,
        heldBy: 'server-a',
      });
      finishOperation();
      await unloading;
      await new Promise((resolve) => setTimeout(resolve, 0));
      await load();
      expect(memory.holders.get(roomId)!.until).toBeGreaterThan(Date.now());
    } finally {
      finishOperation();
      await unloading;
      await extension.afterUnloadDocument({ documentName: roomId });
      await extension.onDestroy();
      for (const document of documents) document.destroy();
    }
  }
);

test.each(['accept', 'refuse'])(
  'a save during a pending load waits for the host to %s it',
  async (decision) => {
    const memory = memoryStorage();
    const documentName = await storedRoom(memory, 'First');
    const previous = memory.rooms.get(documentName)!;
    const document = new Y.Doc();
    const load = Promise.withResolvers<Y.Doc>();
    const instance = {
      documents: new Map<string, Y.Doc>(),
      loadingDocuments: new Map([[documentName, load.promise]]),
    };
    const extension = collaborationServerExtension({
      storage: memory.storage,
      backfillExports: false,
    });
    try {
      await extension.onConfigure({ instance });
      await extension.onLoadDocument({ documentName, document, context: {} });
      document.getMap('application').set('touched', true);
      const saving = extension.onStoreDocument!({ documentName, document });
      if (decision === 'accept') load.resolve(document);
      else load.reject(new Error('Rejected by host'));
      await saving;
      if (decision === 'accept') {
        expect(memory.rooms.get(documentName)!.state).toEqual(Y.encodeStateAsUpdate(document));
      } else {
        expect(memory.rooms.get(documentName)).toBe(previous);
      }
    } finally {
      await extension.afterUnloadDocument({ documentName });
      await extension.onDestroy();
      document.destroy();
    }
  }
);

test('a queued save from a refused load cannot overwrite a later edit', async () => {
  const memory = memoryStorage();
  const id = await storedRoom(memory, 'First');
  const first = startServer(memory.storage, { serverId: 'one' });
  const server = first.hocuspocus;
  // Keep the save queued until a different server has stored its edit and released the room.
  server.configuration.debounce = 30_000;
  server.configuration.maxDebounce = 60_000;
  let refuse = true;
  server.configuration.extensions.push({
    async afterLoadDocument({ document }) {
      if (!refuse) return;
      document.getMap('application').set('touched', true);
      throw new Error('Rejected by host');
    },
  });
  const saved = () => bodyOf(memory.rooms.get(id)!.export!.docx);
  try {
    await expect(server.openDirectConnection(id)).rejects.toThrow('Rejected by host');
    expect(memory.holders.has(id)).toBe(false);
    const key = 'onStoreDocument-' + id;
    // Hocuspocus 4.10 drops the store of a refused load. An earlier host keeps it queued, and
    // the extension must refuse it. The hook-level guard is covered by the pending-load tests.
    const queued = server.debouncer.isDebounced(key);
    const desk = workspace();
    const other = startServer(memory.storage, { serverId: 'two' });
    try {
      const bob = await desk.join(other.url, id, 'Bob');
      expect(bob.editor.exec({ type: 'insertText', text: 'Second' }).ok).toBe(true);
      await until(() => saved().includes('Second'), 'the later edit to reach storage');
    } finally {
      desk.close();
      await other.stop();
    }
    refuse = false;
    const connection = await server.openDirectConnection(id);
    try {
      expect(memory.holders.get(id)?.serverId).toBe('one');
      expect(saved()).toContain('Second');
      if (queued) await server.debouncer.executeNow(key);
      expect(saved()).toContain('Second');
    } finally {
      await connection.disconnect();
    }
  } finally {
    await first.stop();
  }
}, 30_000);

test('a server holds each open room in storage, and lets go when the room unloads', async () => {
  const memory = memoryStorage();
  const desk = workspace();
  const roomId = createCollaborationRoomId();
  const server = startServer(memory.storage, { serverId: 'server-a', holdMs: 300 });
  try {
    await desk.join(server.url, roomId, 'Alice', true);
    const first = memory.holders.get(roomId)!;
    expect(first).toMatchObject({ serverId: 'server-a', format: COLLABORATION_FORMAT_VERSION });
    await until(() => memory.holders.get(roomId)!.until > first.until, 'the hold to renew');
    desk.close();
    await until(() => !memory.holders.has(roomId), 'the hold to end with the room');
  } finally {
    desk.close();
    await server.stop();
  }
}, 30_000);

test('a later server waits for the server that holds a room, then upgrades it', async () => {
  const memory = memoryStorage();
  const roomId = await storedRoom(memory, 'EARLIER');
  const stored = memory.rooms.get(roomId)!;
  const earlier = withFormat(stored.state, -1);
  memory.rooms.set(roomId, {
    state: earlier,
    export: { docx: stored.export!.docx, stateDigest: await sha256Hex(earlier) },
  });
  // An earlier server still holds the room: its editors can still write to it.
  memory.holders.set(roomId, {
    serverId: 'earlier-server',
    format: formatWith(-1),
    until: Date.now() + 60_000,
  });
  const desk = workspace();
  const server = startServer(memory.storage);
  try {
    // The join waits, and reports why when its own time ends first.
    const refused = await desk.join(server.url, roomId, 'Bob', false, 700).catch((error) => error);
    expect(refused.code).toBe('room-upgrade-pending');
    expect(server.events.map((event) => event.type)).toContain('room-upgrade-deferred');
    expect(memory.rooms.get(roomId)!.state).toEqual(earlier);

    // The earlier server stops during the next join. The join completes without a person.
    const joining = desk.join(server.url, roomId, 'Carol');
    setTimeout(() => memory.holders.delete(roomId), 400);
    const carol = await joining;
    expect(carol.room.session.status()).toBe('ready');
    expect(await bodyXml(carol.editor)).toContain('EARLIER');
    expect(server.events.map((event) => event.type)).toContain('room-upgraded');
    expect(collaborationMigrationNeed(memory.rooms.get(roomId)!.state)).toBe('current');
  } finally {
    desk.close();
    await server.stop();
  }
}, 30_000);

test('a hold that its server did not renew ends, and the room upgrades', async () => {
  const memory = memoryStorage();
  const roomId = await storedRoom(memory, 'CRASHED');
  const stored = memory.rooms.get(roomId)!;
  const earlier = withFormat(stored.state, -1);
  memory.rooms.set(roomId, {
    state: earlier,
    export: { docx: stored.export!.docx, stateDigest: await sha256Hex(earlier) },
  });
  memory.holders.set(roomId, {
    serverId: 'crashed-server',
    format: formatWith(-1),
    until: Date.now() - 1,
  });
  const desk = workspace();
  const server = startServer(memory.storage);
  try {
    const bob = await desk.join(server.url, roomId, 'Bob');
    expect(await bodyXml(bob.editor)).toContain('CRASHED');
    expect(server.events.map((event) => event.type)).toEqual(['room-upgraded']);
  } finally {
    desk.close();
    await server.stop();
  }
}, 30_000);

test('a client newer than the room server waits, and reports the direction', async () => {
  const memory = memoryStorage();
  const roomId = await storedRoom(memory, 'LATER');
  const stored = memory.rooms.get(roomId)!;
  // A later server wrote the room. This server is the one the deployment has not reached.
  memory.rooms.set(roomId, { state: withFormat(stored.state, 1), export: null });
  const desk = workspace();
  const server = startServer(memory.storage);
  try {
    const refused = await desk.join(server.url, roomId, 'Bob', false, 700).catch((error) => error);
    expect(refused.code).toBe('collaboration-server-outdated');
    expect(collaborationMigrationNeed(memory.rooms.get(roomId)!.state)).toBe('later-format');
  } finally {
    desk.close();
    await server.stop();
  }
}, 30_000);

test('a server does not store over a room that another server replaced', async () => {
  const memory = memoryStorage();
  const desk = workspace();
  const roomId = createCollaborationRoomId();
  const server = startServer(memory.storage);
  try {
    const alice = await desk.join(server.url, roomId, 'Alice', true);
    expect(alice.editor.exec({ type: 'insertText', text: 'FIRST' }).ok).toBe(true);
    await until(
      () => bodyOf(memory.rooms.get(roomId)?.export?.docx ?? seed()).includes('FIRST'),
      'the edit to reach storage'
    );
    // A later server upgraded the stored room meanwhile.
    const upgraded = withFormat(memory.rooms.get(roomId)!.state, 1);
    memory.rooms.set(roomId, { state: upgraded, export: null });
    expect(alice.editor.exec({ type: 'insertText', text: 'STALE' }).ok).toBe(true);
    await until(
      () => server.events.some((event) => event.type === 'room-store-conflict'),
      'the store to be refused'
    );
    expect(memory.rooms.get(roomId)!.state).toEqual(upgraded);
    // Its client is sent away, and learns that the deployment has not reached this server.
    await until(
      () => reasonOf(alice.room.session) === 'collaboration-server-outdated',
      'the client to learn the direction'
    );
    expect(alice.editor.exec({ type: 'insertText', text: 'HELD' }).ok).toBe(false);
    expect(memory.rooms.get(roomId)!.state).toEqual(upgraded);
  } finally {
    desk.close();
    await server.stop();
  }
}, 30_000);

test('each stored room without a current export gets one when a server starts', async () => {
  const memory = memoryStorage();
  const first = await storedRoom(memory, 'ONE');
  const second = await storedRoom(memory, 'TWO');
  const third = await storedRoom(memory, 'THREE');
  const fourth = await storedRoom(memory, 'FOUR');
  // Rooms stored before the server kept exports, one room of a later format, and one current.
  memory.rooms.set(first, { state: memory.rooms.get(first)!.state, export: null });
  memory.rooms.set(second, {
    state: memory.rooms.get(second)!.state,
    export: { docx: memory.rooms.get(second)!.export!.docx, stateDigest: 'another-state' },
  });
  const later = withFormat(memory.rooms.get(third)!.state, 1);
  memory.rooms.set(third, { state: later, export: null });
  const server = startServer(memory.storage);
  try {
    await until(
      () => server.events.filter((event) => event.type === 'room-export-backfilled').length === 2,
      'the backfill to export two rooms'
    );
    for (const [roomId, text] of [
      [first, 'ONE'],
      [second, 'TWO'],
    ] as const) {
      const stored = memory.rooms.get(roomId)!;
      expect(stored.export!.stateDigest).toBe(await sha256Hex(stored.state));
      expect(bodyOf(stored.export!.docx)).toContain(text);
    }
    expect(memory.rooms.get(third)).toEqual({ state: later, export: null });
    expect(await server.extension.backfillExports()).toEqual({
      exported: 0,
      current: 3,
      skipped: 1,
      failed: 0,
    });
    expect(memory.rooms.has(fourth)).toBe(true);
  } finally {
    await server.stop();
  }
}, 30_000);

test('a live room reports connections without the protocol even when every requested client answers', async () => {
  const desk = workspace();
  const server = startServer(memoryStorage().storage);
  const roomId = createCollaborationRoomId();
  const document = new Y.Doc();
  let legacy: HocuspocusProvider | undefined;
  try {
    const alice = await desk.join(server.url, roomId, 'Alice', true);
    // The provider supports this room format but does not advertise drain support.
    const provider = new HocuspocusProvider({
      url: `${server.url}?${COLLABORATION_FORMAT_PARAMETER}=${encodeURIComponent(COLLABORATION_FORMAT_VERSION)}`,
      name: roomId,
      token: 'token',
      document,
    });
    legacy = provider;
    provider.on('open', () => provider.sendStateless(roomGenerationMessage(document)));
    await until(() => provider.isSynced, 'the other connection to sync');
    expect(alice.editor.exec({ type: 'insertText', text: 'LASTEDIT' }).ok).toBe(true);
    const result = await server.extension.drain();
    expect(result).toEqual({ rooms: 1, asked: 1, answered: 1, unsupported: 1 });
    expect(server.events).toContainEqual({ type: 'rooms-drained', ...result });
    await until(
      () => bodyOf(readCollaborationDocument(document)).includes('LASTEDIT'),
      'the final edit'
    );
    expect(bodyOf(readCollaborationDocument(document)).split('LASTEDIT')).toHaveLength(2);
    expect(alice.editor.exec({ type: 'insertText', text: 'HELD' }).ok).toBe(false);
  } finally {
    legacy?.destroy();
    document.destroy();
    desk.close();
    await server.stop();
  }
}, 30_000);

test('drain reports connected clients without the protocol separately from missing answers', async () => {
  const events: CollaborationServerEvent[] = [];
  const extension = collaborationServerExtension({ onEvent: (event) => events.push(event) });
  const document = new Y.Doc();
  const socket = { documentName: 'a', socketId: 'old', requestParameters: new URLSearchParams() };
  try {
    await extension.onConfigure({ instance: { documents: new Map([['a', document]]) } });
    await extension.connected(socket);
    await extension.connected(socket);
    const result = await extension.drain();
    expect(result).toEqual({ rooms: 1, asked: 0, answered: 0, unsupported: 1 });
    expect(events).toEqual([{ type: 'rooms-drained', ...result }]);
    await extension.onDisconnect(socket);
    expect(await extension.drain()).toEqual({ rooms: 1, asked: 0, answered: 0 });
    await extension.connected(socket);
    await extension.afterUnloadDocument({ documentName: 'a' });
    expect(await extension.drain()).toEqual({ rooms: 1, asked: 0, answered: 0 });
  } finally {
    await extension.onDestroy();
    document.destroy();
  }
});

test('concurrent drains count each requested socket once in its own room', async () => {
  const extension = collaborationServerExtension();
  const document = new Y.Doc();
  let id = '';
  const room = Object.assign(document, {
    broadcastStateless(message: string) {
      id = JSON.parse(message).id;
    },
  });
  await extension.onConfigure({ instance: { documents: new Map([['a', room]]) } });
  for (const socketId of ['alice', 'bob']) {
    await extension.connected({
      documentName: 'a',
      socketId,
      requestParameters: new URLSearchParams('collaborationUpgrade=1'),
    });
  }
  await extension.connected({
    documentName: 'a',
    socketId: 'legacy',
    requestParameters: new URLSearchParams('collaborationUpgrade=unknown'),
  });
  const first = extension.drain({ timeoutMs: 100 });
  const second = extension.drain({ timeoutMs: 100 });
  const reply = (documentName: string, socketId: string) =>
    extension.onStateless({
      documentName,
      connection: { socketId },
      payload: JSON.stringify({ type: 'docx-room-drained', id }),
    });
  await reply('a', 'alice');
  await reply('a', 'alice');
  await reply('b', 'bob');
  await reply('a', 'unknown');
  await reply('a', 'legacy');
  for (const result of await Promise.all([first, second])) {
    expect(result).toEqual({ rooms: 1, asked: 2, answered: 1, unsupported: 1 });
  }
  document.destroy();
});

test('only one server can claim an empty room and a stale release cannot clear its successor', async () => {
  const memory = memoryStorage();
  const name = createCollaborationRoomId();
  const a = collaborationServerExtension({ storage: memory.storage, serverId: 'a' });
  const b = collaborationServerExtension({ storage: memory.storage, serverId: 'b' });
  const document = new Y.Doc();
  const other = new Y.Doc();
  try {
    await a.onLoadDocument({ context: {}, documentName: name, document });
    await expect(
      b.onLoadDocument({ context: {}, documentName: name, document: other })
    ).rejects.toMatchObject({ reason: 'room-upgrade-pending' });
    memory.holders.set(name, {
      serverId: 'b',
      format: COLLABORATION_FORMAT_VERSION,
      until: Date.now() + 60000,
    });
    await a.afterUnloadDocument({ documentName: name });
    expect(memory.holders.get(name)?.serverId).toBe('b');
  } finally {
    await a.onDestroy();
    await b.onDestroy();
    document.destroy();
    other.destroy();
  }
});

test('server diagnostics name both formats and keep malformed input private', () => {
  const server = 'docx-collaboration:1.6.6.2';
  const client = 'docx-collaboration:1.5.5.1';
  const message = formatDiagnostic(client, server, 'collaboration-client-outdated');
  expect(message).toContain(client);
  expect(message).toContain(server);
  expect(message).toContain('refresh');
  const invalid = formatDiagnostic('token=secret\n', server, 'collaboration-format-mismatch');
  expect(invalid).toContain('missing or invalid');
  expect(invalid).not.toContain('secret');
});
