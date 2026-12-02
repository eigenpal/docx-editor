/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An undo of a split joins the moved text back into the paragraph (w:p, CT_P, ECMA-376 Part 1
// §17.3.1.22) it came from. When a peer deleted that paragraph meanwhile, the undo keeps the
// paragraph the split created with the text it moved, so no text is lost. A paragraph the same
// step deleted itself is listed again by the undo, and its text goes back there.
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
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

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

function random(seed: number): (limit: number) => number {
  let state = seed >>> 0 || 1;
  return (limit) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
}

/** The characters of all paragraphs, sorted: what no rejoin may add or lose. */
const lettersOf = (lines: readonly string[]) => [...lines.join('')].sort().join('');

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
    afterEach(() => {
      harness.cleanup();
      setSystemTime();
    });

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

    // Each split is its own undo step, and the second splits the paragraph the first created.
    // The text the second split moved is a copy of a copy.
    const chained = async () => {
      const pair = await harness.pair(document_('First part. Second part.', 'Next.'));
      const { alice } = pair;
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 12 },
      ]);
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 1), offset: 7 },
      ]);
      return pair;
    };

    test('chained splits, then a peer deletes both split paragraphs', async () => {
      const { alice, bob } = await chained();
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 0) }]);
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 0) }]);
      expect(texts(alice)).toEqual(['part.', 'Next.']);
      expect(alice.room.session.undo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(texts(alice)).toEqual(['part.', 'Next.']);
    });

    test('chained splits, then a peer deletes the paragraph the second split took text from', async () => {
      const { alice, bob } = await chained();
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 1) }]);
      expect(alice.room.session.undo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(texts(alice)).toEqual(['First part. ', 'part.', 'Next.']);
    });

    // Seeded chains of two or three splits, each its own step, and a peer's deletion of one or
    // two paragraphs. Each undo rejoins text: it keeps every character the peer left.
    for (let seed = 1; seed <= 100; seed += 1) {
      test(`seeded chained splits and peer deletions, seed ${seed}`, async () => {
        const next = random(seed * 2654435761);
        const word = (length: number) => Array.from({ length }, () => 'ab. '[next(4)]).join('');
        const { alice, bob } = await harness.pair(document_(word(6 + next(8)), word(3 + next(5))));
        const splits = 2 + next(2);
        for (let index = 0; index < splits; index += 1) {
          const lines = texts(alice);
          const paragraph = next(lines.length);
          later();
          harness.apply(alice, [
            {
              op: 'splitParagraph',
              paragraphId: harness.paragraphIdAt(alice, paragraph),
              offset: next(lines[paragraph]!.length + 1),
            },
          ]);
        }
        for (let count = 1 + next(2); count > 0; count -= 1) {
          const lines = texts(bob);
          if (lines.length < 2) break;
          harness.apply(bob, [
            { op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, next(lines.length)) },
          ]);
        }
        harness.expectConverged(alice, bob);
        const left = lettersOf(texts(alice));
        for (let index = 0; index < splits; index += 1) {
          alice.room.session.undo();
          harness.expectConverged(alice, bob);
          expect([seed, index, lettersOf(texts(alice))]).toEqual([seed, index, left]);
        }
      });
    }
  });
}
