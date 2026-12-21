/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type * as Y from 'yjs';
import type {
  CollaborationServerInstance,
  CollaborationServerStore,
} from './collaboration-server-types.ts';

type Save = (room: CollaborationServerStore, final: boolean) => Promise<void>;

/** The part of a configured Hocuspocus server that orders its hooks. */
type Host = CollaborationServerInstance & {
  configuration?: { extensions: unknown[] };
  unloadingDocuments?: ReadonlyMap<string, Promise<void>>;
};

/**
 * The format and generation checks must run first. Unload must save last.
 * A participant can connect, send a pending deletion, and leave while a host
 * hook waits. Hocuspocus can then finish the original unload without any store.
 */
export function lastRoomStore(save: Save) {
  const last = {
    extensionName: 'docx-editor-collaboration-save',
    priority: Number.MIN_SAFE_INTEGER,
    beforeUnloadDocument: (room: CollaborationServerStore) => save(room, true),
  };
  function configure(host: Host | null) {
    const config = host?.configuration;
    if (!Array.isArray(config?.extensions) || config.extensions.at(-1) === last) return;
    // Leave the application's array intact when it reuses a configuration.
    config.extensions = [...config.extensions.filter((extension) => extension !== last), last];
  }
  return {
    configure,
    async unload(room: CollaborationServerStore & { instance?: Host }) {
      // A host can also call the hook directly, without a Hocuspocus chain.
      const host = room.instance;
      if (host?.unloadingDocuments?.has(room.documentName) && host.configuration) {
        if (host.configuration.extensions.at(-1) === last) return;
        // Hocuspocus already selected this unload's hooks. Reordering them now
        // protects the next attempt only. Reject this one to keep the room live.
        configure(host);
        throw new Error('Room unload hooks changed. Retry the unload before stopping the server.');
      }
      await save(room, true);
    },
  };
}

interface Request {
  room: CollaborationServerStore;
  started: boolean;
  final: boolean;
  store: boolean;
  done: Promise<void>;
}

/**
 * Hocuspocus can start a store while the last unload still awaits storage.
 * Keep one running and one requested save per document. Do not capture a snapshot
 * or its replacement condition until the preceding write and its bookkeeping finish.
 */
export function orderedRoomStores(
  save: Save,
  needsUnload: (room: CollaborationServerStore) => boolean
) {
  const tail = new WeakMap<Y.Doc, Request>();

  async function run(request: Request) {
    request.started = true;
    const { room, final } = request;
    const { document } = room;
    try {
      if (!request.store && !needsUnload(room)) return;
      if (!final) return await save(room, false);

      // A reconnect can deliver another pending insertion or deletion and leave
      // without any change event. Even the Yjs state vector can stay unchanged.
      let changed = false;
      const mark = () => {
        changed = true;
      };
      document.on('afterTransaction', mark);
      try {
        do {
          changed = false;
          await save(room, true);
        } while (changed && tail.get(document) === request);
      } finally {
        document.off('afterTransaction', mark);
      }
    } finally {
      if (tail.get(document) === request) tail.delete(document);
    }
  }

  function enqueue(room: CollaborationServerStore, final: boolean) {
    const { document } = room;
    const prior = tail.get(document);
    if (prior && !prior.started) {
      prior.room = room;
      prior.final ||= final;
      prior.store ||= !final;
      return prior.done;
    }
    // Retain the unload obligation through a concurrent store. Storage errors
    // reach their own caller. They must not prevent the next attempt.
    const start = () => run(request);
    const request: Request = {
      room,
      started: false,
      final: final || !!prior?.final,
      // An earlier store may clear every dirty flag after an edit arrives.
      // Recheck the live document even when the only next hook is an unload.
      store: !final || prior !== undefined,
      done: prior ? prior.done.then(start, start) : Promise.resolve().then(start),
    };
    tail.set(document, request);
    return request.done;
  }

  return async (room: CollaborationServerStore, final = false) => {
    await enqueue(room, final);
    if (final) {
      // Unload must also wait if it shared a queued store and a later one arrived.
      let next;
      while ((next = tail.get(room.document))) await next.done;
    }
  };
}
