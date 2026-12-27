/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { asLogicalId } from '../document/identity.ts';
import { TextFollow } from '../document/paragraph-text-follow.ts';
import { textMarksOf } from '../document/paragraph-text-marks.ts';

// A join moves w:t text (CT_Text, ECMA-376 §17.3.3.31) to an earlier w:p
// (CT_P, §17.3.1.22). Undo restores the original paragraph. A peer also
// undoes a deletion in the middle of the move. Only that part yields.
test('range and position reads use indexed restores without reading the moved text again', () => {
  const doc = new Y.Doc();
  try {
    const left = asLogicalId('left');
    const right = asLogicalId('right');
    const marks = textMarksOf(doc);
    const first = doc.getText(left);
    const second = doc.getText(right);
    const word = 'x'.repeat(512);
    doc.clientID = 100;
    first.insert(0, word);
    marks.markCopy('move', 100, 0, word.length, '5:0');
    marks.markCopy('restore', 100, 128, 256, '5:128');
    doc.clientID = 200;
    second.insert(0, word);
    marks.markCopy('restore', 200, 0, word.length, '5:0');

    let reads = 0;
    const follow = new TextFollow(
      (id) => {
        if (id === left) reads++;
        return id === left ? first : id === right ? second : null;
      },
      () => false,
      (a, b) => (a === b ? 0 : a === left ? -1 : 1),
      () => {},
      () => null
    );
    follow.paragraphChanged(left);
    follow.paragraphChanged(right);
    const before = reads;
    const hidden = follow.shown(right, second).hidden;
    for (let at = 0; at < word.length; at++) {
      const restored = at >= 128 && at < 384;
      expect(hidden.has(at)).toBe(!restored);
      expect(follow.shownCopy('5:' + at)).toBe(restored ? right : left);
    }
    expect(reads).toBe(before);
  } finally {
    doc.destroy();
  }
});

// One operation changes a moved w:t (CT_Text, ECMA-376 §17.3.3.31).
// Another reads a competing w:p (CT_P, §17.3.1.22) before the transaction ends.
test('an edit inside the transaction refreshes both range and position reads', () => {
  const doc = new Y.Doc();
  try {
    const a = asLogicalId('A');
    const b = asLogicalId('B');
    const first = doc.getText(a);
    const second = doc.getText(b);
    const marks = textMarksOf(doc);
    doc.clientID = 100;
    first.insert(0, 'abcd');
    marks.markCopy('move', 100, 0, 4, '5:0');
    doc.clientID = 101;
    // A second copy of b and c survives removal of the ordinary move.
    first.insert(4, 'bc');
    marks.markCopy('move', 101, 0, 2, '5:1');
    marks.markCopy('restore', 101, 0, 2, '5:1');
    doc.clientID = 200;
    second.insert(0, 'abcd');
    marks.markCopy('restore', 200, 0, 4, '5:0');
    let reads = 0;
    const follow = new TextFollow(
      (id) => {
        if (id === a) reads++;
        return id === a ? first : id === b ? second : null;
      },
      () => false,
      (x, y) => (x === y ? 0 : x === a ? -1 : 1),
      () => {},
      () => null
    );
    follow.paragraphChanged(a);
    follow.paragraphChanged(b);
    const hidden = () => [...follow.shown(b, second).hidden].sort((x, y) => x - y);
    expect(hidden()).toEqual([0, 1, 2, 3]);
    doc.transact(() => {
      first.delete(1, 2);
      follow.invalidate(a);
      expect(hidden()).toEqual([0, 3]);
      expect(follow.shownCopy('5:1')).toBe(b);
      expect(follow.shownCopy('5:3')).toBe(a);
      const repeated = reads;
      expect(hidden()).toEqual([0, 3]);
      expect(follow.shownCopy('5:2')).toBe(b);
      expect(reads).toBe(repeated);
      first.delete(0, 1);
      follow.invalidate(a);
      expect(hidden()).toEqual([3]);
      expect(follow.shownCopy('5:2')).toBe(b);
    });
    expect(follow.paragraphChanged(a).has(b)).toBe(true);
    expect(hidden()).toEqual([3]);
    const before = reads;
    expect(follow.shownCopy('5:0')).toBe(b);
    expect(follow.shownCopy('5:3')).toBe(a);
    expect(reads).toBe(before);
  } finally {
    doc.destroy();
  }
});
