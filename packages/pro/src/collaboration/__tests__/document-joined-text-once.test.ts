/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants join and split the same paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22)
// at the same time. Every character of their text (w:t, CT_Text, §17.3.3.31) that nobody
// deleted shows exactly once, for both, for a participant who joins later, and after a save.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { writeOoxmlPackage, type OoxmlPackage, type TreeDocOp } from '@docx-editor.dev/core/store';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { loadPackage } from './document-support.ts';

type Edit = readonly [
  'type' | 'join' | 'split' | 'delete' | 'undo' | 'redo',
  number,
  number?,
  (string | number)?,
];

let clock = 1_800_000_000_000;
/** Move past the undo capture window, so the next edit is its own undo step. */
function newUndoStep(): void {
  clock += 2_000;
  setSystemTime(new Date(clock));
}

const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

function texts(pkg: OoxmlPackage): string[] {
  const found: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  setSystemTime();
});

for (const [order, ids] of [
  ['the first participant has the lower ID', { alice: 10, bob: 20, carol: 30 }],
  ['the first participant has the higher ID', { alice: 20, bob: 10, carol: 30 }],
] as const) {
  describe(order, () => {
    async function start(body: readonly string[], oneUndoStep = false) {
      const harness = createPeerHarness('joined-text-once', { offlineEditing: true }, ids);
      cleanups.push(harness.cleanup);
      const peers = await harness.pair(zipDocument(`${body.map(paragraph).join('')}<w:sectPr/>`));
      const edit = (peer: Peer, [kind, index, at = 0, value]: Edit): void => {
        if (kind === 'undo' || kind === 'redo') {
          expect(peer.room.session[kind]()).toBe(true);
          return;
        }
        if (!oneUndoStep) newUndoStep();
        const paragraphId = harness.paragraphIdAt(peer, index);
        const ops: Record<Exclude<Edit[0], 'undo' | 'redo'>, () => TreeDocOp> = {
          type: () => ({ op: 'insertText', paragraphId, offset: at, text: String(value) }),
          split: () => ({ op: 'splitParagraph', paragraphId, offset: at }),
          delete: () => ({ op: 'deleteText', paragraphId, start: at, end: Number(value) }),
          join: () => ({
            op: 'joinParagraphs',
            firstId: harness.paragraphIdAt(peer, index - 1),
            secondId: paragraphId,
          }),
        };
        harness.apply(peer, [ops[kind]()]);
      };
      const meanwhile = (alice: readonly Edit[], bob: readonly Edit[]): void => {
        peers.pause();
        for (const step of alice) edit(peers.alice, step);
        for (const step of bob) edit(peers.bob, step);
        peers.resume();
      };
      const expectAll = async (expected: readonly string[]): Promise<void> => {
        const carol = await harness.join(peers.alice, 'carol');
        for (const peer of [peers.alice, peers.bob, carol]) {
          const pkg = harness.packageOf(peer);
          expect(texts(pkg)).toEqual([...expected]);
          expect(texts(loadPackage(writeOoxmlPackage(pkg)))).toEqual([...expected]);
        }
      };
      const read = (peer: Peer): string => texts(harness.packageOf(peer)).join('|');
      return { ...peers, edit, meanwhile, expectAll, read };
    }

    test('typing in a paragraph that a peer joined and its author split shows once', async () => {
      const room = await start(['One', 'Two', 'Three']);
      room.meanwhile(
        [['join', 1]],
        [
          ['type', 1, 0, 'v'],
          ['split', 1, 1],
        ]
      );
      room.edit(room.bob, ['type', 1, 0, 'z']);
      await room.expectAll(['One', 'zvTwo', 'Three']);
    });

    const cases: { name: string; alice: Edit[]; bob: Edit[]; expected: string[] }[] = [
      {
        name: 'the rest of a joined paragraph whose start a peer deleted',
        alice: [['join', 2]],
        bob: [
          ['delete', 2, 0, 3],
          ['join', 1],
        ],
        expected: ['abcdefghl'],
      },
      {
        name: 'the text behind typing in a paragraph that a peer joined further up',
        alice: [
          ['join', 2],
          ['type', 1, 5, 'X'],
        ],
        bob: [['join', 1]],
        expected: ['abcdefghiXjkl'],
      },
      {
        name: 'the rest of a joined paragraph when its author deletes inside it',
        alice: [
          ['join', 2],
          ['delete', 1, 5, 6],
        ],
        bob: [['join', 1]],
        expected: ['abcdefghikl'],
      },
      {
        name: 'text joined to a paragraph that a peer joined further up',
        alice: [['join', 2]],
        bob: [['join', 1]],
        expected: ['abcdefghijkl'],
      },
    ];
    for (const { name, alice, bob, expected } of cases) {
      test(`shows ${name}`, async () => {
        const room = await start(['abcd', 'efgh', 'ijkl']);
        room.meanwhile(alice, bob);
        await room.expectAll(expected);
      });
    }

    test('text typed before a joined paragraph keeps its place after a later split', async () => {
      const room = await start(['One', 'Two', 'Three']);
      room.meanwhile([['join', 1]], [['type', 1, 0, 'v']]);
      await room.expectAll(['OnevTwo', 'Three']);
      room.meanwhile([['split', 0, 2]], [['type', 0, 7, 'z']]);
      await room.expectAll(['On', 'evTwoz', 'Three']);
    });

    for (const synced of [true, false]) {
      const when = synced ? 'after' : 'before';
      const joinTwice: Edit[] = [
        ['join', 3],
        ['join', 1],
      ];

      test(`undo and redo of a join ${when} a sync keep all joined text in order`, async () => {
        const room = await start(['abcd', 'efgh', 'ijkl', 'mnop']);
        room.edit(room.bob, ['type', 2, 2, 'A']);
        room.edit(room.bob, ['split', 1, 1]);
        room.meanwhile(
          joinTwice,
          synced
            ? [['join', 1]]
            : [
                ['join', 1],
                ['undo', 0],
              ]
        );
        if (synced) room.edit(room.bob, ['undo', 0]);
        await room.expectAll(['abcde', 'fghijAkl', 'mnop']);
        room.edit(room.bob, ['redo', 0]);
        for (const peer of [room.alice, room.bob]) {
          expect(room.read(peer).replaceAll('|', '')).toBe('abcdefghijAklmnop');
        }
      });

      test(`undo of a split and a join in one step ${when} a sync keeps the order`, async () => {
        const room = await start(['abcd', 'efgh', 'ijkl', 'mnop'], true);
        room.edit(room.bob, ['type', 2, 2, 'A']);
        room.edit(room.bob, ['split', 1, 1]);
        room.meanwhile(
          joinTwice,
          synced
            ? [['join', 1]]
            : [
                ['join', 1],
                ['undo', 0],
              ]
        );
        if (synced) room.edit(room.bob, ['undo', 0]);
        for (const peer of [room.alice, room.bob]) {
          expect(room.read(peer)).toMatch(/^abcde.*ijkl\|mnop$/);
        }
      });
    }

    test('a paragraph deleted after a join does not come back', async () => {
      const room = await start(['abcd', 'efgh', 'ijkl']);
      room.meanwhile(
        [['join', 2]],
        [
          ['delete', 1, 0, 4],
          ['delete', 2, 0, 4],
          ['join', 1],
        ]
      );
      await room.expectAll(['abcd']);
    });
  });
}
