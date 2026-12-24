/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Text in a joined w:p (CT_P, ECMA-376 §17.3.1.22) can still receive
// a peer's w:t (CT_Text, §17.3.3.31) after its own destination moves.
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import {
  ORDERS,
  THREE_PEER_ORDERS,
  caret,
  converged,
  joinAfter,
  lines,
  registerEditorDOM,
  room,
  savedXml,
  typeAt,
  type Order,
  type Room,
} from './document-empty-join-support';

registerEditorDOM();

// Keep each join separate from typing in that participant's undo history.
function nextStep() {
  setSystemTime(new Date(Date.now() + 5000));
}
afterEach(() => setSystemTime());

async function check(r: Room, expected: string[]) {
  r.sync();
  if (r.carol) {
    r.deliverCarol();
    r.sync();
    expect(lines(r.carol)).toEqual(expected);
  }
  expect(await converged(r)).toEqual(expected);
  const late = await r.late();
  expect(lines(late)).toEqual(expected);
  expect(await savedXml(late)).toBe(await savedXml(r.alice));
}

for (const order of Object.keys(ORDERS) as Order[]) {
  test(`${order}: undo either join when its destination also joined another paragraph`, async () => {
    const r = await room(order, ['A', '', '', 'D']);
    try {
      r.concurrently(
        () => {
          typeAt(r.alice, 2, 0, '7');
          nextStep();
          joinAfter(r.alice, 0);
        },
        () => {
          typeAt(r.bob, 1, 0, '0x');
          nextStep();
          joinAfter(r.bob, 1);
        }
      );
      const joined = ['A0x7', 'D'];
      await check(r, joined);
      for (const [author, separated] of [
        [r.alice, ['A', '0x7', 'D']],
        [r.bob, ['A0x', '7', 'D']],
      ] as const) {
        expect(author.exec({ type: 'undo' }).ok).toBe(true);
        await check(r, [...separated]);
        expect(author.exec({ type: 'redo' }).ok).toBe(true);
        await check(r, joined);
      }
      typeAt(r.alice, 0, 3, '!');
      await check(r, ['A0x!7', 'D']);
    } finally {
      r.close();
    }
  });

  for (const edit of ['continue', 'delete'] as const) {
    test(`${order}: ${edit} the joined text before a peer sends the next paragraph`, async () => {
      const r = await room(order, ['A', '', '', 'D']);
      try {
        r.concurrently(
          () => {
            joinAfter(r.alice, 0);
            typeAt(r.alice, 1, 0, '7');
          },
          () => {
            typeAt(r.bob, 1, 0, '0x');
            nextStep();
            joinAfter(r.bob, 1);
            nextStep();
            if (edit === 'continue') typeAt(r.bob, 1, 2, 'Q');
            else {
              const paragraphId = r.bob.surface!.session.paragraphIds()[1]!;
              r.bob.surface!.setSelection({
                anchor: { paragraphId, offset: 1 },
                head: { paragraphId, offset: 2 },
              });
              expect(r.bob.exec({ type: 'deleteText' }).ok).toBe(true);
            }
          }
        );
        const edited = [edit === 'continue' ? 'A0xQ7' : 'A07', 'D'];
        await check(r, edited);
        expect(r.bob.exec({ type: 'undo' }).ok).toBe(true);
        await check(r, ['A0x7', 'D']);
        expect(r.bob.exec({ type: 'redo' }).ok).toBe(true);
        await check(r, edited);
      } finally {
        r.close();
      }
    });
  }
}

for (const order of Object.keys(THREE_PEER_ORDERS) as Order[]) {
  test(`${order}: undo a split after an offline writer reconnects`, async () => {
    const r = await room(order, ['A', '', '', 'D'], true);
    try {
      typeAt(r.carol!, 2, 0, '7');
      r.concurrently(
        () => joinAfter(r.alice, 0),
        () => {
          typeAt(r.bob, 1, 0, 'XY');
          nextStep();
          joinAfter(r.bob, 1);
        }
      );
      expect(await converged(r)).toEqual(['AXY', 'D']);
      nextStep();
      caret(r.alice, 0, 2);
      expect(r.alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['AX', 'Y', 'D']);

      // Carol's text follows Y through the split. Undo must keep her edit.
      await check(r, ['AX', 'Y7', 'D']);
      expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
      await check(r, ['AXY7', 'D']);
      expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
      await check(r, ['AX', 'Y7', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: three offline joins preserve the order of the original paragraphs`, async () => {
    const r = await room(order, ['A', '', '', '', 'D'], true);
    try {
      typeAt(r.carol!, 2, 0, '2');
      joinAfter(r.carol!, 2);
      r.concurrently(
        () => {
          typeAt(r.alice, 3, 0, '3');
          joinAfter(r.alice, 0);
        },
        () => {
          typeAt(r.bob, 1, 0, '1');
          nextStep();
          joinAfter(r.bob, 1);
        }
      );
      await check(r, ['A123', 'D']);
      expect(r.bob.exec({ type: 'undo' }).ok).toBe(true);
      await check(r, ['A1', '23', 'D']);
      expect(r.bob.exec({ type: 'redo' }).ok).toBe(true);
      await check(r, ['A123', 'D']);
    } finally {
      r.close();
    }
  });
}
