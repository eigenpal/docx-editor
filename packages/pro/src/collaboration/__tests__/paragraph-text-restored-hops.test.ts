/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A tracked deletion (`w:del`, CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.14) strikes the
// items its author saw. A character an undo put back is read through the items it stood in,
// by replace and restore marks, and its text element follows the strikes that hold it
// (`w:delText`, CT_Text, §17.3.3.7). Every mark and attribute here can be written by a peer.

import { describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { MAX_MARK_CHAIN, textMarksOf } from '../document/paragraph-text-marks.ts';
import { restoredHops, sharedDelta, strikeSees } from '../document/paragraph-text-strikes.ts';

function docWithText(clientID: number): { doc: Y.Doc; text: Y.Text } {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  return { doc, text: doc.getText('t') };
}

const strike = (seen: Record<string, number>) =>
  JSON.stringify({ d: 1, e: { i: '!del-1', l: 'del' }, s: seen });

describe('replace marks', () => {
  test('maybeMarked answers false only where no mark of the kind can be', () => {
    const marks = textMarksOf(docWithText(7).doc);
    expect(marks.maybeMarked('replace', 7, 0, 100)).toBe(false);
    marks.markCopy('replace', 7, 10, 3, '1:100');
    marks.markCopy('replace', 7, 20, 1, '1:200');
    expect(marks.maybeMarked('replace', 7, 0, 10)).toBe(false);
    expect(marks.maybeMarked('replace', 7, 0, 11)).toBe(true);
    expect(marks.maybeMarked('replace', 7, 12, 13)).toBe(true);
    expect(marks.maybeMarked('replace', 7, 13, 20)).toBe(false);
    expect(marks.maybeMarked('replace', 7, 13, 21)).toBe(true);
    expect(marks.maybeMarked('replace', 7, 21, 30)).toBe(false);
    expect(marks.maybeMarked('restore', 7, 0, 30)).toBe(false);
    expect(marks.maybeMarked('replace', 8, 0, 30)).toBe(false);
  });

  test('a put-back character reads every item it stood in, the direct one first', () => {
    const marks = textMarksOf(docWithText(7).doc);
    // 7:50 replaced 7:30, which replaced the moved copy 9:10 of the identity 1:5.
    marks.markCopy('replace', 7, 50, 2, '7:30');
    marks.markCopy('restore', 7, 50, 2, '1:5');
    marks.markCopy('replace', 7, 30, 2, '9:10');
    marks.markCopy('restore', 7, 30, 2, '1:5');
    expect(restoredHops(marks, 7, 51)).toEqual([
      [7, 51],
      [1, 6],
      [7, 31],
      [1, 6],
      [9, 11],
    ]);
    expect(strikeSees(strike({ 9: 12 }), restoredHops(marks, 7, 51))).toBe(true);
    expect(strikeSees(strike({ 9: 11 }), restoredHops(marks, 7, 51))).toBe(false);
    expect(strikeSees('{"d":1}', restoredHops(marks, 7, 51))).toBeNull();
  });

  test('marks that name each other end after a bounded walk', () => {
    const marks = textMarksOf(docWithText(7).doc);
    marks.markCopy('replace', 7, 0, 1, '7:1');
    marks.markCopy('replace', 7, 1, 1, '7:0');
    marks.markCopy('restore', 7, 2, 1, '7:2');
    expect(restoredHops(marks, 7, 0).length).toBeLessThanOrEqual(MAX_MARK_CHAIN + 1);
    expect(restoredHops(marks, 7, 2)).toEqual([[7, 2]]);
  });

  test("a replace mark one client writes for another client's text is ignored", () => {
    const victim = docWithText(7);
    const peer = docWithText(9);
    victim.text.insert(0, 'ab');
    Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(victim.doc));
    textMarksOf(peer.doc).markCopy('replace', 7, 0, 2, '9:100');
    Y.applyUpdate(victim.doc, Y.encodeStateAsUpdate(peer.doc));
    expect(textMarksOf(victim.doc).origin('replace', 7, 0)).toBeNull();
    expect(restoredHops(textMarksOf(victim.doc), 7, 0)).toEqual([[7, 0]]);
  });
});

describe('text elements of struck characters', () => {
  const live = JSON.stringify({ i: '!t-1' });
  const textOf = (op: { attributes?: Record<string, unknown> }) =>
    JSON.parse(op.attributes!.t as string) as Record<string, unknown>;

  test('a character in a deletion reads deleted text, and one outside reads live text', () => {
    const { text } = docWithText(7);
    text.insert(0, 'abcd', { t: live });
    text.format(1, 2, { 'v:del-1': JSON.stringify({ d: 1, e: { i: '!del-1', l: 'del' } }) });
    const delta = sharedDelta(text);
    expect(delta.map((op) => textOf(op).l ?? 't')).toEqual(['t', 'delText', 't']);
  });

  test('a strike value the decoder does not read leaves the text element alone', () => {
    const { text } = docWithText(7);
    text.insert(0, 'abcd', { t: live });
    // No order, and an oversized value: neither reads as a revision.
    text.format(0, 2, { 'v:zz': JSON.stringify({ e: { i: '!z', l: 'del' } }) });
    text.format(2, 2, {
      'v:yy': JSON.stringify({ d: 1, e: { i: '!y', l: 'del', x: 'a'.repeat(1 << 16) } }),
    });
    for (const op of sharedDelta(text)) expect(textOf(op).l).toBeUndefined();
  });

  test('a strike that `b` names as carried on from the left leaves live text live', () => {
    const { text } = docWithText(7);
    const deletion = JSON.stringify({ d: 1, e: { i: '!del-1', l: 'del' } });
    text.insert(0, 'ab', { t: live, 'v:del-1': deletion });
    text.insert(2, 'cd', { t: live, 'v:del-1': deletion, b: JSON.stringify(['del-1']) });
    expect(sharedDelta(text).map((op) => textOf(op).l ?? 't')).toEqual(['delText', 't']);
  });
});
