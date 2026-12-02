/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An undo of a split joins the moved text back into the paragraph (w:p, CT_P, ECMA-376 Part 1
// §17.3.1.22) it came from. When a peer deleted that paragraph meanwhile, the undo keeps the
// paragraph the split created with the text it moved, so no text is lost. A paragraph the same
// step deleted itself is listed again by the undo, and its text goes back there.
import { afterEach, describe, expect, test } from 'bun:test';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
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

function texts(peer: Peer): string[] {
  const found: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found;
}

// Both client orders: the order decides which of two concurrent writes Yjs keeps.
for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    const harness = createPeerHarness(
      `undo-split-deleted-source-${order.alice}`,
      { offlineEditing: true },
      order
    );
    afterEach(() => harness.cleanup());

    test('a peer deletes the paragraph a split took text from, then the split is undone', async () => {
      const { alice, bob } = await harness.pair(document_('First part. Second part.', 'Next.'));
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 12 },
      ]);
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 0) }]);
      expect(alice.room.session.undo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(texts(alice)).toEqual(['Second part.', 'Next.']);
    });

    // One undo step splits the first paragraph and deletes the second; a peer then deletes the
    // first. The undo keeps the moved text and lists the second paragraph again.
    for (const [name, deleteSecond] of [
      [
        'deletes the second paragraph',
        (_alice: Peer, second: string): TreeDocOp[] => [
          { op: 'deleteText', paragraphId: second, start: 0, end: 10 },
          { op: 'deleteBlock', blockId: second },
        ],
      ],
      [
        'joins the second paragraph into the new one',
        (alice: Peer, second: string): TreeDocOp[] => [
          { op: 'joinParagraphs', firstId: harness.paragraphIdAt(alice, 1), secondId: second },
        ],
      ],
    ] as const) {
      test(`a step that splits and ${name}, after a peer deletes the split paragraph`, async () => {
        const { alice, bob } = await harness.pair(
          document_('First part. Second part.', 'Gone text.', 'Next.')
        );
        const second = harness.paragraphIdAt(alice, 1);
        harness.apply(alice, [
          { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 12 },
        ]);
        harness.apply(alice, deleteSecond(alice, second));
        harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 0) }]);
        expect(alice.room.session.undo()).toBe(true);
        harness.expectConverged(alice, bob);
        expect(texts(alice)).toEqual(['Second part.', 'Gone text.', 'Next.']);
      });
    }
  });
}
