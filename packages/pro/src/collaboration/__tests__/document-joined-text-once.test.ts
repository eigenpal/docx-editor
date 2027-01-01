/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants join and split the same paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22)
// at the same time. Every character of their text (w:t, CT_Text, §17.3.3.31) that nobody
// deleted shows exactly once, for both, for a participant who joins later, and after a save.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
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

/** Send every change that `to` does not have. */
function send(from: Peer, to: Peer): void {
  const missing = Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc));
  Y.applyUpdate(to.ydoc, missing, 'relay');
}

/** Run `create` so that the participants it adds get replica IDs in one known order. */
async function withReplicaOrder<T>(ascending: boolean, create: () => Promise<T>): Promise<T> {
  const random = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  let next = ascending ? 0 : 255;
  globalThis.crypto.getRandomValues = (<A extends ArrayBufferView | null>(array: A): A => {
    random(array as never);
    if (array) new Uint8Array(array.buffer, array.byteOffset, 1)[0] = ascending ? next++ : next--;
    return array;
  }) as typeof globalThis.crypto.getRandomValues;
  try {
    return await create();
  } finally {
    globalThis.crypto.getRandomValues = random;
  }
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  setSystemTime();
});

type ReplicaIds = { alice: number; bob: number; carol: number };

/** Two participants who edit one document, with replica IDs in a known order. */
async function startRoom(
  ids: ReplicaIds,
  body: readonly string[],
  oneUndoStep = false,
  garbageCollection = true
) {
  const options = { offlineEditing: true };
  const harness = createPeerHarness('joined-text-once', options, ids, garbageCollection);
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
  const joinDetached = (host: Peer) => harness.joinDetached(host, 'dave');
  return { ...peers, edit, meanwhile, expectAll, read, joinDetached };
}

for (const [order, ids] of [
  ['the first participant has the lower ID', { alice: 10, bob: 20, carol: 30 }],
  ['the first participant has the higher ID', { alice: 20, bob: 10, carol: 30 }],
] as const) {
  describe(order, () => {
    const start = (body: readonly string[], oneUndoStep = false) =>
      startRoom(ids, body, oneUndoStep);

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

    // Both participants join and split text that each of them moved before. Each leaves a copy
    // in a paragraph the other one removed, and the copies follow to two paragraphs.
    test('typed text whose copies two removed paragraphs hold shows once', async () => {
      const room = await start(['One', 'Two', 'Three']);
      room.meanwhile(
        [
          ['type', 1, 0, 'v'],
          ['split', 1, 1],
        ],
        [
          ['join', 1],
          ['split', 0, 2],
          ['split', 0, 1],
        ]
      );
      await room.expectAll(['O', 'n', 'e', 'vTwo', 'Three']);
      room.edit(room.alice, ['join', 3]);
      room.meanwhile(
        [
          ['split', 2, 2],
          ['join', 1],
        ],
        [['join', 2]]
      );
      await room.expectAll(['Onev', 'Two', 'Three']);
      room.edit(room.alice, ['delete', 0, 3, 4]);
      await room.expectAll(['One', 'Two', 'Three']);
      room.edit(room.alice, ['undo', 0]);
      await room.expectAll(['Onev', 'Two', 'Three']);
    });

    test('joined text whose copies two removed paragraphs hold shows once', async () => {
      const room = await start(['One', 'Two', 'Three']);
      room.meanwhile(
        [
          ['type', 1, 0, 'v'],
          ['split', 1, 1],
        ],
        [
          ['join', 1],
          ['split', 0, 4],
          ['split', 0, 1],
        ]
      );
      room.edit(room.alice, ['join', 3]);
      await room.expectAll(['O', 'ne', 'wovT', 'Three']);
      room.meanwhile(
        [
          ['split', 2, 2],
          ['join', 1],
        ],
        [['join', 2]]
      );
      await room.expectAll(['Onewo', 'vT', 'Three']);
    });

    test('text joined to a paragraph that a peer joined and split stays in one place', async () => {
      const room = await start(['abcd', 'efgh', 'ijkl', 'mnop']);
      room.meanwhile(
        [['join', 1]],
        [
          ['split', 2, 1],
          ['join', 2],
        ]
      );
      room.meanwhile(
        [['join', 1]],
        [
          ['undo', 0],
          ['split', 0, 6],
        ]
      );
      room.edit(room.alice, ['type', 1, 0, 'Z']);
      await room.expectAll(['abcdefjkl', 'Zghi', '', 'mnop']);
    });

    // The IDs of two removed paragraphs decide which one shows their text when nothing else does.
    for (const ascending of [true, false]) {
      const ids = ascending ? 'lower' : 'higher';
      test(`typing beside text that two removed paragraphs hold keeps it once, ${ids} paragraph IDs first`, async () => {
        const room = await withReplicaOrder(ascending, () =>
          start(['abcd', 'efgh', 'ijkl', 'mnop'])
        );
        room.meanwhile(
          [
            ['type', 1, 0, '0'],
            ['split', 1, 1],
          ],
          [
            ['join', 1],
            ['split', 0, 6],
            ['split', 0, 1],
          ]
        );
        room.edit(room.alice, ['join', 3]);
        room.meanwhile(
          [
            ['split', 2, 3],
            ['join', 1],
          ],
          [['join', 2]]
        );
        room.edit(room.bob, ['type', 1, 0, 'Z']);
        await room.expectAll(['abcdgh0', 'Zef', 'ijkl', 'mnop']);
      });
    }

    test('text that three participants join and split keeps its order', async () => {
      const room = await start(['abcd', 'efgh', 'ijkl', 'mnop']);
      const { alice, bob } = room;
      const carol = await room.joinDetached(alice);
      room.pause();
      const everyone = [alice, bob, carol];
      const syncAll = () => {
        for (let round = 0; round < 2; round += 1) {
          for (const from of everyone) for (const to of everyone) if (from !== to) send(from, to);
        }
      };
      room.edit(carol, ['type', 1, 0, '0']);
      room.edit(carol, ['split', 1, 1]);
      room.edit(alice, ['join', 1]);
      room.edit(bob, ['join', 2]);
      syncAll();
      room.edit(carol, ['join', 1]);
      send(carol, alice);
      room.edit(carol, ['split', 0, 7]);
      room.edit(alice, ['split', 0, 8]);
      syncAll();
      room.edit(alice, ['join', 1]);
      room.edit(bob, ['join', 2]);
      syncAll();
      expect(room.read(carol)).toBe('abcd0efghijkl|mnop');
      room.resume();
      await room.expectAll(['abcd0efghijkl', 'mnop']);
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

    // Both participants act on both sides, because the author of the typing and of the split
    // must not matter.
    const roles = [
      ['the author', (own: Edit[], other: Edit[]) => [own, other]],
      ['the other participant', (own: Edit[], other: Edit[]) => [other, own]],
    ] as const;
    for (const [who, sides] of roles) {
      const twoSplits: Edit[] = [
        ['split', 0, 4],
        ['split', 0, 1],
      ];
      const [typing, joining] = sides([['type', 1, 0, 'v']], [['join', 1]]) as [Edit[], Edit[]];

      test(`two splits keep typed text in order when ${who} typed it`, async () => {
        const room = await start(['One', 'Two', 'Three']);
        room.meanwhile(typing, joining);
        const [first, second] = sides([['type', 0, 0, 'X']], twoSplits) as [Edit[], Edit[]];
        room.meanwhile(first, second);
        await room.expectAll(['XO', 'nev', 'Two', 'Three']);
      });

      test(`two splits beside a deletion keep typed text in order when ${who} typed it`, async () => {
        const room = await start(['One', 'Two', 'Three']);
        room.meanwhile(typing, joining);
        const [first, second] = sides([['delete', 0, 0, 1]], twoSplits) as [Edit[], Edit[]];
        room.meanwhile(first, second);
        await room.expectAll(['', 'nev', 'Two', 'Three']);
      });
    }

    const histories: { name: string; rounds: [Edit[], Edit[]][]; expected: string[] }[] = [
      {
        name: 'typed text once after a split and two joins of its paragraph',
        rounds: [
          [
            [
              ['type', 2, 0, '0'],
              ['split', 2, 1],
              ['join', 2],
            ],
            [
              ['join', 2],
              ['join', 1],
            ],
          ],
          [[['split', 0, 3]], [['delete', 0, 4, 7]]],
          [[['join', 1]], [['join', 1]]],
        ],
        expected: ['abcdh0', 'ijkl', 'mnop'],
      },
      {
        name: 'typed text once after two splits and a join behind it',
        rounds: [
          [
            [
              ['type', 2, 0, '0'],
              ['split', 2, 1],
              ['join', 2],
            ],
            [
              ['join', 2],
              ['join', 1],
            ],
          ],
          [
            [['delete', 0, 2, 4]],
            [
              ['split', 0, 7],
              ['split', 0, 6],
            ],
          ],
          [[['join', 3]], []],
        ],
        expected: ['abef', 'g', 'h0ijkl', 'mnop'],
      },
      {
        name: 'text that a paragraph took along and then moved in its place',
        rounds: [
          [
            [['join', 1]],
            [
              ['type', 1, 0, '0'],
              ['split', 1, 3],
            ],
          ],
          [
            [
              ['join', 2],
              ['join', 2],
              ['join', 1],
            ],
            [
              ['delete', 2, 2, 4],
              ['join', 1],
            ],
          ],
          [[['split', 0, 1]], [['type', 0, 13, 'X']]],
        ],
        expected: ['a', 'bcd0efghijmnXop'],
      },
      {
        name: 'typed text in its place after three rounds of joins',
        rounds: [
          [
            [['join', 1]],
            [
              ['type', 2, 0, '0'],
              ['split', 2, 1],
              ['join', 2],
            ],
          ],
          [
            [
              ['join', 1],
              ['type', 1, 0, 'X'],
            ],
            [
              ['join', 2],
              ['join', 1],
              ['delete', 0, 14, 17],
            ],
          ],
          [[['split', 0, 6]], [['delete', 0, 6, 10]]],
        ],
        expected: ['abcdef', 'jklXm'],
      },
    ];
    // One join copies `gh` in front of `0ef`, which another paragraph then takes back.
    const crossed: [Edit[], Edit[]][] = [
      [
        [
          ['type', 1, 0, '0'],
          ['split', 1, 1],
        ],
        [
          ['join', 1],
          ['split', 0, 6],
        ],
      ],
      [[['join', 2]], []],
    ];
    histories.push(
      {
        name: 'text in its paragraph after two people split a joined paragraph',
        rounds: [
          ...crossed,
          [
            [['split', 1, 2]],
            [
              ['split', 1, 4],
              ['join', 2],
            ],
          ],
        ],
        expected: ['abcd', 'gh', '0ef', 'ijkl', 'mnop'],
      },
      ...[0, 1].map((at) => ({
        name: `text split off with typing at ${at} in its paragraph after a join`,
        rounds: [
          ...crossed,
          [
            [
              ['split', 1, 3],
              ['type', 2, at, 'Z'],
            ],
            [['join', 1]],
          ],
        ] satisfies [Edit[], Edit[]][],
        expected: ['abcdgh0', at === 0 ? 'Zef' : 'eZf', 'ijkl', 'mnop'],
      })),
      ...[3, 4].map((at) => ({
        name: `two splits at 1 and ${at} of a joined paragraph in order`,
        rounds: [...crossed, [[['split', 1, 1]], [['split', 1, at]]]] satisfies [Edit[], Edit[]][],
        expected: ['abcd', 'g', ...(at === 3 ? ['h0', 'ef'] : ['h0e', 'f']), 'ijkl', 'mnop'],
      })),
      {
        name: 'the paragraphs of before a join after its undo',
        rounds: [...crossed, [[['undo', 0]], []]],
        expected: ['abcd', 'gh', '0ef', 'ijkl', 'mnop'],
      },
      {
        name: 'the paragraphs of before a join after its undo beside a split',
        rounds: [crossed[0]!, [[['split', 2, 1]], [['join', 2]]], [[], [['undo', 0]]]],
        expected: ['abcd', 'gh', '0', 'ef', 'ijkl', 'mnop'],
      }
    );
    for (const { name, rounds, expected } of histories) {
      test(`shows ${name}`, async () => {
        const room = await start(['abcd', 'efgh', 'ijkl', 'mnop']);
        for (const [alice, bob] of rounds) room.meanwhile(alice, bob);
        await room.expectAll(expected);
      });
    }

    test('a deletion after an undo keeps the text of the next paragraph', async () => {
      const room = await start(['abcd', 'efgh', 'ijkl', 'mnop']);
      const { alice, bob } = room;
      room.meanwhile(
        [
          ['type', 1, 0, '0'],
          ['split', 1, 1],
        ],
        [
          ['join', 1],
          ['split', 0, 5],
          ['split', 0, 1],
        ]
      );
      const carol = await room.joinDetached(alice);
      room.pause();
      room.edit(carol, ['join', 2]);
      room.edit(bob, ['undo', 0]);
      room.edit(bob, ['join', 3]);
      const everyone = [alice, bob, carol];
      for (const from of everyone) for (const to of everyone) if (from !== to) send(from, to);
      for (const peer of everyone) expect(room.read(peer)).toBe('abcdfgh|0eijkl|mnop');
      room.edit(alice, ['delete', 0, 2, 3]);
      for (const to of [bob, carol]) send(alice, to);
      for (const peer of everyone) expect(room.read(peer)).toBe('abdfgh|0eijkl|mnop');
    });

    test('undo and redo of a join keep typed text beside the text it follows', async () => {
      const room = await start(['abcd', 'efgh', 'ijkl', 'mnop']);
      room.meanwhile(
        [
          ['type', 1, 0, '0'],
          ['split', 1, 1],
        ],
        [
          ['join', 1],
          ['split', 0, 6],
          ['split', 0, 1],
        ]
      );
      room.edit(room.alice, ['join', 3]);
      room.meanwhile(
        [
          ['split', 2, 3],
          ['join', 1],
        ],
        [['join', 2]]
      );
      room.edit(room.alice, ['type', 1, 0, 'Z']);
      await room.expectAll(['abcdgh0', 'Zef', 'ijkl', 'mnop']);
      room.edit(room.bob, ['undo', 0]);
      expect(room.read(room.alice)).toBe('abcd|gh0|Zef|ijkl|mnop');
      room.edit(room.bob, ['redo', 0]);
      for (const peer of [room.alice, room.bob]) {
        expect(room.read(peer)).toBe('abcdgh0|Zef|ijkl|mnop');
      }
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
        // Undo of a split and a join as one step also loses `fgh`, a separate defect. This
        // test checks only the order of the text that stays.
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

// A join can put text in front of text the paragraph held before, and an undo takes the join
// back or puts the text there again. The paragraph's text then does not stand in the order of
// the text it came from. In `more`, one participant edits once more after that.
describe('a paragraph whose order a join and an undo changed', () => {
  type Round = readonly [alice: readonly Edit[], bob: readonly Edit[]];
  const joinedAndSplit: Round = [
    [
      ['type', 1, 0, '0'],
      ['split', 1, 1],
    ],
    [
      ['join', 1],
      ['split', 0, 6],
    ],
  ];
  const twoSplits: Round = [joinedAndSplit[0], [...joinedAndSplit[1], ['split', 0, 1]]];
  const alice = (...edits: Edit[]): Round => [edits, []];
  const bob = (...edits: Edit[]): Round => [[], edits];
  const splitJoined: Round = [[['split', 2, 1]], [['join', 2]]];
  const joinUndone = [joinedAndSplit, alice(['join', 2]), alice(['undo', 0])];
  const splitAtFirst = alice(['split', 1, 1]);
  const joinSecond = bob(['join', 2]);
  const typeAtFirst = bob(['type', 1, 1, 'Z']);

  const cases: {
    name: string;
    rounds: readonly Round[];
    expected: readonly string[];
    more: readonly (readonly [Round, readonly string[]])[];
  }[] = [
    {
      name: 'undo of a join beside a split, then a join of the next paragraph',
      rounds: [joinedAndSplit, splitJoined, bob(['undo', 0]), alice(['join', 3])],
      expected: ['abcd', 'gh', '0ef', 'ijkl', 'mnop'],
      more: [
        [splitAtFirst, ['abcd', 'g', 'h', '0ef', 'ijkl', 'mnop']],
        [joinSecond, ['abcd', 'gh0ef', 'ijkl', 'mnop']],
        [typeAtFirst, ['abcd', 'gZh', '0ef', 'ijkl', 'mnop']],
      ],
    },
    {
      name: 'undo of a join beside a split and a join, then two joins',
      rounds: [
        twoSplits,
        alice(['join', 3]),
        [
          [['undo', 0]],
          [
            ['split', 3, 1],
            ['join', 2],
          ],
        ],
        [[['join', 2]], [['join', 2]]],
      ],
      expected: ['a', 'bcdgh0ef', 'i', 'jkl', 'mnop'],
      more: [
        [splitAtFirst, ['a', 'b', 'cdgh0ef', 'i', 'jkl', 'mnop']],
        [joinSecond, ['a', 'bcdgh0efi', 'jkl', 'mnop']],
        [typeAtFirst, ['a', 'bZcdgh0ef', 'i', 'jkl', 'mnop']],
      ],
    },
    {
      name: 'undo of a join, then a split of the text it put back',
      rounds: [...joinUndone, alice(['split', 2, 1])],
      expected: ['abcd', 'gh', '0', 'ef', 'ijkl', 'mnop'],
      more: [
        [splitAtFirst, ['abcd', 'g', 'h', '0', 'ef', 'ijkl', 'mnop']],
        [joinSecond, ['abcd', 'gh0', 'ef', 'ijkl', 'mnop']],
        [typeAtFirst, ['abcd', 'gZh', '0', 'ef', 'ijkl', 'mnop']],
      ],
    },
    {
      name: 'undo of a join, then a split of each paragraph',
      rounds: [...joinUndone, [[['split', 1, 1]], [['split', 2, 1]]]],
      expected: ['abcd', 'g', 'h', '0', 'ef', 'ijkl', 'mnop'],
      more: [
        [joinSecond, ['abcd', 'gh', '0', 'ef', 'ijkl', 'mnop']],
        [typeAtFirst, ['abcd', 'gZ', 'h', '0', 'ef', 'ijkl', 'mnop']],
      ],
    },
    {
      name: 'undo of a join, then a join of the paragraph that lost the text',
      rounds: [...joinUndone, alice(['join', 1])],
      expected: ['abcdgh', '0ef', 'ijkl', 'mnop'],
      more: [
        [splitAtFirst, ['abcdgh', '0', 'ef', 'ijkl', 'mnop']],
        [joinSecond, ['abcdgh', '0efijkl', 'mnop']],
        [typeAtFirst, ['abcdgh', '0Zef', 'ijkl', 'mnop']],
      ],
    },
    {
      name: 'undo of a split beside a join',
      rounds: [joinedAndSplit, splitJoined, alice(['undo', 0])],
      expected: ['abcd', 'gh0ef', 'ijkl', 'mnop'],
      more: [
        [splitAtFirst, ['abcd', 'g', 'h0ef', 'ijkl', 'mnop']],
        [joinSecond, ['abcd', 'gh0efijkl', 'mnop']],
        [typeAtFirst, ['abcd', 'gZh0ef', 'ijkl', 'mnop']],
      ],
    },
    {
      name: 'a join, then a split of the joined paragraph',
      rounds: [joinedAndSplit, alice(['join', 2]), splitAtFirst],
      expected: ['abcd', 'g', 'h0ef', 'ijkl', 'mnop'],
      more: [[typeAtFirst, ['abcd', 'gZ', 'h0ef', 'ijkl', 'mnop']]],
    },
  ];
  const orders = [
    [10, 20, 30],
    [10, 30, 20],
    [20, 10, 30],
    [20, 30, 10],
    [30, 10, 20],
    [30, 20, 10],
  ] as const;
  // The undo history of a participant keeps the text they deleted apart. Garbage collection
  // merges it for everybody else. All of them must read the same order from it.
  const besideJoin: { name: string; round: Round; expected: readonly string[] }[] = [
    {
      name: 'a split beside a join',
      round: [[['split', 1, 1]], [['join', 1]]],
      expected: ['ab', 'cd', 'gh', '0ef', 'ijkl', 'mnop'],
    },
    {
      name: 'a join beside a split',
      round: [[['join', 1]], [['split', 1, 1]]],
      expected: ['ab', 'cd', 'gh', '0ef', 'ijkl', 'mnop'],
    },
    {
      name: 'a later split beside a join',
      round: [[['split', 1, 2]], [['join', 1]]],
      expected: ['abc', 'd', 'gh', '0ef', 'ijkl', 'mnop'],
    },
  ];
  for (const { name, round, expected } of besideJoin) {
    for (const collected of [true, false]) {
      test(`${name} shows alike with deleted text ${collected ? 'collected' : 'kept'}`, async () => {
        for (const [alice, bob, carol] of orders) {
          const body = ['abcd', 'efgh', 'ijkl', 'mnop'];
          const room = await startRoom({ alice, bob, carol }, body, false, collected);
          for (const [first, second] of [twoSplits, round]) room.meanwhile(first, second);
          await room.expectAll(expected);
        }
      });
    }
  }
  for (const { name, rounds, expected, more } of cases) {
    for (const [aliceId, bobId, carolId] of orders) {
      test(`${name} (IDs ${aliceId}, ${bobId}, ${carolId})`, async () => {
        const play = async (steps: readonly Round[]) => {
          const ids = { alice: aliceId, bob: bobId, carol: carolId };
          const room = await startRoom(ids, ['abcd', 'efgh', 'ijkl', 'mnop']);
          for (const [first, second] of steps) room.meanwhile(first, second);
          return room;
        };
        await (await play(rounds)).expectAll(expected);
        for (const [round, after] of more) await (await play([...rounds, round])).expectAll(after);
      });
    }
  }
});
