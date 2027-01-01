/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A participant types in a w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) while another one splits it at
// its start. The typed w:t (CT_Text, §17.3.3.31) stays in the first paragraph and shows in the
// second, so the first one looks empty. Joins on both sides of it must keep the text.
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import {
  THREE_PEER_ORDERS,
  caret,
  converged,
  lines,
  registerEditorDOM,
  room,
  savedXml,
  typeAt,
  type Order,
  type Room,
} from './document-empty-join-support';

registerEditorDOM();
afterEach(() => setSystemTime());

/** Keep each edit a step of its own in the undo history. */
function nextStep() {
  setSystemTime(new Date(Date.now() + 5000));
}

/** Press Backspace at the start of the paragraph after paragraph `index`. */
function backspaceAfter(editor: Room['alice'], index: number) {
  caret(editor, index + 1, 0);
  const before = lines(editor).length;
  editor.surface!.deleteBackward();
  expect(lines(editor)).toHaveLength(before - 1);
}

function deliver(r: Room) {
  r.sync();
  r.deliverCarol();
  r.sync();
  r.deliverCarol('bob');
  r.sync();
  nextStep();
}

async function check(r: Room, expected: readonly string[]) {
  deliver(r);
  expect(await converged(r)).toEqual([...expected]);
  expect(lines(r.carol!)).toEqual([...expected]);
  const late = await r.late();
  expect(lines(late)).toEqual([...expected]);
  expect(await savedXml(late)).toBe(await savedXml(r.alice));
}

/** Bob types `Q` in `de` while Carol presses Enter in front of it. */
async function openSplitRoom(order: Order, at: number, separated: readonly string[]) {
  const r = await room(order, ['abc', 'de', 'end'], true);
  typeAt(r.bob, 1, at, 'Q');
  caret(r.carol!, 1, 0);
  expect(r.carol!.exec({ type: 'splitParagraph' }).ok).toBe(true);
  deliver(r);
  expect(lines(r.alice)).toEqual([...separated]);
  return r;
}

for (const order of Object.keys(THREE_PEER_ORDERS) as Order[]) {
  describe(`${order}: joins on both sides of a paragraph that looks empty`, () => {
    for (const { at, text } of [
      { at: 1, text: 'dQe' },
      { at: 2, text: 'deQ' },
    ]) {
      test(`keep ${text}, also after undo and redo`, async () => {
        const r = await openSplitRoom(order, at, ['abc', '', text, 'end']);
        try {
          r.concurrently(
            () => backspaceAfter(r.alice, 1),
            () => backspaceAfter(r.bob, 0)
          );
          const joined = [`abc${text}`, 'end'];
          await check(r, joined);
          for (const author of [r.alice, r.bob]) {
            expect(author.exec({ type: 'undo' }).ok).toBe(true);
            await check(r, ['abc', text, 'end']);
            expect(author.exec({ type: 'redo' }).ok).toBe(true);
            await check(r, joined);
          }
          typeAt(r.carol!, 0, 3, 'Z');
          await check(r, [`abcZ${text}`, 'end']);
        } finally {
          r.close();
        }
      });
    }

    test('keep the text when a third participant joins the next paragraph', async () => {
      const r = await openSplitRoom(order, 1, ['abc', '', 'dQe', 'end']);
      try {
        backspaceAfter(r.carol!, 2);
        r.concurrently(
          () => backspaceAfter(r.alice, 1),
          () => backspaceAfter(r.bob, 0)
        );
        await check(r, ['abcdQeend']);
      } finally {
        r.close();
      }
    });

    test('keep text typed in the paragraph that looks empty while another joins it', async () => {
      const r = await openSplitRoom(order, 1, ['abc', '', 'dQe', 'end']);
      try {
        r.concurrently(
          () => typeAt(r.alice, 1, 0, 'Z'),
          () => backspaceAfter(r.bob, 0)
        );
        await check(r, ['abcZ', 'dQe', 'end']);
      } finally {
        r.close();
      }
    });
  });
}
