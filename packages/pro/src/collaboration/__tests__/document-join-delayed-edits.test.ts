/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, spyOn, test } from 'bun:test';
import * as Y from 'yjs';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import {
  PACKAGE_NODES_KEY,
  NODE_JOINED_AFTER_FIELD,
  nodeRecordJoinedAfter,
  nodeRecordTombstoned,
} from '../document/schema';
import { collectKind, loadPackage, nodeText } from './document-support';
import {
  ORDERS,
  THREE_PEER_ORDERS,
  type Order,
  type Room,
  registerEditorDOM,
  room,
  paragraphs,
  lines,
  savedXml,
  converged,
  caret,
  typeAt,
  joinAfter,
  undoRedo,
} from './document-empty-join-support';

registerEditorDOM();

function backspace(r: Room, index: number) {
  caret(r.bob, index, 0);
  r.bob.surface!.deleteBackward();
  r.sync();
}

function bold(editor: DocxEditorInstance, offset: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset: offset + 1 },
  });
  expect(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
}

for (const order of Object.keys(ORDERS) as Order[]) {
  // Bold (w:b, CT_OnOff, ECMA-376 Part 1 §17.3.2.1) adopts the first character
  // before the second update arrives. Both digits must stay in their original order.
  for (const start of ['Cost ', ''])
    for (const separate of [false, true])
      for (const edit of ['bold', 'prefix', 'split']) {
        const scope = separate ? 'two paragraphs' : 'one paragraph';
        test(`${order}: ${edit} after "${start}1" keeps delayed digits in order across ${scope}`, async () => {
          const r = await room(order, separate ? [start, '', '', 'D'] : [start, '', 'D']);
          try {
            r.pause();
            typeAt(r.alice, 1, 0, '1');
            r.sync();
            const first = Y.encodeStateAsUpdate(r.aliceDoc);
            typeAt(r.alice, separate ? 2 : 1, separate ? 0 : 1, '0');
            r.sync();
            backspace(r, 1);
            if (separate) backspace(r, 1);
            Y.applyUpdate(r.bobDoc, first, 'relay');
            r.sync();
            expect(lines(r.bob)).toEqual([start + '1', 'D']);
            if (edit === 'bold') bold(r.bob, start.length);
            else if (edit === 'prefix') typeAt(r.bob, 0, 0, '!');
            else {
              caret(r.bob, 0, start.length);
              expect(r.bob.exec({ type: 'splitParagraph' }).ok).toBe(true);
            }
            r.sync();
            r.resume();
            r.sync();
            const expected =
              edit === 'split'
                ? [start, '10', 'D']
                : [(edit === 'prefix' ? '!' : '') + start + '10', 'D'];
            expect(await converged(r)).toEqual(expected);
            expect(await savedXml(await r.late())).toBe(await savedXml(r.bob));
            await undoRedo(r, [start + '10', 'D'], expected);
          } finally {
            r.close();
          }
        });
      }

  // Removing the extra paragraphs when clearing a cell (w:tc, CT_Tc, §17.4.65)
  // discards concurrent typing there. A cell replacement does not join that text.
  for (const action of ['delete', 'replace'])
    for (const carry of [false, true])
      test(`${order}: ${action} in a cell with an empty boundary, earlier join ${carry}`, async () => {
        const { selectCellRectangle } =
          await import('../../../../core/src/editor/__tests__/paginated-surface-fixtures.ts');
        const td = (...values: string[]) => '<w:tc>' + paragraphs(values) + '</w:tc>';
        const body =
          paragraphs(['before']) +
          '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
          '<w:tr>' +
          (carry ? td('A1', '', 'A1b') : td('', 'A1b')) +
          td('B1') +
          '</w:tr><w:tr>' +
          td('A2') +
          td('B2') +
          '</w:tr></w:tbl>' +
          paragraphs(['after']) +
          '<w:sectPr/>';
        const r = await room(order, [], false, body);
        try {
          if (carry) backspace(r, 3);
          r.concurrently(
            () => typeAt(r.alice, 2, 3, '-p'),
            () => {
              selectCellRectangle(r.bob.surface!, { row: 0, column: 0 }, { row: 1, column: 1 });
              if (action === 'delete') r.bob.surface!.deleteForward();
              else r.bob.surface!.type('MK');
            }
          );
          const cell = async (e: DocxEditorInstance) =>
            nodeText(collectKind(loadPackage(new Uint8Array(await e.save())), 'tableCell')[0]!);
          const expected = action === 'delete' ? '' : 'MK';
          for (const editor of [r.alice, r.bob, await r.late()])
            expect(await cell(editor)).toBe(expected);
          expect(r.bob.exec({ type: 'undo' }).ok).toBe(true);
          r.sync();
          expect(await cell(r.bob)).toBe((carry ? 'A1' : '') + 'A1b-p');
          expect(r.bob.exec({ type: 'redo' }).ok).toBe(true);
          r.sync();
          expect(await cell(r.bob)).toBe(expected);
        } finally {
          r.close();
        }
      });

  // Receive one digit and edit the visible text before receiving the other
  // digits. The first visible digit can be either side of the removed break.
  // A second joined paragraph can also depend on an already adopted copy.
  for (const start of ['A', ''])
    for (const digits of ['10', '01', '102'])
      for (const append of [false, true])
        for (const edit of ['bold', 'prefix']) {
          const label = `${order}: ${edit} after receiving ${digits[0]} of ${digits} at "${start}", append ${append}`;
          test(label, async () => {
            const r = await room(order, [start, ...Array<string>(digits.length - 1).fill(''), 'D']);
            try {
              r.pause();
              const write = (digit: string) => {
                const index = Number(digit);
                typeAt(r.alice, index, index === 0 ? start.length : 0, digit);
                r.sync();
              };
              write(digits[0]!);
              const first = Y.encodeStateAsUpdate(r.aliceDoc);
              for (const digit of digits.slice(1)) write(digit);
              for (let step = 1; step < digits.length; step++) backspace(r, 1);
              if (append) backspace(r, 1);
              Y.applyUpdate(r.bobDoc, first, 'relay');
              r.sync();
              const withSuffix = (value: string) => (append ? [value + 'D'] : [value, 'D']);
              expect(lines(r.bob)).toEqual(withSuffix(start + digits[0]));
              if (edit === 'bold') bold(r.bob, start.length);
              else typeAt(r.bob, 0, 0, '!');
              r.sync();
              r.resume();
              r.sync();
              const ordered = start + (digits.length === 2 ? '01' : '012');
              // A prefix before the first received character stays beside it.
              const before = start ? 0 : Number(digits[0]);
              const value =
                edit === 'bold' ? ordered : ordered.slice(0, before) + '!' + ordered.slice(before);
              const expected = withSuffix(value);
              expect(await converged(r)).toEqual(expected);
              expect(await savedXml(await r.late())).toBe(await savedXml(r.bob));
              await undoRedo(r, withSuffix(ordered), expected);
              // A subsequent local edit reads the order the user saw.
              typeAt(r.bob, 0, value.indexOf('1') + 1, '-');
              r.sync();
              expect(await converged(r)).toEqual(withSuffix(value.replace('1', '1-')));
            } finally {
              r.close();
            }
          });
        }

  for (const append of [false, true])
    test(`${order}: typing on both sides of the break keeps its order, append ${append}`, async () => {
      const r = await room(order, ['A', '', 'D']);
      try {
        r.concurrently(
          () => {
            typeAt(r.alice, 0, 1, '1');
            typeAt(r.alice, 1, 0, '0');
          },
          () => {
            backspace(r, 1);
            if (append) backspace(r, 1);
          }
        );
        const expected = append ? ['A10D'] : ['A10', 'D'];
        expect(await converged(r)).toEqual(expected);
        expect(lines(await r.late())).toEqual(expected);
        await undoRedo(r, append ? ['A10', 'D'] : ['A1', '0', 'D'], expected);
      } finally {
        r.close();
      }
    });
}

for (const order of Object.keys(THREE_PEER_ORDERS) as Order[])
  for (const early of [false, true])
    test(`${order}: undo returns edited text with unseen typing, early delivery ${early}`, async () => {
      const r = await room(order, ['A', '', 'D'], true);
      try {
        typeAt(r.carol!, 1, 0, 'Z');
        r.sync();
        r.concurrently(
          () => typeAt(r.alice, 1, 0, 'XY'),
          () => joinAfter(r.bob, 0)
        );
        expect(await converged(r)).toEqual(['AXY', 'D']);
        typeAt(r.alice, 0, 2, '!');
        r.sync();
        expect(await converged(r)).toEqual(['AX!Y', 'D']);
        // The author's undo and redo can replace Yjs items. The restored edit
        // still belongs to the same visible text when Bob undoes his join.
        for (const type of ['undo', 'redo'] as const) {
          expect(r.alice.exec({ type }).ok).toBe(true);
          r.sync();
          expect(await converged(r)).toEqual([type === 'undo' ? 'AXY' : 'AX!Y', 'D']);
        }
        if (early) r.deliverCarol();
        r.sync();
        expect(r.bob.exec({ type: 'undo' }).ok).toBe(true);
        r.sync();
        r.deliverCarol();
        r.sync();
        const right =
          THREE_PEER_ORDERS[order].alice < THREE_PEER_ORDERS[order].carol ? 'X!YZ' : 'ZX!Y';
        expect(await converged(r)).toEqual(['A', right, 'D']);
        expect(lines(r.carol!)).toEqual(['A', right, 'D']);
        expect(lines(await r.late())).toEqual(['A', right, 'D']);
        typeAt(r.alice, 0, 1, 'a');
        typeAt(r.bob, 1, right.length, 'b');
        r.sync();
        r.deliverCarol();
        r.sync();
        expect(await converged(r)).toEqual(['Aa', right + 'b', 'D']);
        expect(lines(r.carol!)).toEqual(['Aa', right + 'b', 'D']);
      } finally {
        r.close();
      }
    });

test('an unrelated keystroke does not revisit the paragraphs in a chain of joins', async () => {
  const n = 32;
  const r = await room('Alice first', ['word', ...Array<string>(n).fill(''), 'Hi']);
  try {
    r.concurrently(
      () => {
        for (let i = 1; i <= n; i++) typeAt(r.alice, i, 0, 'X');
      },
      () => {
        for (let i = n; i > 0; i--) backspace(r, i);
      }
    );
    expect(lines(r.alice)).toEqual(['word' + 'X'.repeat(n), 'Hi']);
    const nodes = r.aliceRecords.getMap<Y.Map<unknown>>(PACKAGE_NODES_KEY);
    const removed = new Set(
      [...nodes].filter(([, record]) => nodeRecordTombstoned(record)).map(([id]) => id)
    );
    expect(removed.size).toBeGreaterThanOrEqual(n);
    const reads = spyOn(nodes, 'get');
    try {
      typeAt(r.alice, 1, 2, 'a');
      r.sync();
      caret(r.alice, 1, 3);
      r.alice.surface!.deleteBackward();
      r.sync();
      typeAt(r.alice, 1, 2, 'b');
      r.sync();
      reads.mockClear();
      typeAt(r.alice, 1, 3, 'c');
      r.sync();
      expect(reads.mock.calls.filter(([id]) => removed.has(id))).toHaveLength(0);
    } finally {
      reads.mockRestore();
    }
  } finally {
    r.close();
  }
});

test('a boundary change also refreshes the left side before any typing arrives on the right', async () => {
  const r = await room('Bob first', ['A', '', 'D']);
  try {
    r.concurrently(
      () => typeAt(r.alice, 0, 1, '0'),
      () => {
        backspace(r, 1);
        backspace(r, 1);
      }
    );
    expect(await converged(r)).toEqual(['A0D']);
    const nodes = r.aliceRecords.getMap<Y.Map<unknown>>(PACKAGE_NODES_KEY);
    const record = [...nodes.values()].find((node) => nodeRecordJoinedAfter(node)?.identity);
    if (!record) throw new Error('Missing recorded position');
    const original = record.get(NODE_JOINED_AFTER_FIELD);
    for (const [value, expected] of [
      ['invalid', 'AD0'],
      [original, 'A0D'],
    ] as const) {
      record.set(NODE_JOINED_AFTER_FIELD, value);
      r.sync();
      expect(await converged(r)).toEqual([expected]);
      expect(lines(await r.late())).toEqual([expected]);
    }
  } finally {
    r.close();
  }
});

for (const order of Object.keys(ORDERS) as Order[])
  for (const author of ['alice', 'bob'] as const)
    for (const separate of [false, true])
      for (const extra of [false, true]) {
        const label = `${order}: ${author} splits displaced typing, separate keys ${separate}, extra break ${extra}`;
        test(label, async () => {
          const r = await room(order, extra ? ['', '', 'DE'] : ['', 'DE']);
          try {
            r.concurrently(
              () => {
                if (separate) {
                  typeAt(r.alice, 0, 0, '0');
                  r.sync();
                  typeAt(r.alice, 0, 1, '1');
                } else typeAt(r.alice, 0, 0, '01');
                if (extra) typeAt(r.alice, 1, 0, '23');
              },
              () => {
                backspace(r, 1);
                if (extra) backspace(r, 1);
              }
            );
            const suffix = extra ? '123DE' : '1DE';
            expect(await converged(r)).toEqual(['0' + suffix]);
            const editor = r[author];
            caret(editor, 0, 1);
            expect(editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
            r.sync();
            expect(await converged(r)).toEqual(['0', suffix]);
            expect(await savedXml(await r.late())).toBe(await savedXml(r.bob));
            for (const type of ['undo', 'redo'] as const) {
              expect(editor.exec({ type }).ok).toBe(true);
              r.sync();
              expect(await converged(r)).toEqual(type === 'undo' ? ['0' + suffix] : ['0', suffix]);
            }
            typeAt(editor, 0, 1, 'a');
            r.sync();
            typeAt(editor, 1, 0, 'b');
            r.sync();
            expect(await converged(r)).toEqual(['0a', 'b' + suffix]);
          } finally {
            r.close();
          }
        });
      }

// Splitting a paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) moves its
// suffix. A delayed insert across a removed break stays after that suffix.
// The expected text comes from the original paragraph order, before delivery.
for (const order of Object.keys(ORDERS) as Order[])
  for (const start of ['', 'A'])
    for (const append of [false, true])
      for (const step of ['split before', 'split inside', 'move', 'next join'])
        for (const next of ['', '3']) {
          const label = `${order}: ${step} after "${start}12", delayed "${next}x", append ${append}`;
          test(label, async () => {
            const move = step === 'move';
            const another = step === 'next join';
            const initial = [start, '', 'DE'];
            if (move) initial.unshift('P');
            if (another) initial.splice(2, 0, '');
            const r = await room(order, initial);
            try {
              const index = move ? 1 : 0;
              r.pause();
              typeAt(r.alice, index, start.length, '12');
              r.sync();
              const first = Y.encodeStateAsUpdate(r.aliceDoc);
              if (next) {
                typeAt(r.alice, index, start.length + 2, next);
                r.sync();
              }
              typeAt(r.alice, index + 1, 0, 'x');
              r.sync();
              if (another) typeAt(r.alice, index + 2, 0, 'y');
              r.sync();
              backspace(r, index + 1);
              if (!another && append) backspace(r, index + 1);
              Y.applyUpdate(r.bobDoc, first, 'relay');
              r.sync();
              const tail = (s: string) => (append ? [s + 'DE'] : [s, 'DE']);
              expect(lines(r.bob)[index]).toBe(start + '12' + (append && !another ? 'DE' : ''));

              const joined = start + '12' + next + 'x';
              let expected: string[];
              let undone: string[];
              if (move) {
                backspace(r, 1);
                expected = tail('P' + joined);
                undone = ['P', ...tail(joined)];
              } else if (another) {
                backspace(r, 1);
                if (append) backspace(r, 1);
                expected = tail(joined + 'y');
                undone = append ? [joined + 'y', 'DE'] : [joined, 'y', 'DE'];
              } else {
                const offset = start.length + (step === 'split inside' ? 1 : 0);
                caret(r.bob, 0, offset);
                expect(r.bob.exec({ type: 'splitParagraph' }).ok).toBe(true);
                r.sync();
                expected = [joined.slice(0, offset), ...tail(joined.slice(offset))];
                undone = tail(joined);
              }
              r.resume();
              r.sync();
              expect(await converged(r)).toEqual(expected);
              expect(await savedXml(await r.late())).toBe(await savedXml(r.bob));
              await undoRedo(r, undone, expected);
            } finally {
              r.close();
            }
          });
        }

// An edit to the joined text adopts the visible characters. Preserve the
// original boundary for a peer who has only seen the two separate paragraphs.
for (const order of Object.keys(ORDERS) as (keyof typeof ORDERS)[]) {
  for (const action of ['split', 'join'])
    test(`${order}: a ${action} keeps delayed typing before adopted text`, async () => {
      const r = await room(order, ['A', '', 'D']);
      try {
        r.pause();
        typeAt(r.alice, 1, 0, '12');
        r.sync();
        const first = Y.encodeStateAsUpdate(r.aliceDoc);
        typeAt(r.alice, 0, 1, 'x');
        r.sync();
        backspace(r, 1);
        Y.applyUpdate(r.bobDoc, first, 'relay');
        r.sync();
        expect(lines(r.bob)).toEqual(['A12', 'D']);
        typeAt(r.bob, 0, 1, '!');
        r.sync();
        expect(lines(r.bob)).toEqual(['A!12', 'D']);
        if (action === 'split') {
          caret(r.bob, 0, 3);
          expect(r.bob.exec({ type: 'splitParagraph' }).ok).toBe(true);
          r.sync();
        } else backspace(r, 1);
        r.resume();
        r.sync();
        // Both inserts follow A. The client IDs order the tie before 12.
        const left = ORDERS[order].alice < ORDERS[order].bob ? 'Ax!' : 'A!x';
        const expected = action === 'split' ? [left + '1', '2', 'D'] : [left + '12D'];
        expect(await converged(r)).toEqual(expected);
        expect(await savedXml(await r.late())).toBe(await savedXml(r.bob));
        await undoRedo(r, [left + '12', 'D'], expected);
      } finally {
        r.close();
      }
    });

  for (const first of [1, 2])
    for (const edit of [false, true])
      test(`${order}: receiving paragraph ${first} first, edit ${edit}, then split before the rest arrives`, async () => {
        const r = await room(order, ['A', '', '', 'D']);
        try {
          r.pause();
          typeAt(r.alice, 0, 1, '12');
          r.sync();
          const type = (index: number) => {
            typeAt(r.alice, index, 0, index === 1 ? 'x' : 'y');
            r.sync();
          };
          type(first);
          const partial = Y.encodeStateAsUpdate(r.aliceDoc);
          type(3 - first);
          backspace(r, 1);
          backspace(r, 1);
          Y.applyUpdate(r.bobDoc, partial, 'relay');
          r.sync();
          expect(lines(r.bob)).toEqual([first === 1 ? 'A12x' : 'A12y', 'D']);
          if (edit) {
            typeAt(r.bob, 0, 2, '!');
            r.sync();
          }
          caret(r.bob, 0, 2);
          expect(r.bob.exec({ type: 'splitParagraph' }).ok).toBe(true);
          r.sync();
          r.resume();
          r.sync();
          const right = edit ? '!2xy' : '2xy';
          const expected = ['A1', right, 'D'];
          expect(await converged(r)).toEqual(expected);
          expect(await savedXml(await r.late())).toBe(await savedXml(r.bob));
          await undoRedo(r, ['A1' + right, 'D'], expected);
        } finally {
          r.close();
        }
      });
}

// Alice and Carol continue the same left-hand text while Bob edits the joined
// paragraph. Their updates can arrive on opposite sides of Bob's copy of xy.
// A live reader and a fresh reader must show both continuations before xy.
for (const order of Object.keys(THREE_PEER_ORDERS) as Order[])
  for (const delivery of ['Alice only', 'Alice then Carol', 'Carol then Alice']) {
    const withCarol = delivery !== 'Alice only';
    if (!withCarol && !(order in ORDERS)) continue;
    for (const action of ['bold', 'join', 'split']) {
      const label = `${order}: continue the left text after ${action}, deliver ${delivery}`;
      test(label, async () => {
        const r = await room(order, ['A', '', 'DE'], withCarol);
        try {
          r.pause();
          typeAt(r.alice, 0, 1, '12');
          r.sync();
          if (withCarol) {
            Y.applyUpdate(r.carolDoc!, Y.encodeStateAsUpdate(r.aliceDoc), 'relay');
            r.sync();
            typeAt(r.carol!, 0, 3, 'C');
            r.sync();
          }
          typeAt(r.alice, 1, 0, 'xy');
          r.sync();
          const seen = Y.encodeStateAsUpdate(r.aliceDoc);
          typeAt(r.alice, 0, 3, '3');
          r.sync();
          backspace(r, 1);
          Y.applyUpdate(r.bobDoc, seen, 'relay');
          r.sync();
          expect(lines(r.bob)).toEqual(['A12xy', 'DE']);
          if (action === 'bold') bold(r.bob, 1);
          else if (action === 'join') backspace(r, 1);
          else {
            caret(r.bob, 0, 4);
            expect(r.bob.exec({ type: 'splitParagraph' }).ok).toBe(true);
          }
          r.sync();
          if (delivery === 'Carol then Alice') {
            Y.applyUpdate(r.bobDoc, Y.encodeStateAsUpdate(r.carolDoc!), 'relay');
            r.sync();
          }
          r.resume();
          const ids = THREE_PEER_ORDERS[order];
          const left = 'A12' + (!withCarol ? '3' : ids.alice < ids.carol ? '3C' : 'C3');
          const whole = [left + 'xy', 'DE'];
          const expected =
            action === 'split'
              ? [left + 'x', 'y', 'DE']
              : action === 'join'
                ? [left + 'xyDE']
                : whole;
          for (const step of ['merge', 'undo', 'redo'] as const) {
            if (step !== 'merge') expect(r.bob.exec({ type: step }).ok).toBe(true);
            r.sync();
            r.deliverCarol();
            r.sync();
            const wanted = step === 'undo' ? whole : expected;
            expect(await converged(r)).toEqual(wanted);
            if (withCarol) expect(lines(r.carol!)).toEqual(wanted);
            expect(await savedXml(await r.late())).toBe(await savedXml(r.bob));
          }
        } finally {
          r.close();
        }
      });
    }
  }

for (const order of Object.keys(ORDERS) as Order[])
  for (const leftFirst of [true, false])
    for (const append of [true, false])
      test(`${order}: restore the left anchor after a split, left first ${leftFirst}, append ${append}`, async () => {
        const r = await room(order, ['', '', 'DE']);
        try {
          r.pause();
          const write = (left: boolean) => {
            typeAt(r.alice, left ? 0 : 1, 0, left ? '12' : 'xy');
            r.sync();
            return Y.encodeStateAsUpdate(r.aliceDoc);
          };
          const first = write(leftFirst);
          const second = write(!leftFirst);
          typeAt(r.alice, 0, 2, '3');
          r.sync();
          backspace(r, 1);
          if (append) backspace(r, 1);
          const tail = (last: string) => (append ? [last + 'DE'] : [last, 'DE']);
          Y.applyUpdate(r.bobDoc, first, 'relay');
          r.sync();
          expect(lines(r.bob)).toEqual(tail(leftFirst ? '12' : 'xy'));
          bold(r.bob, 0);
          r.sync();
          Y.applyUpdate(r.bobDoc, second, 'relay');
          r.sync();
          expect(lines(r.bob)).toEqual(tail('12xy'));
          caret(r.bob, 0, 1);
          expect(r.bob.exec({ type: 'splitParagraph' }).ok).toBe(true);
          r.sync();
          r.resume();
          r.sync();
          const expected = ['1', ...tail('23xy')];
          expect(await converged(r)).toEqual(expected);
          expect(lines(await r.late())).toEqual(expected);
          await undoRedo(r, tail('123xy'), expected);
        } finally {
          r.close();
        }
      });

// A first delivery can end inside a word. When Bob removes the next break
// (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22), keep the rest of that word together.
// A prior join can leave a sibling or a nested source at the same position.
for (const order of Object.keys(ORDERS) as Order[])
  for (const start of ['A', ''])
    for (const path of ['direct', 'sibling', 'nested'])
      for (const format of ['none', 'before', 'after']) {
        const label = `${order}: continue a ${path} join into ${start || 'blank'}, bold ${format}`;
        test(label, async () => {
          const index = path === 'direct' ? 1 : 2;
          const r = await room(
            order,
            index === 1 ? [start, '', '', 'D'] : [start, '', '', '', 'D']
          );
          try {
            r.pause();
            typeAt(r.alice, index, 0, 'X');
            r.sync();
            const first = Y.encodeStateAsUpdate(r.aliceDoc);
            typeAt(r.alice, index, 1, 'Y');
            r.sync();
            typeAt(r.alice, index + 1, 0, 'Z');
            r.sync();
            if (index === 2) {
              typeAt(r.alice, 1, 0, 'U');
              r.sync();
              backspace(r, path === 'nested' ? 2 : 1);
            }
            backspace(r, 1);
            Y.applyUpdate(r.bobDoc, first, 'relay');
            r.sync();
            expect(lines(r.bob)).toEqual([start + 'X', '', 'D']);
            if (format === 'before') {
              bold(r.bob, start.length);
              r.sync();
            }
            backspace(r, 1);
            if (format === 'after') {
              bold(r.bob, start.length);
              r.sync();
            }
            expect(lines(r.bob)).toEqual([start + 'X', 'D']);
            r.resume();
            r.sync();
            const prefix = start + (index === 1 ? '' : 'U');
            const joined = [prefix + 'XYZ', 'D'];
            const undone = format === 'after' ? joined : [prefix + 'XY', 'Z', 'D'];
            expect(await converged(r)).toEqual(joined);
            expect(await savedXml(await r.late())).toBe(await savedXml(r.bob));
            await undoRedo(r, undone, joined);
            expect(await savedXml(await r.late())).toBe(await savedXml(r.bob));
          } finally {
            r.close();
          }
        });
      }

// An empty source can share a boundary with one whose word arrived earlier.
// Removing the next break (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) must not
// separate those sources or change the order of the letters already on screen.
for (const order of Object.keys(ORDERS) as Order[])
  for (const start of ['A', ''])
    for (const delayed of [false, true]) {
      test(`${order}: keep visible digits at a shared boundary in "${start}", delayed ${delayed}`, async () => {
        const r = await room(order, [start, '', '', '']);
        try {
          r.pause();
          typeAt(r.alice, 0, start.length, '1');
          r.sync();
          typeAt(r.alice, 2, 0, '2');
          r.sync();
          const seen = Y.encodeStateAsUpdate(r.aliceDoc);
          if (delayed) {
            typeAt(r.alice, 1, 0, 'X');
            r.sync();
            typeAt(r.alice, 3, 0, 'Z');
            r.sync();
          }
          backspace(r, 1);
          backspace(r, 1);
          if (delayed) Y.applyUpdate(r.bobDoc, seen, 'relay');
          else r.resume();
          r.sync();
          const visible = [start + '12', ''];
          expect(lines(r.bob)).toEqual(visible);
          if (!delayed) expect(await converged(r)).toEqual(visible);
          backspace(r, 1);
          expect(lines(r.bob)).toEqual([start + '12']);
          if (delayed) r.resume();
          r.sync();
          const joined = [start + (delayed ? '1X2Z' : '12')];
          expect(await converged(r)).toEqual(joined);
          expect(await savedXml(await r.late())).toBe(await savedXml(r.bob));
          await undoRedo(r, delayed ? [start + '1X2', 'Z'] : visible, joined);
        } finally {
          r.close();
        }
      });
    }

// The first packet can also fill an entire paragraph before it moves. Its
// continuation still precedes every paragraph subsequently joined after it.
for (const order of Object.keys(ORDERS) as Order[])
  for (const plan of ['123', '213', '321'])
    for (const edit of ['join', 'bold', 'split']) {
      const first = plan === '123' ? 2 : 1;
      test(`${order}: keep a moved word together across breaks ${plan}, ${edit}`, async () => {
        const r = await room(order, ['A', '', '', '', 'D']);
        try {
          const values = ['0', 'X', 'Y', 'Z'];
          const send = (index: number, value: string) => {
            typeAt(r.alice, index, lines(r.alice)[index]!.length, value);
            r.sync();
          };
          r.pause();
          send(0, '0');
          send(first, values[first]!);
          const partial = Y.encodeStateAsUpdate(r.aliceDoc);
          for (const i of [1, 2, 3]) if (i !== first) send(i, values[i]!);
          send(0, '9');
          send(first, '!');
          const active = [0, 1, 2, 3];
          for (const [step, id] of Array.from(plan, Number).entries()) {
            const index = active.indexOf(id);
            backspace(r, index);
            active.splice(index, 1);
            if (step === 0) {
              Y.applyUpdate(r.bobDoc, partial, 'relay');
              r.sync();
            }
          }
          expect(lines(r.bob)).toEqual(['A0' + values[first], 'D']);
          if (edit === 'bold') bold(r.bob, 1);
          if (edit === 'split') {
            caret(r.bob, 0, 2);
            expect(r.bob.exec({ type: 'splitParagraph' }).ok).toBe(true);
          }
          r.sync();
          r.resume();
          r.sync();
          const left = first === 2 ? 'A09X' : 'A09';
          const right = first === 2 ? 'Y!Z' : 'X!YZ';
          const whole = [left + right, 'D'];
          const joined = edit === 'split' ? [left, right, 'D'] : whole;
          const previous =
            plan === '321' ? ['A09', right, 'D'] : [left + right.slice(0, -1), 'Z', 'D'];
          expect(await converged(r)).toEqual(joined);
          expect(await savedXml(await r.late())).toBe(await savedXml(r.bob));
          await undoRedo(r, edit === 'join' ? previous : whole, joined);
        } finally {
          r.close();
        }
      });
    }
