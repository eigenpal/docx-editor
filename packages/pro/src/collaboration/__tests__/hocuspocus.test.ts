/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Unit tests for the owned Hocuspocus room factory. The Hocuspocus v4 SERVER cannot run
// under Bun, so these tests never start one: an injected provider factory stands in for
// `new HocuspocusProvider(...)` and the tests drive its events by hand.

import { describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import {
  createHocuspocusCollaboration,
  type CreateHocuspocusCollaborationOptions,
} from '../hocuspocus.ts';
import { HOCUSPOCUS_PROVIDER_FOR_TESTS } from '../hocuspocus-test-provider.ts';
import { collaborationDocx } from './support.ts';
import { createCollaborationState } from '../server-document.ts';
import { COLLABORATION_FORMAT_VERSION } from '../document-format.ts';
import { COLLABORATION_FORMAT_PARAMETER } from '../format-parameter.ts';

const ROOM_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaa';
const URL = 'wss://collab.example.test';
const IDENTITY = { actorId: 'alex', name: 'Alex' };

interface FakeProviderInit {
  readonly url: string;
  readonly name: string;
  readonly document: Y.Doc;
  readonly awareness: Awareness;
  readonly token?: string | (() => string | Promise<string>);
}

class FakeProvider {
  isSynced = false;
  destroyCount = 0;
  readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
  constructor(readonly init: FakeProviderInit) {}
  on(event: string, fn: (payload: unknown) => void): this {
    const set = this.listeners.get(event) ?? new Set();
    set.add(fn);
    this.listeners.set(event, set);
    return this;
  }
  off(event: string, fn: (payload: unknown) => void): this {
    this.listeners.get(event)?.delete(fn);
    return this;
  }
  emit(event: string, payload: unknown): void {
    for (const fn of [...(this.listeners.get(event) ?? [])]) fn(payload);
  }
  destroy(): void {
    this.destroyCount += 1;
  }
}

/** A provider whose server answers at once, optionally with a room that already exists. */
function syncedProvider(init: FakeProviderInit, roomState?: Uint8Array): FakeProvider {
  const provider = new FakeProvider(init);
  setTimeout(() => {
    if (roomState) Y.applyUpdate(init.document, roomState);
    provider.isSynced = true;
    provider.emit('synced', { state: true });
  }, 0);
  return provider;
}

function optionsWithFactory(
  options: CreateHocuspocusCollaborationOptions,
  factory: (init: FakeProviderInit) => FakeProvider
): CreateHocuspocusCollaborationOptions {
  const injected = { ...options, [HOCUSPOCUS_PROVIDER_FOR_TESTS]: factory };
  return injected;
}

describe('createHocuspocusCollaboration', () => {
  test('refuses an invalid room id before touching the network', async () => {
    let constructed = 0;
    await expect(
      createHocuspocusCollaboration(
        optionsWithFactory(
          { url: URL, roomId: 'short', identity: IDENTITY, bootstrap: { kind: 'join' } },
          (init) => {
            constructed += 1;
            return new FakeProvider(init);
          }
        )
      )
    ).rejects.toThrow(/24 to 256 URL-safe characters/);
    expect(constructed).toBe(0);
  });

  test('a join that never syncs rejects with initialization-timeout and destroys everything', async () => {
    let provider: FakeProvider | undefined;
    let awarenessDestroyed = false;
    const promise = createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          identity: IDENTITY,
          bootstrap: { kind: 'join' },
          syncedTimeoutMs: 10,
        },
        (init) => {
          provider = new FakeProvider(init);
          init.awareness.on('destroy', () => {
            awarenessDestroyed = true;
          });
          return provider;
        }
      )
    );
    await expect(promise).rejects.toMatchObject({ code: 'initialization-timeout' });
    expect(provider?.destroyCount).toBe(1);
    expect(provider?.init.document.isDestroyed).toBe(true);
    expect(awarenessDestroyed).toBe(true);
  });

  test('a rejected token fails fast with initialization-aborted and destroys everything', async () => {
    // The timeout is far larger than the test: the auth rejection must short-circuit it.
    let provider: FakeProvider | undefined;
    const promise = createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          token: 'expired-token',
          identity: IDENTITY,
          bootstrap: { kind: 'join' },
          syncedTimeoutMs: 60_000,
        },
        (init) => {
          provider = new FakeProvider(init);
          setTimeout(
            () => provider!.emit('authenticationFailed', { reason: 'permission-denied' }),
            1
          );
          return provider;
        }
      )
    );
    await expect(promise).rejects.toMatchObject({
      code: 'initialization-aborted',
      detail: 'authentication failed: permission-denied',
    });
    expect(provider?.destroyCount).toBe(1);
    expect(provider?.init.document.isDestroyed).toBe(true);
  });

  test.each([
    'collaboration-format-mismatch',
    'protocol-version-mismatch',
    'schema-version-mismatch',
    'invalid-saved-room',
    'saved-room-unavailable',
  ] as const)('preserves server refusal %s during join and reconnect', async (code) => {
    let joining: FakeProvider | undefined;
    await expect(
      createHocuspocusCollaboration(
        optionsWithFactory(
          {
            url: URL,
            roomId: ROOM_ID,
            identity: IDENTITY,
            bootstrap: { kind: 'join' },
            syncedTimeoutMs: 60_000,
          },
          (init) => {
            joining = new FakeProvider(init);
            setTimeout(() => joining!.emit('authenticationFailed', { reason: code }), 1);
            return joining;
          }
        )
      )
    ).rejects.toMatchObject({ code });
    expect(joining?.destroyCount).toBe(1);

    let connected: FakeProvider | undefined;
    const room = await createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          identity: IDENTITY,
          bootstrap: { kind: 'create', document: collaborationDocx() },
        },
        (init) => {
          connected = syncedProvider(init);
          return connected;
        }
      )
    );
    try {
      connected!.emit('authenticationFailed', { reason: code });
      expect(room.session.statusSnapshot()).toMatchObject({ status: 'error', reason: { code } });
      expect(room.ydoc.isDestroyed).toBe(false);
    } finally {
      room.destroy();
    }
  });

  test('an authenticationFailed after the join flips the session to error', async () => {
    let provider: FakeProvider | undefined;
    const room = await createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          identity: IDENTITY,
          bootstrap: { kind: 'create', document: collaborationDocx() },
        },
        (init) => {
          provider = syncedProvider(init);
          return provider;
        }
      )
    );
    provider?.emit('authenticationFailed', { reason: 'token expired' });
    expect(room.session.status()).toBe('error');
    // A typed code, not a phrase in `detail`: a rejected credential and a dropped socket
    // need opposite responses from the host, so they cannot share a code.
    expect(room.session.statusSnapshot().reason).toMatchObject({
      code: 'authentication-failed',
      // The server's reason stays readable, as on the join path, for diagnostics.
      detail: 'authentication failed: token expired',
    });
    room.destroy();
    // A destroyed room no longer listens: a late auth event must not throw or resurrect it.
    provider?.emit('authenticationFailed', { reason: 'token expired' });
    expect(room.session.status()).toBe('destroyed');
  });

  test('a function token reaches the provider untouched', async () => {
    const token = (): string => 'renewed-jwt';
    let provider: FakeProvider | undefined;
    const room = await createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          token,
          identity: IDENTITY,
          bootstrap: { kind: 'create', document: collaborationDocx() },
        },
        (init) => {
          provider = syncedProvider(init);
          return provider;
        }
      )
    );
    expect(provider?.init.token).toBe(token);
    room.destroy();
  });

  test("the provider URL names this build's collaboration format, for the server to check", async () => {
    let provider: FakeProvider | undefined;
    const room = await createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: `${URL}/rooms/?tenant=a`,
          roomId: ROOM_ID,
          identity: IDENTITY,
          bootstrap: { kind: 'create', document: collaborationDocx() },
        },
        (init) => {
          provider = syncedProvider(init);
          return provider;
        }
      )
    );
    const sent = new globalThis.URL(provider!.init.url);
    expect(sent.searchParams.get(COLLABORATION_FORMAT_PARAMETER)).toBe(
      COLLABORATION_FORMAT_VERSION
    );
    expect(sent.searchParams.get('tenant')).toBe('a');
    expect(sent.pathname).toBe('/rooms');
    room.destroy();
  });

  test('create syncs with the server first, then seeds an empty room', async () => {
    let provider: FakeProvider | undefined;
    const room = await createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          token: 'server-token',
          identity: IDENTITY,
          bootstrap: { kind: 'create', document: collaborationDocx() },
        },
        (init) => {
          // Nothing is seeded before the server has answered.
          expect(Y.encodeStateAsUpdate(init.document).byteLength).toBeLessThan(10);
          provider = syncedProvider(init);
          return provider;
        }
      )
    );
    expect(provider?.init.name).toBe(ROOM_ID);
    expect(provider?.init.token).toBe('server-token');
    expect(room.document.byteLength).toBeGreaterThan(0);
    expect(room.session.documentId).toBe(ROOM_ID);
    room.destroy();
    room.destroy();
    expect(provider?.destroyCount).toBe(1);
    expect(room.ydoc.isDestroyed).toBe(true);
  });

  test('create-or-join skips the probe after the server sync, so an empty room opens fast', async () => {
    const started = Date.now();
    const room = await createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          identity: IDENTITY,
          bootstrap: { kind: 'create-or-join', document: collaborationDocx() },
        },
        (init) => syncedProvider(init)
      )
    );
    // Only the 1.5 s election remains; the 4 s probe found nothing a sync had not shown.
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(room.session.status()).toBe('ready');
    room.destroy();
  });

  test('create refuses a room that already holds a document instead of seeding it twice', async () => {
    const creator = await createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          identity: IDENTITY,
          bootstrap: { kind: 'create', document: collaborationDocx() },
        },
        (init) => syncedProvider(init)
      )
    );
    const existing = Y.encodeStateAsUpdate(creator.ydoc);
    let second: FakeProvider | undefined;
    await expect(
      createHocuspocusCollaboration(
        optionsWithFactory(
          {
            url: URL,
            roomId: ROOM_ID,
            identity: IDENTITY,
            bootstrap: { kind: 'create', document: collaborationDocx() },
          },
          (init) => {
            second = syncedProvider(init, existing);
            return second;
          }
        )
      )
    ).rejects.toMatchObject({ code: 'already-initialized' });
    expect(second?.destroyCount).toBe(1);
    creator.destroy();
  });

  test('an upgrade retry waits for slow socket shutdown and cancels on destroy', async () => {
    let provider!: FakeProvider;
    let reconnects = 0;
    let closing!: () => void;
    let closed = new Promise<void>((resolve) => {
      closing = resolve;
    });
    const room = await createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          identity: IDENTITY,
          bootstrap: { kind: 'create', document: collaborationDocx() },
        },
        (init) =>
          Object.assign((provider = syncedProvider(init)), {
            disconnect() {
              closing();
            },
            connect() {
              reconnects++;
            },
          })
      )
    );
    try {
      provider.emit('authenticationFailed', { reason: 'room-upgrade-pending' });
      await closed;
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(reconnects).toBe(0);
      provider.emit('status', { status: 'disconnected' });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(reconnects).toBe(1);
      closed = new Promise<void>((resolve) => {
        closing = resolve;
      });
      provider.emit('authenticationFailed', { reason: 'room-upgrade-pending' });
      await closed;
      room.destroy();
      provider.emit('status', { status: 'disconnected' });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(reconnects).toBe(1);
    } finally {
      room.destroy();
    }
  });

  test('a drain needs an explicit acknowledgement of all edits on the same connection', async () => {
    const messages: string[] = [];
    let provider!: FakeProvider & { hasUnsyncedChanges: boolean | undefined };
    const room = await createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          identity: IDENTITY,
          bootstrap: { kind: 'create', document: collaborationDocx() },
        },
        (init) =>
          (provider = Object.assign(syncedProvider(init), {
            hasUnsyncedChanges: undefined as boolean | undefined,
            sendStateless(payload: string) {
              messages.push(payload);
            },
          }))
      )
    );
    const request = (id: string) =>
      provider.emit('stateless', {
        payload: JSON.stringify({ type: 'docx-room-drain', id }),
      });
    try {
      request('first');
      expect(messages).toEqual([]);
      provider.hasUnsyncedChanges = true;
      provider.emit('unsyncedChanges', { number: 1 });
      provider.emit('synced', { state: true });
      expect(messages).toEqual([]);
      provider.hasUnsyncedChanges = false;
      provider.emit('unsyncedChanges', { number: 0 });
      provider.emit('unsyncedChanges', { number: 0 });
      expect(messages.map((message) => JSON.parse(message))).toEqual([
        { type: 'docx-room-drained', id: 'first' },
      ]);
      expect(room.session.statusSnapshot().reason?.code).toBe('room-upgrade-pending');

      provider.isSynced = false;
      request('second');
      expect(messages).toHaveLength(1);
      provider.isSynced = true;
      provider.emit('synced', { state: true });
      expect(JSON.parse(messages[1]!)).toEqual({ type: 'docx-room-drained', id: 'second' });
      for (const event of ['close', 'status']) {
        provider.hasUnsyncedChanges = true;
        request(event);
        provider.emit(event, { status: 'disconnected' });
        expect(provider.listeners.get('unsyncedChanges')?.size).toBe(0);
        provider.emit('status', { status: 'connected' });
        provider.hasUnsyncedChanges = false;
        provider.emit('synced', { state: true });
        provider.emit('unsyncedChanges', { number: 0 });
        expect(messages).toHaveLength(2);
        expect(room.session.status()).toBe('ready');
      }
    } finally {
      room.destroy();
    }
  });

  test('a server replacement pauses offline editing until the replacement syncs', async () => {
    let provider!: FakeProvider;
    const room = await createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          identity: IDENTITY,
          bootstrap: { kind: 'create', document: collaborationDocx() },
        },
        (init) => (provider = syncedProvider(init))
      )
    );
    try {
      provider.emit('stateless', {
        payload: JSON.stringify({ type: 'docx-room-drain', id: 'test' }),
      });
      provider.emit('synced', { state: true });
      expect(room.session.statusSnapshot().reason?.code).toBe('room-upgrade-pending');
      provider.emit('close', { event: { code: 4410, reason: 'room-upgrade-pending' } });
      provider.emit('status', { status: 'disconnected' });
      provider.emit('status', { status: 'connected' });
      expect(room.session.statusSnapshot().reason?.code).toBe('room-upgrade-pending');
      provider.emit('synced', { state: true });
      expect(room.session.status()).toBe('ready');
    } finally {
      room.destroy();
    }
  });

  test('status events map to transport status on the session', async () => {
    let provider: FakeProvider | undefined;
    const room = await createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          identity: IDENTITY,
          bootstrap: { kind: 'create', document: collaborationDocx() },
        },
        (init) => {
          provider = syncedProvider(init);
          return provider;
        }
      )
    );
    provider?.emit('status', { status: 'disconnected' });
    expect(room.session.status()).toBe('disconnected');
    expect(room.session.statusSnapshot().reason).toMatchObject({
      code: 'transport-disconnected',
      detail: 'websocket disconnected',
    });
    provider?.emit('status', { status: 'connected' });
    expect(room.session.status()).toBe('ready');
    room.destroy();
    // A destroyed room no longer listens: a late transport event must not resurrect it.
    provider?.emit('status', { status: 'connected' });
    expect(room.session.status()).toBe('destroyed');
  });

  test('join connects first, waits for the synced event, then reads the shared state', async () => {
    // Seed a room the way a creator would, and capture its shared state.
    const creator = await createHocuspocusCollaboration(
      optionsWithFactory(
        {
          url: URL,
          roomId: ROOM_ID,
          identity: IDENTITY,
          bootstrap: { kind: 'create', document: collaborationDocx() },
        },
        (init) => syncedProvider(init)
      )
    );
    const sharedState = Y.encodeStateAsUpdate(creator.ydoc);

    // The joining provider "syncs" asynchronously, after the factory returned: the
    // bounded wait must hold the join until the event fires.
    let joiner: FakeProvider | undefined;
    const room = await createHocuspocusCollaboration(
      optionsWithFactory(
        { url: URL, roomId: ROOM_ID, identity: IDENTITY, bootstrap: { kind: 'join' } },
        (init) => {
          joiner = new FakeProvider(init);
          setTimeout(() => {
            Y.applyUpdate(init.document, sharedState);
            joiner!.isSynced = true;
            joiner!.emit('synced', { state: true });
          }, 5);
          return joiner;
        }
      )
    );
    expect(room.session.documentId).toBe(ROOM_ID);
    expect(room.document.byteLength).toBeGreaterThan(0);
    room.destroy();
    creator.destroy();
  });

  test('a disconnect while the join reads the room reaches the session', async () => {
    const state = await createCollaborationState(collaborationDocx(), { documentId: ROOM_ID });
    let joiner: FakeProvider | undefined;
    const joining = createHocuspocusCollaboration(
      optionsWithFactory(
        { url: URL, roomId: ROOM_ID, identity: IDENTITY, bootstrap: { kind: 'join' } },
        (init) => {
          joiner = new FakeProvider(init);
          setTimeout(() => {
            Y.applyUpdate(init.document, state);
            joiner!.isSynced = true;
            joiner!.emit('synced', { state: true });
            // The join reads the room in later tasks; the socket drops before they run.
            joiner!.emit('status', { status: 'disconnected' });
          }, 5);
          return joiner;
        }
      )
    );
    const room = await joining;
    expect(room.session.status()).toBe('disconnected');
    joiner?.emit('status', { status: 'connected' });
    expect(room.session.status()).toBe('ready');
    room.destroy();
  });
});

describe('createHocuspocusCollaboration abort', () => {
  /** A provider whose server takes `delayMs` to load the room, then sends the seeded room. */
  async function slowProvider(delayMs: number) {
    const state = await createCollaborationState(collaborationDocx(), { documentId: ROOM_ID });
    const providers: FakeProvider[] = [];
    const factory = (init: FakeProviderInit): FakeProvider => {
      const provider = new FakeProvider(init);
      providers.push(provider);
      setTimeout(() => {
        Y.applyUpdate(init.document, state);
        provider.isSynced = true;
        provider.emit('synced', { state: true });
      }, delayMs);
      return provider;
    };
    return { factory, providers };
  }

  const bootstrap = (kind: 'join' | 'create-or-join', signal: AbortSignal) =>
    kind === 'join'
      ? ({ kind, signal } as const)
      : ({ kind, document: collaborationDocx(), signal } as const);

  for (const kind of ['join', 'create-or-join'] as const) {
    test(`an abort before the join starts rejects ${kind}`, async () => {
      const abort = new AbortController();
      abort.abort();
      const { factory, providers } = await slowProvider(0);
      await expect(
        createHocuspocusCollaboration(
          optionsWithFactory(
            {
              url: URL,
              roomId: ROOM_ID,
              identity: IDENTITY,
              bootstrap: bootstrap(kind, abort.signal),
            },
            factory
          )
        )
      ).rejects.toMatchObject({ code: 'initialization-aborted' });
      // No provider, so no connection: nothing reaches the server.
      expect(providers).toHaveLength(0);
    });

    test(`an abort while the server loads the room rejects ${kind} at once`, async () => {
      const abort = new AbortController();
      const { factory, providers } = await slowProvider(2_000);
      setTimeout(() => abort.abort(), 20);
      const started = performance.now();
      await expect(
        createHocuspocusCollaboration(
          optionsWithFactory(
            {
              url: URL,
              roomId: ROOM_ID,
              identity: IDENTITY,
              bootstrap: bootstrap(kind, abort.signal),
            },
            factory
          )
        )
      ).rejects.toMatchObject({ code: 'initialization-aborted' });
      expect(performance.now() - started).toBeLessThan(1_000);
      const [provider] = providers;
      expect(provider!.destroyCount).toBe(1);
      expect(provider!.listeners.get('synced')?.size ?? 0).toBe(0);
      expect(provider!.listeners.get('authenticationFailed')?.size ?? 0).toBe(0);
    });
  }
});
