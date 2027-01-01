/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// Participants split one paragraph at the same time, or one splits it while another types in
// it. A tab (`w:tab`, CT_Empty, ECMA-376 Part 1 §17.3.3.32), a line break (`w:br`, CT_Br,
// §17.3.3.1) or a picture (`w:drawing`, CT_Drawing, §17.3.3.9) behind the splits then stands in
// more than one paragraph. It must show beside the letters it stood beside, whatever the client
// IDs are, and it must go from every paragraph when a participant deletes it.

import { afterEach, describe, expect, test } from 'bun:test';
import { closeRooms, linesOf, openRoom } from './document-embed-room-support.ts';

afterEach(closeRooms);

const ORDERS = [
  { alice: 10, bob: 20, carol: 30 },
  { alice: 10, bob: 30, carol: 20 },
  { alice: 20, bob: 10, carol: 30 },
  { alice: 20, bob: 30, carol: 10 },
  { alice: 30, bob: 10, carol: 20 },
  { alice: 30, bob: 20, carol: 10 },
] as const;

type Room = Awaited<ReturnType<typeof openRoom>>;

/** Histories, where `>` is the embed. Everyone gets what the others wrote after each round. */
const HISTORIES: readonly {
  name: string;
  paragraphs: readonly string[];
  rounds: readonly ((room: Room) => void)[];
  lines: readonly string[];
}[] = [
  ...[
    { first: 2, second: 1 },
    { first: 1, second: 2 },
  ].map(({ first, second }) => ({
    name: `two splits at ${first} and ${second}`,
    paragraphs: ['ab>c'],
    rounds: [
      ({ alice, carol, split }: Room) => {
        split(alice, 0, first);
        split(carol, 0, second);
      },
    ],
    lines: ['a', 'b', '>c'],
  })),
  {
    name: 'three splits',
    paragraphs: ['abcd>e'],
    rounds: [
      ({ alice, bob, carol, split }) => {
        split(alice, 0, 2);
        split(bob, 0, 3);
        split(carol, 0, 1);
      },
    ],
    lines: ['a', 'b', 'c', 'd>e'],
  },
  {
    name: 'two splits, and then a letter typed beside it',
    paragraphs: ['ab>c'],
    rounds: [
      ({ alice, carol, split }) => {
        split(alice, 0, 2);
        split(carol, 0, 1);
      },
      ({ bob, type }) => type(bob, 2, 1, 'Q'),
    ],
    lines: ['a', 'b', '>Qc'],
  },
  {
    name: 'two splits, and then a join of the paragraphs in front of it',
    paragraphs: ['ab>c'],
    rounds: [
      ({ alice, carol, split }) => {
        split(alice, 0, 2);
        split(carol, 0, 1);
      },
      ({ bob, join }) => join(bob, 0),
    ],
    lines: ['ab', '>c'],
  },
  {
    name: 'the undo of the split in front of the other',
    paragraphs: ['ab>c'],
    rounds: [
      ({ alice, carol, split }) => {
        split(alice, 0, 2);
        split(carol, 0, 1);
      },
      ({ carol, step }) => step(carol, 'undo'),
    ],
    lines: ['ab', '>c'],
  },
  {
    name: 'the undo and redo of that split',
    paragraphs: ['ab>c'],
    rounds: [
      ({ alice, carol, split }) => {
        split(alice, 0, 2);
        split(carol, 0, 1);
      },
      ({ carol, step }) => step(carol, 'undo'),
      ({ carol, step }) => step(carol, 'redo'),
    ],
    lines: ['a', 'b', '>c'],
  },
  {
    name: 'its deletion and the undo of that while another participant splits',
    paragraphs: ['ab>c'],
    rounds: [
      ({ alice, carol, split, remove, step }) => {
        split(alice, 0, 2);
        remove(carol, 0, 2, 3);
        step(carol, 'undo');
      },
    ],
    lines: ['ab', '>c'],
  },
  {
    name: 'a split while another participant types in the joined paragraph',
    paragraphs: ['One', 'Two', 'City>'],
    rounds: [
      ({ bob, carol, join }) => {
        join(bob, 0);
        join(carol, 1);
      },
      ({ alice, carol, split, type }) => {
        split(alice, 0, 6);
        type(carol, 0, 1, 'X');
      },
    ],
    lines: ['OXneTwo', 'City>'],
  },
  {
    name: 'a split of a line and a join of the rest while another participant joins',
    paragraphs: ['abcd', 'e>fg'],
    rounds: [
      ({ bob, carol, join, split }) => {
        split(bob, 0, 2);
        join(bob, 1);
        join(carol, 0);
      },
    ],
    lines: ['ab', 'cde>fg'],
  },
  {
    name: 'a join while another participant splits the line above and joins the rest',
    paragraphs: ['a', 'bcd>efg'],
    rounds: [
      ({ bob, carol, join, split }) => {
        join(bob, 0);
        split(carol, 0, 1);
        join(carol, 1);
      },
    ],
    lines: ['a', 'bcd>efg'],
  },
  {
    name: 'joins, a deletion, and splits behind a hidden second copy of the text',
    paragraphs: ['a', 'bcde', '>f'],
    rounds: [
      ({ alice, bob, carol, join, remove, split }) => {
        join(alice, 1);
        join(alice, 0);
        join(bob, 0);
        remove(bob, 0, 2, 5);
        join(bob, 0);
        split(bob, 0, 2);
        join(carol, 0);
        split(carol, 0, 5);
      },
      ({ carol, split }) => split(carol, 2, 0),
    ],
    lines: ['ab', '', '', '>f'],
  },
  {
    name: 'a join and a split while another participant types and joins',
    paragraphs: ['ab', 'cd>fgh'],
    rounds: [
      ({ alice, carol, join, split, type }) => {
        join(alice, 0);
        split(alice, 0, 1);
        type(carol, 0, 0, 'D');
        join(carol, 0);
      },
    ],
    lines: ['Da', 'bcd>fgh'],
  },
  ...[
    {
      then: 'another split behind the letter',
      last: ({ alice, split }: Room) => split(alice, 1, 1),
      lines: ['a', 'b>c', ''],
    },
    {
      then: 'another participant splitting behind the letter',
      last: ({ carol, split }: Room) => split(carol, 1, 1),
      lines: ['a', 'b>c', ''],
    },
    {
      then: 'a split behind the letter that its author undoes too',
      last: ({ alice, split, step, exchange }: Room) => {
        split(alice, 1, 1);
        exchange();
        step(alice, 'undo');
      },
      lines: ['a', 'b>c'],
    },
    { then: 'nothing else', last: () => {}, lines: ['a', 'b>c'] },
  ].map(({ then, last, lines }) => ({
    name: `the undo of the split beside it after ${then}`,
    paragraphs: ['ab>c'],
    rounds: [
      ({ alice, bob, split }: Room) => {
        split(bob, 0, 2);
        split(alice, 0, 1);
      },
      last,
      ({ bob, step }: Room) => step(bob, 'undo'),
    ],
    lines,
  })),
  ...[
    { name: 'an empty line', first: 'a', split: 0, offset: 0, lines: ['Q', 'ac>d'] },
    { name: 'the start of a line', first: 'ab', split: 1, offset: 0, lines: ['Qa', 'bc>d'] },
    { name: 'the end of a line', first: 'ab', split: 1, offset: 1, lines: ['aQ', 'bc>d'] },
  ].map(({ name, first, split: at, offset, lines }) => ({
    name: `text typed on ${name} that kept a hidden copy of it, after an undo of other typing there`,
    paragraphs: [first, 'c>d'],
    rounds: [
      ({ alice, carol, join, split }: Room) => {
        join(alice, 0);
        split(alice, 0, at);
        join(carol, 0);
      },
      ({ alice, type }: Room) => type(alice, 0, offset, 'E'),
      ({ alice, step }: Room) => step(alice, 'undo'),
      ({ bob, type }: Room) => type(bob, 0, offset, 'Q'),
    ],
    lines,
  })),
  {
    name: 'a split while two other participants join the same paragraphs',
    paragraphs: ['ab', 'c>d'],
    rounds: [
      ({ alice, bob, carol, join, split }) => {
        join(alice, 0);
        join(bob, 0);
        split(bob, 0, 3);
        join(carol, 0);
      },
    ],
    lines: ['abc', '>d'],
  },
  ...[
    {
      then: 'a break in front of it',
      rounds: [({ carol, split }: Room) => split(carol, 1, 0)],
      lines: ['ab', '', '>f'],
    },
    {
      then: 'a break in the line before, and its undo',
      rounds: [
        ({ alice, split }: Room) => split(alice, 0, 0),
        ({ alice, step }: Room) => step(alice, 'undo'),
      ],
      lines: ['ab', '>f'],
    },
  ].map(({ then, rounds, lines }) => ({
    name: `a split while another participant joins the same paragraphs, and then ${then}`,
    paragraphs: ['ab', '>f'],
    rounds: [
      ({ alice, bob, join, split }: Room) => {
        join(alice, 0);
        join(bob, 0);
        split(bob, 0, 2);
      },
      ...rounds,
    ],
    lines,
  })),
  ...[
    { then: 'nothing else', rounds: [] },
    {
      then: 'a break in front of it, and its undo',
      rounds: [
        ({ carol, split }: Room) => split(carol, 2, 0),
        ({ carol, step }: Room) => step(carol, 'undo'),
      ],
    },
  ].map(({ then, rounds }) => ({
    name: `two splits while another participant joins the same paragraphs, then ${then}, and then a break in the first line and its undo`,
    paragraphs: ['a', 'bcde', '>f'],
    rounds: [
      ({ alice, bob, carol, join, remove, split }: Room) => {
        join(alice, 1);
        join(alice, 0);
        join(bob, 0);
        remove(bob, 0, 2, 5);
        join(bob, 0);
        split(bob, 0, 2);
        join(carol, 0);
        split(carol, 0, 5);
      },
      ...rounds,
      ({ alice, split }: Room) => split(alice, 0, 0),
      ({ alice, step }: Room) => step(alice, 'undo'),
    ],
    lines: ['ab', '', '>f'],
  })),
  // The first letter brings the joined text into the line `e`, and the undo takes it out again.
  ...[
    { who: 'the participant who joined', typist: 'carol' as const },
    { who: 'the participant who joined the first lines', typist: 'bob' as const },
  ].map(({ who, typist }) => ({
    name: `a split beside two joins, and then a letter, its undo and another letter of ${who}`,
    paragraphs: ['abc', '>de', '>fg'],
    rounds: [
      ({ alice, bob, carol, join, split }: Room) => {
        split(alice, 1, 2);
        join(bob, 0);
        join(carol, 1);
      },
      (room: Room) => room.type(room[typist], 1, 4, 'Q'),
      (room: Room) => room.step(room[typist], 'undo'),
      (room: Room) => room.type(room[typist], 1, 4, 'R'),
    ],
    lines: ['abc>d', 'e>fgR'],
  })),
  // The line `b` holds a copy that nobody sees. The join brings the embed there, and the edit
  // of that line must not take it away.
  ...[
    {
      name: 'types',
      lines: ['a', 'bQ>c'],
      edit: ({ carol, type }: Room) => type(carol, 1, 1, 'Q'),
    },
    {
      name: 'deletes',
      lines: ['a', '>c'],
      edit: ({ carol, remove }: Room) => remove(carol, 1, 0, 1),
    },
    {
      name: 'presses Enter',
      lines: ['a', 'c', 'b>'],
      edit: ({ carol, split }: Room) => split(carol, 1, 0),
    },
    { name: 'presses Backspace', lines: ['ab>c'], edit: ({ carol, join }: Room) => join(carol, 0) },
  ].flatMap(({ name, lines, edit }) => {
    const rounds = [
      ({ alice, carol, split }: Room) => {
        split(alice, 0, 1);
        split(carol, 0, 2);
      },
      (room: Room) => {
        room.join(room.alice, 1);
        edit(room);
      },
    ];
    const shared = { paragraphs: ['ab>c'], lines };
    const title = `two splits, and then a join while another participant ${name} in the line before`;
    return [
      { ...shared, name: title, rounds },
      {
        ...shared,
        name: `${title}, and an undo and a redo of the join`,
        rounds: [
          ...rounds,
          ({ alice, step }: Room) => step(alice, 'undo'),
          ({ alice, step }: Room) => step(alice, 'redo'),
        ],
      },
    ];
  }),
];

for (const { mark, name: embed } of [
  { mark: '>', name: 'tab' },
  { mark: '|', name: 'line break' },
  { mark: '*', name: 'picture' },
]) {
  const marked = (lines: readonly string[]) =>
    [...lines, 'end'].map((line) => line.replaceAll('>', mark));

  describe(`a ${embed} stays beside its text`, () => {
    for (const { name, paragraphs, rounds, lines } of HISTORIES) {
      for (const ids of ORDERS) {
        test(`${name}, client IDs ${Object.values(ids).join(', ')}`, async () => {
          const room = await openRoom('embed-beside-splits', marked(paragraphs), ids);
          for (const round of rounds) {
            round(room);
            room.exchange();
          }
          room.expectLines(marked(lines));
        });
      }
    }
  });

  describe(`a deleted ${embed} goes from every paragraph that concurrent splits put it in`, () => {
    for (const ids of ORDERS) {
      test(`client IDs ${Object.values(ids).join(', ')}`, async () => {
        const room = await openRoom('embed-beside-splits', marked(['ab>c']), ids);
        const { alice, bob, carol, exchange, expectLines, remove, split, step } = room;
        split(alice, 0, 2);
        split(carol, 0, 1);
        exchange();
        remove(bob, 2, 0, 1);
        exchange();
        expectLines(['a', 'b', 'c', 'end']);
        step(bob, 'undo');
        exchange();
        expectLines(marked(['a', 'b', '>c']));
        step(bob, 'redo');
        exchange();
        expectLines(['a', 'b', 'c', 'end']);
      });
    }
  });
}

describe('a picture dragged to a line that holds a copy nobody sees', () => {
  for (const ids of ORDERS) {
    test(`stays when another participant edits the line, client IDs ${Object.values(ids).join(', ')}`, async () => {
      const room = await openRoom('embed-beside-splits', ['ab*c', 'end'], ids);
      const { alice, bob, carol, drag, exchange, expectLines, split } = room;
      split(alice, 0, 1);
      split(carol, 0, 2);
      exchange();
      drag(bob, 1, 1);
      split(alice, 1, 1);
      exchange();
      expectLines(['a', 'b*', '', 'c', 'end']);
    });
  }
});

test('a deleted tab goes from every paragraph when one participant typed during the split', async () => {
  const room = await openRoom('embed-beside-splits', ['ab', 'cd>fgh', 'end'], ORDERS[0]);
  const { alice, carol, exchange, expectLines, join, remove, split, step, type } = room;
  join(alice, 0);
  split(alice, 0, 1);
  type(carol, 0, 0, 'D');
  join(carol, 0);
  exchange();
  remove(alice, 1, 3, 4);
  exchange();
  expectLines(['Da', 'bcdfgh', 'end']);
  step(alice, 'undo');
  exchange();
  expectLines(['Da', 'bcd>fgh', 'end']);
  expect(linesOf(carol.store.currentPackage())).toEqual(['Da', 'bcd>fgh', 'end']);
});
