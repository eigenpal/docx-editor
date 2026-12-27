/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The index of which paragraphs hold which character identities. Every replica reads which
// copy shows from it, so an entry it fails to remove hides text on one replica only.

import { describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { asLogicalId } from '../document/identity.ts';
import {
  IdentityIndex,
  identityRuns,
  type IdentityRun,
} from '../document/paragraph-identity-index.ts';
import { textIdentities } from '../document/paragraph-text-identity.ts';
import { putBackAt, splitReputCopies } from '../document/paragraph-text-reput.ts';

const P = asLogicalId('p');
const Q = asLogicalId('q');
const copy: IdentityRun = { client: 7, start: 10, end: 12, kind: 'move' };

describe('identity index', () => {
  // CC-66. A w:t (CT_Text, ECMA-376 §17.3.3.31) can move between w:p
  // elements (CT_P, §17.3.1.22) without changing the original character IDs.
  function movedText(reput: boolean[]) {
    const doc = new Y.Doc();
    try {
      doc.clientID = 7;
      const text = doc.getText('moved');
      text.insert(0, 'x'.repeat(reput.length));
      return { ...textIdentities(text), moved: reput.map(() => true), reput };
    } finally {
      doc.destroy();
    }
  }

  test('Undo and Redo refresh other holders even when only the restored part changes', () => {
    const index = new IdentityIndex();
    const runs = (flags: boolean[]) => identityRuns(movedText(flags));
    index.update(Q, runs([false, false]));
    index.update(asLogicalId('elsewhere'), [copy]);
    index.update(P, runs([false, false]));
    for (const flags of [
      [false, true],
      [true, false],
      [true, true],
      [false, false],
    ]) {
      const changed = index.update(P, runs(flags));
      expect([...changed.affected]).toEqual([Q]);
      expect(changed.changed).toHaveLength(2);
      expect(index.update(P, runs(flags))).toEqual({ affected: new Set(), changed: [] });
    }
  });

  test('removing a move keeps a restored copy with the same clocks in the same paragraph', () => {
    const index = new IdentityIndex();
    const original = identityRuns(movedText([false, false]));
    const restored = identityRuns(movedText([true, false]));
    expect(restored).not.toEqual(original);
    index.update(P, [...original, ...restored]);
    // A second read can return equal changes in new arrays.
    const reread = [...original, ...identityRuns(movedText([true, false]))];
    expect(index.update(P, reread).changed).toEqual([]);
    index.update(P, restored);
    expect(index.hasCopies(7)).toBe(true);
    expect(index.overlapping('move', 7, 0, 2).map(({ run }) => run)).toEqual(restored);
    index.update(P, []);
    expect(index.hasCopies(7)).toBe(false);
  });

  test('the last restored copy removes the client from the index', () => {
    const index = new IdentityIndex();
    index.update(P, [copy]);
    index.update(Q, [{ ...copy, kind: 'restore' }]);
    index.update(P, []);
    expect(index.hasCopies(7)).toBe(true);
    index.update(Q, []);
    expect(index.hasCopies(7)).toBe(false);
  });

  test('alternating restored letters use one entry and only the requested range', () => {
    const index = new IdentityIndex();
    const text = movedText(Array.from({ length: 2048 }, (_, i) => i % 2 === 1));
    index.update(P, identityRuns(text));
    const entries = index.overlapping('move', 7, 0, 2048);
    expect(entries).toHaveLength(1);
    const split = splitReputCopies(entries, 0, 2048);
    expect(split.moved).toHaveLength(1024);
    expect(split.reput).toHaveLength(1024);

    // Count the indexed clock reads. A lookup near the end must skip the earlier changes.
    const entry = entries[0]!;
    let reads = 0;
    const restorationChanges = new Proxy(entry.run.restorationChanges!, {
      get(target, key, receiver) {
        if (key !== 'length') reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const run = { ...entry.run, restorationChanges };
    expect(putBackAt(run, 2045)).toBe(true);
    expect(putBackAt(run, 2046)).toBe(false);
    const last = splitReputCopies([{ paragraph: P, run }], 2045, 2047);
    expect(last.reput.map(({ run }) => [run.start, run.end])).toEqual([[2045, 2046]]);
    expect(last.moved.map(({ run }) => [run.start, run.end])).toEqual([[2046, 2047]]);
    expect(reads).toBeLessThan(48);
  });

  test('a paragraph that holds one copy twice and then none holds nothing', () => {
    const index = new IdentityIndex();
    index.update(P, [copy, copy]);
    expect(index.holdersOf('move', 7, 10)).toEqual([P, P]);
    index.update(P, [copy]);
    expect(index.holdersOf('move', 7, 10)).toEqual([P]);
    index.update(P, []);
    expect(index.holdersOf('move', 7, 10)).toEqual([]);
  });

  test('a paragraph depends on a copy until its last moved or restored run leaves', () => {
    const index = new IdentityIndex();
    const own: IdentityRun = { client: 3, start: 0, end: 2, kind: 'original' };
    for (const kind of ['move', 'restore'] as const) {
      const moved = { ...copy, kind };
      index.update(P, [own, moved, moved]);
      index.update(Q, [own]);
      expect(index.holdsCopies(P)).toBe(true);
      expect(index.holdsCopies(Q)).toBe(false);
      index.update(P, [own, moved]);
      index.update(P, [own, moved]);
      expect(index.holdsCopies(P)).toBe(true);
      index.update(P, [own]);
      expect(index.holdsCopies(P)).toBe(false);
      index.update(P, [moved]);
      index.clear();
      expect(index.holdsCopies(P)).toBe(false);
    }
  });

  test('a copy that leaves one paragraph and stays in another keeps its other holder', () => {
    const index = new IdentityIndex();
    index.update(P, [copy]);
    index.update(Q, [copy]);
    const { affected } = index.update(P, []);
    expect(index.holdersOf('move', 7, 11)).toEqual([Q]);
    expect([...affected]).toEqual([Q]);
  });

  test('an unchanged update changes nothing and touches no other paragraph', () => {
    const index = new IdentityIndex();
    index.update(P, [copy]);
    index.update(Q, [copy]);
    const { affected, changed } = index.update(P, [copy]);
    expect(affected.size).toBe(0);
    expect(changed).toEqual([]);
  });

  test('runs that span a lookup are found after a longer run leaves', () => {
    // The longest run bounds how far back a lookup scans. When it leaves, the bound drops, but
    // never below a run still held.
    const index = new IdentityIndex();
    const long: IdentityRun = { client: 3, start: 0, end: 100_000, kind: 'move' };
    const medium: IdentityRun = { client: 3, start: 200_000, end: 200_050, kind: 'move' };
    const short: IdentityRun = { client: 3, start: 200_040, end: 200_041, kind: 'move' };
    index.update(P, [long, medium]);
    index.update(Q, [short]);
    index.update(P, [medium]);
    expect(index.holdersOf('move', 3, 50)).toEqual([]);
    expect(index.holdersOf('move', 3, 200_045)).toEqual([P]);
    expect(index.holdersOf('move', 3, 200_040).sort()).toEqual([P, Q]);
  });
});
