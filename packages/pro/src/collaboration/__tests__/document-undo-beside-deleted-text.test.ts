/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// Participants join paragraphs (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22), delete the joined
// text (`w:t`, §17.3.3.31), and type beside it at the same time. When one of them then makes an
// edit and undoes it, everyone sees the text from before that edit again.

import { afterEach, describe, expect, test } from 'bun:test';
import type { Peer } from './document-peer-support.ts';
import {
  CLIENT_ORDERS,
  closeTextRooms,
  exchange,
  openTextRoom,
} from './document-text-room-support.ts';

afterEach(closeTextRooms);

type Room = Awaited<ReturnType<typeof openTextRoom>>;

/** Edits that one participant makes and takes back after everyone got the joins. */
const TAKEN_BACK: readonly {
  name: string;
  paragraphs: readonly string[];
  edit: (room: Room) => void;
  /** What everyone sees. The order of concurrent words can follow the client IDs. */
  lines: readonly (readonly string[])[];
  change: (room: Room, peer: Peer) => void;
}[] = [
  {
    name: 'a letter typed between two joined paragraphs that were deleted',
    paragraphs: ['One', 'Two', 'Three'],
    edit: ({ alice, bob, join, remove, type }) => {
      join(alice, 0);
      remove(alice, 0, 0, 6);
      join(alice, 0);
      type(bob, 0, 3, 'Red');
      type(bob, 1, 2, 'Blue');
    },
    lines: [
      ['RedBlueThree', 'end'],
      ['BlueRedThree', 'end'],
    ],
    change: ({ type }, peer) => type(peer, 0, 0, 'Z'),
  },
  {
    name: 'an Enter in front of two joined paragraphs that were deleted',
    paragraphs: ['One', 'Two', 'Three'],
    edit: ({ alice, bob, join, remove, type }) => {
      join(alice, 0);
      remove(alice, 0, 0, 6);
      join(alice, 0);
      type(bob, 0, 3, 'Red');
      type(bob, 1, 2, 'Blue');
    },
    lines: [
      ['RedBlueThree', 'end'],
      ['BlueRedThree', 'end'],
    ],
    change: ({ split }, peer) => split(peer, 0, 0),
  },
  {
    name: 'a deleted letter behind a joined one in a split-off paragraph',
    paragraphs: ['', 'cde', ''],
    edit: ({ bob, carol, join, removeParagraph, split, type }) => {
      join(bob, 0);
      removeParagraph(carol, 0);
      split(carol, 0, 1);
      type(carol, 1, 0, 'AB');
    },
    lines: [['ABcde', '', 'end']],
    change: ({ remove }, peer) => remove(peer, 0, 4, 5),
  },
];

describe('an undo gives back the text from before the edit', () => {
  for (const { name, paragraphs, edit, lines, change } of TAKEN_BACK) {
    for (const ids of CLIENT_ORDERS) {
      for (const who of [0, 1, 2]) {
        test(`${name}: participant ${who}, client IDs ${Object.values(ids).join(', ')}`, async () => {
          const room = await openTextRoom('undo-beside-joined-text', { ...ids, dave: 40 }, [
            ...paragraphs,
            'end',
          ]);
          const { alice, bob, carol, harness } = room;
          const peers = [alice, bob, carol];
          room.pause();
          edit(room);
          exchange(peers);
          const before = room.lines(alice);
          expect(lines).toContainEqual(before);
          change(room, peers[who]!);
          exchange(peers);
          const changed = room.lines(alice);
          room.undo(peers[who]!);
          exchange(peers);
          room.expectLines(before);
          room.redo(peers[who]!);
          exchange(peers);
          room.expectLines(changed);
          room.undo(peers[who]!);
          exchange(peers);
          room.expectLines(before, await harness.join(bob, 'dave'));
        });
      }
    }
  }
});

/** Edits of one participant that stand between another participant's edit and its undo. */
const EDITED_BETWEEN: readonly {
  name: string;
  paragraphs: readonly string[];
  /** Each entry is one round. Everyone gets what the others wrote after each round. */
  rounds: readonly ((room: Room) => void)[];
  lines: readonly string[];
}[] = [
  ...[
    { at: 13, line: 'OneBlueRedeeQ' },
    { at: 11, line: 'OneBlueRedQee' },
    { at: 9, line: 'OneBlueRQedee' },
  ].map(({ at, line }) => ({
    name: `a letter typed at ${at} behind words that replaced joined text`,
    paragraphs: ['One', 'Two', 'Three'],
    rounds: [
      ({ alice, bob, join, replaceAcross, type }: Room) => {
        type(alice, 1, 3, 'Blue');
        join(bob, 0);
        replaceAcross(bob, 0, 3, 3, 'Red');
      },
      ({ bob, type }: Room) => type(bob, 0, 0, 'Z'),
      ({ carol, type }: Room) => type(carol, 0, at, 'Q'),
      ({ bob, undo }: Room) => undo(bob),
    ],
    lines: [line],
  })),
  // One participant joins, and the two others edit, type in the returned word, and undo.
  ...[
    { at: 5, line: 'OneBlQueRedee' },
    { at: 7, line: 'OneBlueQRedee' },
    { at: 3, line: 'OneQBlueRedee' },
  ].flatMap(({ at, line }) =>
    (['bob', 'carol'] as const).map((editor) => ({
      name: `a letter typed at ${at} in a word that the undo of ${editor} writes back`,
      paragraphs: ['One', 'Two', 'Three'],
      rounds: [
        ({ alice, bob, join, replaceAcross, type }: Room) => {
          type(bob, 1, 3, 'Blue');
          join(alice, 0);
          replaceAcross(alice, 0, 3, 3, 'Red');
        },
        (room: Room) => room.type(room[editor], 0, 0, 'Z'),
        ({ bob, carol, type }: Room) => type(editor === 'bob' ? carol : bob, 0, at + 1, 'Q'),
        (room: Room) => room.undo(room[editor]),
      ],
      lines: [line],
    }))
  ),
  {
    name: 'an Enter and its undo inside words that an undo returns later',
    paragraphs: ['One', 'Two', 'Three'],
    rounds: [
      ({ alice, bob, carol, join, remove, type }) => {
        join(alice, 0);
        remove(alice, 0, 3, 6);
        join(alice, 0);
        type(bob, 0, 0, 'Red');
        type(carol, 1, 0, 'Blue');
      },
      ({ alice, split }) => split(alice, 0, 7),
      ({ alice, undo }) => undo(alice),
      ({ bob, type }) => type(bob, 0, 13, 'y'),
      ({ bob, undo }) => undo(bob),
    ],
    lines: ['RedOneBlueThree'],
  },
  {
    name: 'a letter typed in front of a word in a joined paragraph whose text was deleted',
    paragraphs: ['a', 'b', 'e'],
    rounds: [
      ({ bob, carol, join, remove, type }) => {
        remove(bob, 1, 0, 1);
        type(bob, 1, 0, 'Blue');
        join(carol, 0);
      },
      ({ alice, type }) => type(alice, 0, 5, 'Z'),
      ({ carol, type }) => type(carol, 0, 1, 'Q'),
      ({ alice, undo }) => undo(alice),
    ],
    lines: ['aQBlue', 'e'],
  },
  {
    name: 'two letters typed one by one in front of a word in such a paragraph',
    paragraphs: ['a', 'b', 'e'],
    rounds: [
      ({ bob, carol, join, remove, type }) => {
        remove(bob, 1, 0, 1);
        type(bob, 1, 0, 'Blue');
        join(carol, 0);
      },
      ({ alice, type }) => type(alice, 0, 5, 'Z'),
      ({ carol, type }) => type(carol, 0, 1, 'Q'),
      ({ bob, type }) => type(bob, 0, 2, 'W'),
      ({ alice, undo }) => undo(alice),
    ],
    lines: ['aQWBlue', 'e'],
  },
  {
    name: 'a letter typed at the start after one of two replacing words was deleted',
    paragraphs: ['abc', 'def', 'g', 'hijk'],
    rounds: [
      ({ alice, bob, carol, join, remove, removeParagraph, replaceAcross, type }) => {
        remove(alice, 0, 1, 2);
        join(bob, 1);
        type(bob, 2, 4, 'Blue');
        join(bob, 1);
        removeParagraph(carol, 3);
        join(carol, 0);
        replaceAcross(carol, 0, 0, 1, 'Red');
      },
      ({ carol, remove }) => remove(carol, 0, 4, 7),
      ({ alice, type }) => type(alice, 0, 0, 'Q'),
      ({ carol, undo }) => undo(carol),
    ],
    lines: ['QBlueRed'],
  },
  {
    name: 'a letter typed behind one whose author takes it back',
    paragraphs: ['One', 'Two', 'Three'],
    rounds: [
      ({ alice, carol, join, replaceAcross, type }) => {
        type(alice, 1, 3, 'Blue');
        join(carol, 0);
        replaceAcross(carol, 0, 3, 1, 'Red');
      },
      ({ carol, type }) => type(carol, 0, 11, 'Z'),
      ({ bob, type }) => type(bob, 0, 12, 'Q'),
      ({ carol, undo }) => undo(carol),
    ],
    lines: ['OneBlueRedhQree'],
  },
  {
    name: 'a letter typed behind one whose author takes it back and writes it again',
    paragraphs: ['One', 'Two', 'Three'],
    rounds: [
      ({ alice, carol, join, replaceAcross, type }) => {
        type(alice, 1, 3, 'Blue');
        join(carol, 0);
        replaceAcross(carol, 0, 3, 1, 'Red');
      },
      ({ carol, type }) => type(carol, 0, 11, 'Z'),
      ({ bob, type }) => type(bob, 0, 12, 'Q'),
      ({ carol, undo }) => undo(carol),
      ({ carol, redo }) => redo(carol),
    ],
    lines: ['OneBlueRedhZQree'],
  },
  {
    name: 'a letter deleted again beside a word in front of split text',
    paragraphs: ['One', 'Two'],
    rounds: [
      ({ alice, bob, carol, join, split, type }) => {
        split(alice, 1, 0);
        type(bob, 1, 0, 'Red');
        join(carol, 0);
      },
      ({ bob, type }) => type(bob, 1, 3, 'Z'),
      ({ bob, undo }) => undo(bob),
    ],
    lines: ['One', 'RedTwo'],
  },
  {
    name: 'a word written again in front of split text',
    paragraphs: ['One', 'Two'],
    rounds: [
      ({ alice, bob, carol, join, split, type }) => {
        split(alice, 1, 0);
        type(bob, 1, 0, 'Red');
        join(carol, 0);
      },
      ({ bob, type }) => type(bob, 1, 3, 'Z'),
      ({ bob, undo }) => undo(bob),
      ({ bob, redo }) => redo(bob),
    ],
    lines: ['One', 'RedZTwo'],
  },
  {
    name: 'a letter written again in a word that was split after a join took it',
    paragraphs: ['One', 'Two'],
    rounds: [
      ({ bob, carol, join, remove, split, type }) => {
        remove(bob, 1, 0, 1);
        join(bob, 0);
        type(carol, 1, 1, 'Red');
        split(carol, 1, 3);
      },
      ({ carol, type }) => type(carol, 0, 4, 'Z'),
      ({ carol, undo }) => undo(carol),
      ({ carol, redo }) => redo(carol),
    ],
    lines: ['OneRZewo', 'd'],
  },
];

describe('an undo keeps what another participant typed after the edit in its place', () => {
  for (const { name, paragraphs, rounds, lines } of EDITED_BETWEEN) {
    for (const ids of CLIENT_ORDERS) {
      test(`${name}, client IDs ${Object.values(ids).join(', ')}`, async () => {
        const room = await openTextRoom('undo-beside-joined-text', { ...ids, dave: 40 }, [
          ...paragraphs,
          'end',
        ]);
        room.pause();
        for (const round of rounds) {
          round(room);
          exchange([room.alice, room.bob, room.carol]);
        }
        room.expectLines([...lines, 'end'], await room.harness.join(room.bob, 'dave'));
      });
    }
  }
});
