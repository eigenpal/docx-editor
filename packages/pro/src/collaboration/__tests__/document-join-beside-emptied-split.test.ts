/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A participant types in a w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) while another one splits it at
// its start. The typed w:t (CT_Text, §17.3.3.31) stays in the first paragraph and shows in the
// second, so the first one looks empty. Joins on both sides of it must keep the text.
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { collectKind, loadPackage, nodeText } from './document-support';
import {
  THREE_PEER_ORDERS,
  caret,
  converged,
  lines,
  paragraphs,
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

function pressEnter(editor: Room['alice'], index: number, offset: number) {
  caret(editor, index, offset);
  expect(editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
}

const RUN_TAB = '<w:r><w:tab/></w:r>'; // w:tab, CT_Empty, §17.3.3.32
const body = (texts: readonly string[]) =>
  texts
    .map((text) => paragraphs([text]).replaceAll('\t', `</w:t></w:r>${RUN_TAB}<w:r><w:t>`))
    .join('');
const BESIDE_A_TAB = [
  { name: 'typed in front of the tab', text: 'd\te', at: 1, joined: 'abcdQ\te' },
  { name: 'typed at the end', text: 'd\te', at: 3, joined: 'abcd\teQ' },
  { name: 'the tab at the end', text: 'de\t', at: 1, joined: 'abcdQe\t' },
];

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

/** As `check`; the saved paragraphs are compared without their tabs. */
async function checkTab(r: Room, expected: readonly string[]) {
  deliver(r);
  for (const editor of [r.alice, r.bob, r.carol!, await r.late()]) {
    expect(lines(editor)).toEqual([...expected]);
    const saved = loadPackage(new Uint8Array(await editor.save()));
    const texts = collectKind(saved, 'paragraph').map(nodeText);
    expect(texts).toEqual(expected.map((text) => text.replaceAll('\t', '')));
    expect(collectKind(saved, 'tab')).toHaveLength(1);
  }
}

/** Bob types `Q` in `de` while Carol presses Enter in front of it. */
async function openSplitRoom(order: Order, at: number, separated: readonly string[]) {
  const r = await room(order, ['abc', 'de', 'end'], true);
  typeAt(r.bob, 1, at, 'Q');
  pressEnter(r.carol!, 1, 0);
  deliver(r);
  expect(lines(r.alice)).toEqual([...separated]);
  return r;
}

const WRITTEN_AGAIN = [
  { at: 1, typed: 'Q', joined: 'fQg', early: false },
  { at: 1, typed: 'Q', joined: 'fQg', early: true },
  { at: 2, typed: 'Q', joined: 'fgQ', early: false },
  { at: 1, typed: 'QRS', joined: 'fQRSg', early: false },
];

function undo(editor: Room['alice']) {
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
}

function redo(editor: Room['alice']) {
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
}

/** Carol joins the line that shows the typed text while another participant undoes or redoes. */
const WHILE_ANOTHER_JOINS: readonly {
  name: string;
  before: readonly string[];
  steps: readonly ((r: Room) => void)[];
  racing: (r: Room) => void;
  joined: string;
}[] = [
  {
    name: 'undoes a deletion',
    before: ['abc'],
    steps: [
      (r) => backspaceAfter(r.bob, 0),
      (r) => {
        const surface = r.alice.surface!;
        const paragraphId = surface.session.paragraphIds()[1]!;
        surface.setSelection({
          anchor: { paragraphId, offset: 0 },
          head: { paragraphId, offset: 3 },
        });
        surface.deleteBackward();
        expect(lines(r.alice)).toEqual(['abc', '', 'end']);
      },
    ],
    racing: (r) => undo(r.alice),
    joined: 'abcfQg',
  },
  {
    name: 'undoes an Enter in front of the text',
    before: ['abc'],
    steps: [(r) => backspaceAfter(r.bob, 0), (r) => pressEnter(r.alice, 1, 0)],
    racing: (r) => undo(r.alice),
    joined: 'abcfQg',
  },
  {
    name: 'redoes the typing, undone after the join',
    before: ['xy', 'abc'],
    steps: [(r) => backspaceAfter(r.carol!, 1), (r) => undo(r.bob)],
    racing: (r) => (backspaceAfter(r.alice, 1), redo(r.bob)),
    joined: 'xyabcfQg',
  },
  {
    name: 'redoes the typing, undone during the join',
    before: ['xy', 'abc'],
    steps: [(r) => (undo(r.bob), backspaceAfter(r.carol!, 1))],
    racing: (r) => (backspaceAfter(r.alice, 1), redo(r.bob)),
    joined: 'xyabcfQg',
  },
];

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
            undo(author);
            await check(r, ['abc', text, 'end']);
            redo(author);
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

    test('keep the typed text behind the letter it follows when more people join', async () => {
      const r = await room(order, ['xy', 'abc', 'fg', 'end'], true);
      try {
        typeAt(r.bob, 2, 1, 'R');
        pressEnter(r.carol!, 2, 0);
        deliver(r);
        backspaceAfter(r.alice, 1);
        await check(r, ['xy', 'abc', 'fRg', 'end']);
        backspaceAfter(r.carol!, 1);
        r.concurrently(
          () => {},
          () => backspaceAfter(r.bob, 0)
        );
        await check(r, ['xyabcfRg', 'end']);
      } finally {
        r.close();
      }
    });

    for (const { at, typed, joined, early } of WRITTEN_AGAIN)
      test(`keep ${joined} after the typing is undone and redone ${early ? 'before' : 'after'} a join`, async () => {
        const r = await room(order, ['xy', 'abc', 'fg', 'end'], true);
        try {
          typeAt(r.bob, 2, at, typed);
          pressEnter(r.carol!, 2, 0);
          deliver(r);
          if (!early) backspaceAfter(r.carol!, 1);
          deliver(r);
          undo(r.bob);
          deliver(r);
          redo(r.bob);
          deliver(r);
          if (early) backspaceAfter(r.carol!, 1);
          await check(r, ['xy', 'abc', joined, 'end']);
          backspaceAfter(r.alice, 1);
          r.concurrently(
            () => {},
            () => backspaceAfter(r.carol!, 0)
          );
          await check(r, [`xyabc${joined}`, 'end']);
        } finally {
          r.close();
        }
      });

    for (const { name, before, steps, racing, joined } of WHILE_ANOTHER_JOINS)
      test(`keep the typed text in its word when another ${name}`, async () => {
        const r = await room(order, [...before, 'fg', 'end'], true);
        try {
          typeAt(r.bob, before.length, 1, 'Q');
          pressEnter(r.carol!, before.length, 0);
          for (const step of steps) {
            deliver(r);
            r.concurrently(
              () => step(r),
              () => {}
            );
          }
          deliver(r);
          r.concurrently(
            () => racing(r),
            () => backspaceAfter(r.carol!, 0)
          );
          await check(r, [joined, 'end']);
        } finally {
          r.close();
        }
      });

    test('keep the typed text at the end when the next paragraph is split twice', async () => {
      const r = await room(order, ['abc', 'de', 'fg', 'end'], true);
      try {
        typeAt(r.bob, 2, 2, 'Q');
        pressEnter(r.carol!, 2, 0);
        deliver(r);
        backspaceAfter(r.alice, 1);
        pressEnter(r.carol!, 2, 0);
        deliver(r);
        r.concurrently(
          () => backspaceAfter(r.alice, 2),
          () => backspaceAfter(r.bob, 1)
        );
        await check(r, ['abc', 'defgQ', 'end']);
      } finally {
        r.close();
      }
    });

    test('keep the typed text in its word when the joined line is split', async () => {
      const r = await room(order, ['abc', 'de', 'fg', 'end'], true);
      try {
        typeAt(r.bob, 1, 1, 'Q');
        pressEnter(r.carol!, 1, 0);
        deliver(r);
        pressEnter(r.carol!, 0, 1);
        r.concurrently(
          () => {},
          () => backspaceAfter(r.bob, 0)
        );
        deliver(r);
        backspaceAfter(r.carol!, 0);
        r.concurrently(
          () => pressEnter(r.alice, 0, 1),
          () => backspaceAfter(r.bob, 1)
        );
        await check(r, ['abcdQe', '', 'fg', 'end']);
      } finally {
        r.close();
      }
    });

    for (const { name, text, at, joined } of BESIDE_A_TAB)
      test(`keep text and a tab: ${name}`, async () => {
        const r = await room(order, ['abc', '', 'end'], true, body(['abc', text, 'end']));
        try {
          typeAt(r.bob, 1, at, 'Q');
          pressEnter(r.carol!, 1, 0);
          deliver(r);
          r.concurrently(
            () => backspaceAfter(r.alice, 1),
            () => backspaceAfter(r.bob, 0)
          );
          await checkTab(r, [joined, 'end']);
        } finally {
          r.close();
        }
      });
  });
}
