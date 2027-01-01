/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// Two participants join the same paragraphs at the same time, so the text holds the joined tab
// (`w:tab`, CT_Empty, ECMA-376 Part 1 §17.3.3.32) or picture (`w:drawing`, CT_Drawing,
// §17.3.3.9) once for each join. A key press of a third participant left one of them, and an
// undo of the join that wrote that one took the tab from everyone.

import { afterEach, describe, test } from 'bun:test';
import { closeRooms, openRoom } from './document-embed-room-support.ts';

afterEach(closeRooms);

const ORDERS = [
  { alice: 10, bob: 20, carol: 30 },
  { alice: 10, bob: 30, carol: 20 },
  { alice: 20, bob: 10, carol: 30 },
  { alice: 20, bob: 30, carol: 10 },
  { alice: 30, bob: 10, carol: 20 },
  { alice: 30, bob: 20, carol: 10 },
] as const;

/** Alice and Bob join the first two paragraphs while neither sees the other. */
async function joinedTwice(lines: readonly string[], ids: (typeof ORDERS)[number]) {
  const room = await openRoom('undo-of-repeated-join', lines, ids);
  room.join(room.alice, 0);
  room.join(room.bob, 0);
  room.exchange();
  return room;
}

/** Where Carol types `A`, and the two lines before the join. */
const CASES = [
  { name: 'in front of two tabs', lines: ['>', '>'], at: 0, typed: 'A>>', apart: ['A>', '>'] },
  { name: 'in front of two pictures', lines: ['*', '*'], at: 0, typed: 'A**', apart: ['A*', '*'] },
  { name: 'between two tabs', lines: ['>', '>'], at: 1, typed: '>A>', apart: null },
  { name: 'behind two tabs', lines: ['>', '>'], at: 2, typed: '>>A', apart: null },
  { name: 'behind a word and a tab', lines: ['x', '>'], at: 2, typed: 'x>A', apart: null },
  { name: 'between words', lines: ['x>', '>y'], at: 2, typed: 'x>A>y', apart: null },
  { name: 'in front of words', lines: ['x>', 'y>'], at: 0, typed: 'Ax>y>', apart: ['Ax>', 'y>'] },
] as const;

describe('an undo of one of two joins keeps the joined tab or picture', () => {
  for (const { name, lines, at, typed, apart } of CASES)
    for (const ids of ORDERS)
      for (const first of ['alice', 'bob'] as const)
        test(`${name}, ${first} first, client IDs ${Object.values(ids).join(', ')}`, async () => {
          const room = await joinedTwice([...lines, 'end'], ids);
          room.type(room.carol, 0, at, 'A');
          room.exchange();
          room.expectLines([typed, 'end']);
          room.step(room[first], 'undo');
          room.exchange();
          room.expectLines([typed, 'end']);
          room.step(room[first], 'redo');
          room.exchange();
          room.expectLines([typed, 'end']);
          if (!apart) return;
          room.step(room.alice, 'undo');
          room.step(room.bob, 'undo');
          room.exchange();
          room.expectLines([...apart, 'end']);
        });

  for (const ids of ORDERS)
    test(`a deleted tab stays away, client IDs ${Object.values(ids).join(', ')}`, async () => {
      const room = await joinedTwice(['>', '>', 'end'], ids);
      room.remove(room.carol, 0, 1, 2);
      room.exchange();
      room.expectLines(['>', 'end']);
      room.step(room.alice, 'undo');
      room.exchange();
      room.expectLines(['>', 'end']);
    });
});

describe('a picture deleted after a repeated join goes away and no text shows twice', () => {
  for (const ids of ORDERS)
    test(`client IDs ${Object.values(ids).join(', ')}`, async () => {
      const room = await openRoom('picture-after-repeated-join', ['a*b*', 'c*d', 'end'], ids);
      const { alice, bob, carol } = room;
      const then = (act: () => void, lines: readonly string[]): void => {
        act();
        room.exchange();
        room.expectLines([...lines, 'end']);
      };
      then(() => room.join(alice, 0), ['a*b*c*d']);
      then(() => room.type(bob, 0, 5, 'A'), ['a*b*cA*d']);
      then(() => room.step(alice, 'undo'), ['a*b*', 'cA*d']);
      then(() => room.join(alice, 0), ['a*b*cA*d']);
      then(() => room.step(alice, 'undo'), ['a*b*', 'cA*d']);
      then(() => room.type(carol, 1, 0, 'B'), ['a*b*', 'BcA*d']);
      then(() => room.split(carol, 1, 1), ['a*b*', 'B', 'cA*d']);
      then(() => room.step(alice, 'redo'), ['a*b*', 'BcA*d']);
      then(() => room.type(carol, 0, 3, 'C'), ['a*bC*', 'BcA*d']);
      then(() => room.remove(carol, 1, 3, 4), ['a*bC*', 'BcAd']);
    });
});
