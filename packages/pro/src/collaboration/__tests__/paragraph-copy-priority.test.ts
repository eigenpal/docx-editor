/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { asLogicalId } from '../document/identity.ts';
import { textDeletionsOf } from '../document/paragraph-text-deletions.ts';
import { TextFollow } from '../document/paragraph-text-follow.ts';
import { textMarksOf } from '../document/paragraph-text-marks.ts';

// A w:t character (CT_Text, ECMA-376 Part 1 §17.3.3.31) can have several copies
// in one w:p (CT_P, §17.3.1.22) after concurrent moves and history operations.
const kinds = ['move', 'restoredMove', 'restore'] as const;
type Kind = (typeof kinds)[number];
const orders = kinds.flatMap((first) => [[first], ...kinds.map((next) => [first, next])]);

// Each copy starts at the same source position. A live move gives moved copies
// priority. Otherwise all copies compete by document order. Enumerate both
// positions in the first two paragraphs and an optional third holder.
test('lookup and display select the same single copy in all 576 orders', () => {
  let checked = 0;
  for (const first of orders) {
    for (const second of orders) {
      for (const third of [undefined, ...kinds]) {
        check(third ? [first, second, [third]] : [first, second]);
        checked += 1;
      }
    }
  }
  expect(checked).toBe(576);
}, 30_000);

function check(parts: Kind[][]) {
  const doc = new Y.Doc();
  try {
    doc.clientID = 7;
    const id = '1:100';
    const names = parts.map((_, index) => asLogicalId('p' + index));
    const texts = parts.map((copies, index) => {
      const text = doc.getText(names[index]!);
      text.insert(0, 'a'.repeat(copies.length));
      return text;
    });
    const marks = textMarksOf(doc);
    for (const [clock, kind] of parts.flat().entries()) {
      if (kind !== 'restore') marks.markCopy('move', 7, clock, 1, id);
      if (kind !== 'move') marks.markCopy('restore', 7, clock, 1, id);
    }
    const follow = new TextFollow(
      (name) => texts[names.indexOf(name)] ?? null,
      () => false,
      (left, right) => names.indexOf(left) - names.indexOf(right),
      () => {},
      () => null
    );
    for (const name of names) follow.paragraphChanged(name);
    const visible = () =>
      names.flatMap((name, index) => {
        const { identities, hidden } = follow.shown(name, texts[index]!);
        return identities.ids.flatMap((value, at) => (hidden.has(at) ? [] : [[name, value]]));
      });
    const liveMove = parts.some((copies) => copies.includes('move'));
    const eligible = names.filter(
      (_, index) => !liveMove || parts[index]!.some((kind) => kind !== 'restore')
    );
    const winner = eligible.at(-1)!;
    expect({ parts, owner: follow.shownCopy(id), visible: visible() }).toEqual({
      parts,
      owner: winner,
      visible: [[winner, id]],
    });

    // A deliberate deletion hides every copy, including a copy restored by Redo.
    textDeletionsOf(doc).record([{ client: 1, from: 100, to: 101 }]);
    for (const name of names) follow.paragraphChanged(name);
    expect(follow.shownCopy(id)).toBeNull();
    expect(visible()).toEqual([]);
  } finally {
    doc.destroy();
  }
}
