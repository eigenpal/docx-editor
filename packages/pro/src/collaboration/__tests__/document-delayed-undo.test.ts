/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Enter adds a paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22). Undo removes
// that paragraph from its parent and records where its remaining text belongs.
// A compact room publishes the undo in one update. A reconnect can also
// send its deletion set separately before or after the repair records.
import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { packageSchemaOf } from '../document/schema.ts';
import { NODE_UNDONE_INTO_FIELD } from '../document/undo-unlisted-text.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { collectKind, nodeText } from './document-support.ts';

// w:r (CT_R, §17.3.2.25) holds literal text in w:t (CT_Text, §17.3.3.31).
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

for (const aliceId of [1, 2]) {
  for (const delivery of ['forward', 'reverse']) {
    for (const online of [true, false]) {
      const timing = online ? 'before undo' : 'while offline';
      test(`split undo preserves text typed ${timing} (${delivery} delivery, Alice ${aliceId})`, async () => {
        const room = createPeerHarness(
          'delayed-undo',
          { offlineEditing: true },
          {
            alice: aliceId,
            bob: 3 - aliceId,
          }
        );
        const lines = (peer: Peer) => collectKind(room.packageOf(peer), 'paragraph').map(nodeText);
        try {
          const { alice, bob, pause, resume } = await room.pair(
            zipDocument(paragraph('AB') + paragraph('CD'))
          );
          room.apply(bob, [
            {
              op: 'splitParagraph',
              paragraphId: room.paragraphIdAt(bob, 0),
              offset: 2,
            },
          ]);
          expect(lines(alice)).toEqual(['AB', '', 'CD']);
          if (!online) pause();
          room.apply(alice, [
            {
              op: 'insertText',
              paragraphId: room.paragraphIdAt(alice, 1),
              offset: 0,
              text: 'xy',
            },
          ]);
          expect(lines(alice)).toEqual(['AB', 'xy', 'CD']);
          if (online) pause();
          expect(lines(bob)).toEqual(['AB', online ? 'xy' : '', 'CD']);

          const updates: Uint8Array[] = [];
          const hold = (update: Uint8Array) => {
            updates.push(update);
          };
          bob.ydoc.on('update', hold);
          try {
            expect(bob.room.session.undo()).toBe(true);
          } finally {
            bob.ydoc.off('update', hold);
          }
          expect(updates).toHaveLength(1);
          const deletions = Y.encodeStateAsUpdate(bob.ydoc, Y.encodeStateVector(bob.ydoc));
          expect(Y.decodeUpdate(deletions).ds.clients.size).toBeGreaterThan(0);
          updates.push(deletions);
          if (delivery === 'reverse') updates.reverse();
          for (const update of updates) Y.applyUpdate(alice.ydoc, update, 'relay');
          // Check the live editor before a duplicate delivery or another edit can refresh it.
          expect(lines(alice)).toEqual(['ABxy', 'CD']);
          resume();
          const fresh = await room.joinDetached(alice, 'fresh');
          for (const peer of [bob, fresh]) {
            expect(lines(peer)).toEqual(['ABxy', 'CD']);
            room.expectConverged(alice, peer);
          }
          expect(bob.room.session.redo()).toBe(true);
          expect(lines(alice)).toEqual(['AB', 'xy', 'CD']);
          room.expectConverged(alice, bob);
          expect(bob.room.session.undo()).toBe(true);
          expect(lines(alice)).toEqual(['ABxy', 'CD']);
          room.apply(alice, [
            {
              op: 'insertText',
              paragraphId: room.paragraphIdAt(alice, 0),
              offset: 3,
              text: '!',
            },
          ]);
          expect(lines(bob)).toEqual(['ABx!y', 'CD']);
          room.expectConverged(alice, bob);
        } finally {
          room.cleanup();
        }
      });
    }
  }
}

// PB-19. Simulate a placement update on its own, with no change to either text field.
test('moving only the undo target refreshes both paragraphs', async () => {
  const room = createPeerHarness('move-target');
  const lines = (peer: Peer) => collectKind(room.packageOf(peer), 'paragraph').map(nodeText);
  try {
    const { alice, bob, pause, resume } = await room.pair(
      zipDocument(paragraph('A') + paragraph('B'))
    );
    const left = room.paragraphIdAt(bob, 0);
    const right = room.paragraphIdAt(bob, 1);
    room.apply(bob, [{ op: 'splitParagraph', paragraphId: left, offset: 1 }]);
    const middle = room.paragraphIdAt(bob, 1);
    room.apply(alice, [
      { op: 'insertText', paragraphId: room.paragraphIdAt(alice, 1), offset: 0, text: 'X' },
    ]);
    expect(bob.room.session.undo()).toBe(true);
    const record = packageSchemaOf(bob.ydoc).nodes.get(middle);
    if (!record) throw new Error('Missing paragraph after undo');
    expect(record.get(NODE_UNDONE_INTO_FIELD)).toBe(left);
    const check = async (expected: string[]) => {
      expect(lines(alice)).toEqual(expected);
      expect(lines(bob)).toEqual(expected);
      const fresh = await room.joinDetached(bob, 'fresh');
      expect(lines(fresh)).toEqual(expected);
      room.expectConverged(alice, bob);
      room.expectConverged(alice, fresh);
      room.leave(fresh);
    };
    await check(['AX', 'B']);
    // Use a separate history for this record. No editor command moves just the destination.
    const history = new Y.UndoManager(record);
    try {
      record.set(NODE_UNDONE_INTO_FIELD, '^' + right);
      await check(['A', 'XB']);
      expect(history.undo()).not.toBeNull();
      await check(['AX', 'B']);
      pause();
      expect(history.redo()).not.toBeNull();
      expect(lines(alice)).toEqual(['AX', 'B']);
      resume();
      await check(['A', 'XB']);
    } finally {
      history.destroy();
    }
  } finally {
    room.cleanup();
  }
});
