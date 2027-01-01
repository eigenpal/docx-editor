/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// Alice joins two paragraphs (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22). Bob types after joined
// text (`w:t`, §17.3.3.31) and deletes that text, while Alice splits the paragraph in front of
// it. What Bob typed then stands between the text that stood around it, in the new paragraph.

import { afterEach, describe, test } from 'bun:test';
import {
  CLIENT_ORDERS,
  closeTextRooms,
  exchange,
  openTextRoom,
} from './document-text-room-support.ts';

afterEach(closeTextRooms);

type Room = Awaited<ReturnType<typeof openTextRoom>>;

/** What happens after the join of `Hello big ` and `red car`, and what everyone sees then. */
const HISTORIES: readonly {
  name: string;
  rounds: readonly ((room: Room) => void)[];
  lines: readonly string[];
}[] = [
  {
    name: 'the split is in front of text of the first paragraph',
    rounds: [
      ({ alice, bob, split, type, remove }) => {
        split(alice, 0, 6);
        type(bob, 0, 13, 'X');
        remove(bob, 0, 10, 13);
      },
    ],
    lines: ['Hello ', 'big X car', 'end'],
  },
  {
    name: 'the deletion also takes text of the first paragraph',
    rounds: [
      ({ alice, bob, split, type, remove }) => {
        split(alice, 0, 6);
        type(bob, 0, 13, 'X');
        remove(bob, 0, 8, 13);
      },
    ],
    lines: ['Hello ', 'biX car', 'end'],
  },
  {
    name: 'the deletion takes all the joined text',
    rounds: [
      ({ alice, bob, split, type, remove }) => {
        split(alice, 0, 6);
        type(bob, 0, 17, 'X');
        remove(bob, 0, 10, 17);
      },
    ],
    lines: ['Hello ', 'big X', 'end'],
  },
  {
    name: 'a third participant types there too, and Bob types again after the exchange',
    rounds: [
      ({ alice, bob, carol, split, type, remove }) => {
        split(alice, 0, 6);
        type(bob, 0, 13, 'X');
        remove(bob, 0, 10, 13);
        type(carol, 0, 8, 'Z');
      },
      ({ bob, type }) => type(bob, 1, 6, 'Y'),
    ],
    lines: ['Hello ', 'biZg XY car', 'end'],
  },
  {
    name: 'Bob takes the deletion back and deletes again',
    rounds: [
      ({ alice, bob, split, type, remove }) => {
        split(alice, 0, 6);
        type(bob, 0, 13, 'X');
        remove(bob, 0, 10, 13);
      },
      ({ bob, undo }) => undo(bob),
      ({ bob, redo }) => redo(bob),
    ],
    lines: ['Hello ', 'big X car', 'end'],
  },
  {
    name: 'Alice takes the split back',
    rounds: [
      ({ alice, bob, split, type, remove }) => {
        split(alice, 0, 6);
        type(bob, 0, 13, 'X');
        remove(bob, 0, 10, 13);
      },
      ({ alice, undo }) => undo(alice),
    ],
    lines: ['Hello big X car', 'end'],
  },
  {
    name: 'Alice takes the join back instead of a split',
    rounds: [
      ({ alice, bob, undo, type, remove }) => {
        undo(alice);
        type(bob, 0, 13, 'X');
        remove(bob, 0, 10, 13);
      },
    ],
    lines: ['Hello big X', ' car', 'end'],
  },
];

/** What one participant does alone in `Hello big `, `red car`, and `end`. */
const ALONE: readonly {
  name: string;
  edit: (room: Room) => void;
  lines: readonly string[];
}[] = [
  {
    name: 'splits a paragraph, types at its end, and deletes the letter in front',
    edit: ({ alice, split, type, remove }) => {
      split(alice, 1, 3);
      type(alice, 1, 3, 'X');
      remove(alice, 1, 2, 3);
    },
    lines: ['Hello big ', 'reX', ' car', 'end'],
  },
  {
    name: 'splits a paragraph, types at its end, and deletes all in front',
    edit: ({ alice, split, type, remove }) => {
      split(alice, 1, 3);
      type(alice, 1, 3, 'X');
      remove(alice, 1, 0, 3);
    },
    lines: ['Hello big ', 'X', ' car', 'end'],
  },
  {
    name: 'joins, splits in the joined text, types there, and deletes some of it',
    edit: ({ alice, join, split, type, remove }) => {
      join(alice, 0);
      split(alice, 0, 13);
      type(alice, 0, 13, 'XYZ');
      remove(alice, 0, 11, 13);
    },
    lines: ['Hello big rXYZ', ' car', 'end'],
  },
  {
    name: 'joins, splits in the joined text, types there, and deletes the joined text',
    edit: ({ alice, join, split, type, remove }) => {
      join(alice, 0);
      split(alice, 0, 13);
      type(alice, 0, 13, 'XYZ');
      remove(alice, 0, 10, 13);
    },
    lines: ['Hello big XYZ', ' car', 'end'],
  },
  {
    name: 'joins, splits in the joined text, types there, and deletes all in front',
    edit: ({ alice, join, split, type, remove }) => {
      join(alice, 0);
      split(alice, 0, 13);
      type(alice, 0, 13, 'X');
      remove(alice, 0, 0, 13);
    },
    lines: ['X', ' car', 'end'],
  },
];

for (const ids of CLIENT_ORDERS) {
  describe(`client IDs ${Object.values(ids).join(', ')}`, () => {
    for (const { name, rounds, lines } of HISTORIES) {
      test(name, async () => {
        const room = await openTextRoom('typing-after-deleted-joined-text', ids, [
          'Hello big ',
          'red car',
          'end',
        ]);
        const peers = [room.alice, room.bob, room.carol];
        room.pause();
        room.join(room.alice, 0);
        exchange(peers);
        for (const round of rounds) {
          round(room);
          exchange(peers);
        }
        room.expectLines(lines, await room.harness.joinDetached(room.alice, 'late'));
      });
    }
    for (const { name, edit, lines } of ALONE) {
      test(`one participant ${name}`, async () => {
        const room = await openTextRoom('typing-after-deleted-text-alone', ids, [
          'Hello big ',
          'red car',
          'end',
        ]);
        room.pause();
        edit(room);
        exchange([room.alice, room.bob, room.carol]);
        room.expectLines(lines, await room.harness.joinDetached(room.alice, 'late'));
      });
    }
  });
}
