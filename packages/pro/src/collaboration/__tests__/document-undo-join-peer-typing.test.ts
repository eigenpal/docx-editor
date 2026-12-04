/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A participant undoes a paragraph join (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) while another
// participant types at the end of the joined text. The typing follows the text it was typed
// after back into the restored paragraph.
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const document_ = (...texts: string[]) =>
  zipDocument(
    texts.map((text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`).join('') +
      '<w:sectPr/>'
  );

let now = 1_800_000_000_000;
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

function texts(peer: Peer): string[] {
  const found: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found;
}

for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    const harness = createPeerHarness(
      `undo-join-peer-typing-${order.alice}`,
      { offlineEditing: true },
      order
    );
    afterEach(() => {
      harness.cleanup();
      setSystemTime();
    });

    test('typing during the undo stays with the restored paragraph', async () => {
      const { alice, bob, pause, resume } = await harness.pair(document_('Alpha', 'Bravo'));
      later();
      pause();
      harness.apply(alice, [
        {
          op: 'joinParagraphs',
          firstId: harness.paragraphIdAt(alice, 0),
          secondId: harness.paragraphIdAt(alice, 1),
        },
      ]);
      harness.apply(bob, [
        { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 1), offset: 5, text: 'X' },
      ]);
      resume();
      expect(texts(alice)).toEqual(['AlphaBravoX']);
      later();
      pause();
      expect(alice.room.session.undo()).toBe(true);
      harness.apply(bob, [
        { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 0), offset: 11, text: 'Y' },
      ]);
      resume();
      harness.expectConverged(alice, bob);
      expect(texts(alice)).toEqual(['Alpha', 'BravoXY']);
      expect(texts(bob)).toEqual(['Alpha', 'BravoXY']);
      later();
      expect(alice.room.session.redo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(texts(bob)).toEqual(['AlphaBravoXY']);
      later();
      expect(alice.room.session.undo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(texts(bob)).toEqual(['Alpha', 'BravoXY']);
    });

    test('typing after the joined text stays when a participant deletes that text', async () => {
      const { alice, bob, pause, resume } = await harness.pair(document_('Alpha', 'Bravo'));
      later();
      pause();
      harness.apply(alice, [
        {
          op: 'joinParagraphs',
          firstId: harness.paragraphIdAt(alice, 0),
          secondId: harness.paragraphIdAt(alice, 1),
        },
      ]);
      harness.apply(bob, [
        { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 1), offset: 5, text: 'X' },
      ]);
      resume();
      later();
      harness.apply(bob, [
        { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 0), offset: 11, text: 'Y' },
      ]);
      later();
      harness.apply(alice, [
        { op: 'deleteText', paragraphId: harness.paragraphIdAt(alice, 0), start: 5, end: 10 },
      ]);
      harness.expectConverged(alice, bob);
      expect(texts(bob)).toEqual(['AlphaXY']);
    });
  });
}
