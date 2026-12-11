/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A join of two paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) moves the text of the
// second into the first. Bob types after the joined text and deletes the joined character
// that the typing came after. Alice undoes the join: the joined text goes back to its own
// paragraph, and Bob's typing shows there too, while the paragraph Bob typed it in is live.
//
// Then, apart, Alice deletes the paragraph Bob typed in, and Bob types in the paragraph that
// shows his typing. Alice's deletion took the typing out of her view, so it must not show
// again once the replicas reconnect.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

// Both client orders: the order decides which of two concurrent writes Yjs keeps.
for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    const harness = createPeerHarness(
      `removed-source-of-typing-${order.alice}`,
      { offlineEditing: true },
      order
    );
    afterEach(() => {
      harness.cleanup();
      setSystemTime();
    });

    const texts = (peer: Peer): string[] => {
      const found: string[] = [];
      walk(peer.store.bodyStore().part.root, (node) => {
        if (node.kind === 'paragraph') found.push(nodeText(node));
      });
      return found;
    };

    test('deleting the paragraph that typing came from keeps it deleted beside a concurrent edit', async () => {
      const { alice, bob, pause, resume } = await harness.pair(
        zipDocument(`${p('Alpha')}${p('Inside')}${p('Omega')}<w:sectPr/>`)
      );
      later();
      harness.apply(alice, [
        {
          op: 'joinParagraphs',
          firstId: harness.paragraphIdAt(alice, 0),
          secondId: harness.paragraphIdAt(alice, 1),
        },
      ]);
      expect(texts(bob)).toEqual(['AlphaInside', 'Omega']);
      later();
      const joined = harness.paragraphIdAt(bob, 0);
      harness.apply(bob, [{ op: 'insertText', paragraphId: joined, offset: 11, text: '!' }]);
      later();
      harness.apply(bob, [{ op: 'deleteText', paragraphId: joined, start: 10, end: 11 }]);
      expect(texts(alice)).toEqual(['AlphaInsid!', 'Omega']);
      later();
      expect(alice.room.session.undo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(texts(bob)).toEqual(['Alpha', 'Insid!', 'Omega']);

      later();
      pause();
      harness.apply(alice, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(alice, 0) }]);
      expect(texts(alice)).toEqual(['Insid', 'Omega']);
      harness.apply(bob, [
        { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 1), offset: 0, text: 'X' },
      ]);
      expect(texts(bob)).toEqual(['Alpha', 'XInsid!', 'Omega']);
      resume();
      harness.expectConverged(alice, bob);
      expect(texts(alice)).toEqual(['XInsid', 'Omega']);
    });
  });
}
