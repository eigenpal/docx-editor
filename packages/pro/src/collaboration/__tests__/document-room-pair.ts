/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants in one room, for checks that mount an editor for each of them.
//
// Keep file reads out of this module and its imports. `check:reads --watch` cannot know which
// file such a module reads, so each check that loads it would run again after every save.
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocumentCollaboration } from '../document-session.ts';

/** The first client creates the room from `document`, and the second joins it. */
export async function openRoomPair(document: Uint8Array, clientIds: readonly [number, number]) {
  const documentId = 'room-pair';
  const enter = async (
    ydoc: Y.Doc,
    name: string,
    bootstrap: Parameters<typeof createDocumentCollaboration>[0]['bootstrap']
  ) => {
    const awareness = new Awareness(ydoc);
    const identity = { actorId: name, name };
    const room = await createDocumentCollaboration({
      ydoc,
      awareness,
      documentId,
      identity,
      bootstrap,
    });
    return { room, awareness };
  };
  // Yjs orders concurrent inserts at one place by client ID, so a check can try both orders.
  const docs = clientIds.map((clientID) => Object.assign(new Y.Doc(), { clientID }));
  const [left, right] = docs as [Y.Doc, Y.Doc];
  const first = await enter(left, 'ada', { kind: 'create', document });
  Y.applyUpdate(right, Y.encodeStateAsUpdate(left), 'relay');
  const second = await enter(right, 'ben', { kind: 'join', timeoutMs: 5_000 });
  const relay = (to: Y.Doc) => (update: Uint8Array, origin: unknown) => {
    if (origin !== 'relay') Y.applyUpdate(to, update, 'relay');
  };
  left.on('update', relay(right));
  right.on('update', relay(left));
  const people = [first, second];
  return {
    rooms: people.map(({ room }) => room),
    close() {
      for (const { room, awareness } of people) {
        room.destroy();
        awareness.destroy();
      }
      for (const ydoc of docs) ydoc.destroy();
    },
  };
}
