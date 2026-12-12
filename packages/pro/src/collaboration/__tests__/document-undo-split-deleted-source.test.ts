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

    // One step splits the paragraph and then the paragraph that split created. The second
    // split moves copies the first one wrote, which no undo puts back, so the undo keeps both
    // paragraphs the step created.
    test('two splits in one step, then a peer deletes the split paragraph', async () => {
      const { alice, bob } = await harness.pair(document_('First part. Second part.', 'Next.'));
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 12 },
      ]);
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 1), offset: 7 },
      ]);
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 0) }]);
      for (const step of ['undo', 'redo', 'undo'] as const) {
        expect(step === 'undo' ? alice.room.session.undo() : alice.room.session.redo()).toBe(true);
        harness.expectConverged(alice, bob);
        expect(texts(alice)).toEqual(['Second ', 'part.', 'Next.']);
      }
    });

    // The same step while the peer deletes the split paragraph at the same time: the peer saw
    // all of its text, so the copies show nothing, and the undo keeps no empty paragraph.
    test('two splits in one step while a peer deletes the split paragraph', async () => {
      const pair = await harness.pair(document_('First part. Second part.', 'Next.'));
      const { alice, bob } = pair;
      later();
      pair.pause();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 12 },
      ]);
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 1), offset: 7 },
      ]);
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 0) }]);
      pair.resume();
      expect(alice.room.session.undo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(texts(alice)).toEqual(['Next.']);
    });

    // One step splits the paragraph and deletes text from the new one; a peer then joins the
    // split paragraph into the one before it. The undo joins all the text back after the
    // text the join copied, and keeps no part of the new paragraph.
    test('a split and a deletion in one step, then a peer joins the split paragraph away', async () => {
      const { alice, bob } = await harness.pair(document_('abc', 'ghijkl', 'Z'));
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 1), offset: 1 },
      ]);
      harness.apply(alice, [
        { op: 'deleteText', paragraphId: harness.paragraphIdAt(alice, 2), start: 1, end: 4 },
      ]);
      expect(texts(alice)).toEqual(['abc', 'g', 'hl', 'Z']);
      harness.apply(bob, [
        {
          op: 'joinParagraphs',
          firstId: harness.paragraphIdAt(bob, 0),
          secondId: harness.paragraphIdAt(bob, 1),
        },
      ]);
      expect(alice.room.session.undo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(texts(alice)).toEqual(['abcghijkl', 'Z']);
    });

    // A step splits a paragraph an earlier step created, and a peer deletes the paragraph the
    // split emptied. The text is first typed in a listed paragraph, which shows it again, so
    // each undo restores the document exactly and keeps no extra paragraph.
    test('a split of a paragraph an earlier step created, after a peer deletes the emptied one', async () => {
      const { alice, bob } = await harness.pair(document_('..', 'aabbbb.a', 'Z.'));
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 1), offset: 5 },
      ]);
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 2), offset: 0 },
      ]);
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 0 },
      ]);
      expect(texts(alice)).toEqual(['', '..', 'aabbb', '', 'b.a', 'Z.']);
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 3) }]);
      expect(alice.room.session.undo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(texts(alice)).toEqual(['..', 'aabbbb.a', 'Z.']);
      for (const step of ['undo', 'redo', 'undo'] as const) {
        expect(step === 'undo' ? alice.room.session.undo() : alice.room.session.redo()).toBe(true);
        harness.expectConverged(alice, bob);
        expect(lettersOf(texts(alice))).toBe(lettersOf(['..', 'aabbbb.a', 'Z.']));
        if (step === 'undo') expect(texts(alice)).toEqual(['..', 'aabbbb.a', 'Z.']);
      }
      const carol = await harness.join(bob, 'carol');
      expect(texts(carol)).toEqual(['..', 'aabbbb.a', 'Z.']);
    });

    // Seeded chains of two or three splits, each its own step or, in odd seeds of the second
    // hundred, all in one step, and a peer's deletion of one or two paragraphs. Each undo
    // rejoins text: it keeps every character the peer left.
    for (let seed = 1; seed <= 200; seed += 1) {
      const oneStep = seed > 100 && seed % 2 === 1;
      test(`seeded chained splits${oneStep ? ' in one step' : ''} and peer deletions, seed ${seed}`, async () => {
        const next = random(seed * 2654435761);
        const word = (length: number) => Array.from({ length }, () => 'ab. '[next(4)]).join('');
        const { alice, bob } = await harness.pair(document_(word(6 + next(8)), word(3 + next(5))));
        const splits = 2 + next(2);
        for (let index = 0; index < splits; index += 1) {
          const lines = texts(alice);
          const paragraph = next(lines.length);
          if (!oneStep || index === 0) later();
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
        for (let index = 0; index < (oneStep ? 1 : splits); index += 1) {
          alice.room.session.undo();
          harness.expectConverged(alice, bob);
          expect([seed, index, lettersOf(texts(alice))]).toEqual([seed, index, left]);
        }
      });
    }
  });
}
