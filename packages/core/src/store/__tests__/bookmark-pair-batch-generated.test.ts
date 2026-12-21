// Generated differential check for batched bookmark pair removal when w:id values repeat.
//
// A w:bookmarkEnd (CT_MarkupRange, ECMA-376 Part 1 §17.13.6.1) pairs with the earlier
// w:bookmarkStart (CT_Bookmark, §17.13.6.2) that carries the same w:id. Each generated w:body
// (CT_Body, §17.2.2) draws markers from a small w:id pool: disjoint pairs, nested and unmatched
// markers, unlisted names, w:colFirst and w:colLast, markers between blocks and in a w:tbl
// (CT_Tbl, §17.4.37) cell. A random subset of the listed pairs is then removed through the
// preview and the transaction lane, and each result must equal one-by-one removal.

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '../package/ooxml-tree.ts';
import { serializeOoxmlPart } from '../package/ooxml-serialize.ts';
import { listBookmarkPairs, listBookmarks } from '../package/bookmark-list.ts';
import * as many from '../package/ooxml-remove-many.ts';
import { applyTreeOp, type TreeDocOp } from '../store/tree-ops.ts';
import { TreeDocumentStore } from '../store/tree-store.ts';
import { tryPreparedBodyOps } from '../store/prepared-body-ops.ts';
import type { DeleteBookmarkOp } from '../store/tree-op-bookmarks.ts';
import { previewRangeDeletion } from '../store/range-deletion-preview.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** A small seeded generator, so each run checks the same cases. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return {
    below: (limit: number) => Math.floor(next() * limit),
    chance: (p: number) => next() < p,
  };
}

type Random = ReturnType<typeof random>;

/** One generated body. With `anomalies` false, each w:id holds only disjoint pairs. */
function generatedBody(rng: Random, anomalies: boolean): string {
  const pool = 1 + rng.below(3);
  const id = () => String(rng.below(pool));
  let names = 0;
  const name = () => `g${names++}`;
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  const start = (value: string, extra = '') =>
    `<w:bookmarkStart w:id="${value}" w:name="${name()}"${extra}/>`;
  const end = (value: string) => `<w:bookmarkEnd w:id="${value}"/>`;
  const pair = () => {
    const value = id();
    const extra = rng.chance(0.15) ? ' w:colFirst="0" w:colLast="1"' : '';
    return rng.chance(0.2)
      ? `${start(value, extra)}${end(value)}`
      : `${start(value, extra)}${run('t')}${end(value)}`;
  };
  const anomaly = () => {
    const value = id();
    switch (rng.below(7)) {
      case 0:
        return `${start(value)}${start(value)}${run('n')}${end(value)}${end(value)}`;
      case 1:
        return `${start(value)}${run('o')}`;
      case 2:
        return `${end(value)}${run('e')}`;
      case 3:
        return `<w:bookmarkStart w:id="${value}" w:name="${'L'.repeat(257)}"/>${run('l')}${end(value)}`;
      case 4:
        return `<w:bookmarkStart w:id="${value}" w:name=""/>${run('m')}${end(value)}`;
      case 5:
        return `<w:bookmarkStart w:id="${value}"/>${run('u')}${end(value)}`;
      default:
        return `<w:bookmarkEnd/>${run('x')}`;
    }
  };
  const paragraph = () => {
    let inner = run('p');
    const items = rng.below(4);
    for (let index = 0; index < items; index += 1) {
      inner += anomalies && rng.chance(0.15) ? anomaly() : pair();
    }
    return `<w:p>${inner}${run('q')}</w:p>`;
  };
  let body = `<w:p>${run('head')}</w:p>`;
  const blocks = 4 + rng.below(10);
  for (let index = 0; index < blocks; index += 1) {
    const choice = rng.below(10);
    if (choice === 0) {
      // A pair around whole blocks. All of them share one w:id, and they do not nest. With
      // anomalies, the w:id can also be one that the enclosed pairs carry.
      const value = anomalies && rng.chance(0.5) ? id() : 'w';
      body += `${start(value)}${paragraph()}${end(value)}`;
    } else if (choice === 1) {
      body += `<w:tbl><w:tr><w:tc>${paragraph()}</w:tc></w:tr></w:tbl>`;
    } else if (choice === 2) {
      // A pair across two paragraphs.
      const value = id();
      body += `<w:p>${run('a')}${start(value)}${run('b')}</w:p><w:p>${run('c')}${end(value)}</w:p>`;
    } else {
      body += paragraph();
    }
  }
  return `${body}<w:p>${run('tail')}</w:p>`;
}

function oneByOne(part: OoxmlPart, ops: readonly TreeDocOp[]) {
  let current = part;
  for (const op of ops) {
    const result = applyTreeOp(current, op, { deferValidation: true });
    if (!result.ok) return { xml: serializeOoxmlPart(current), refusal: result.reason };
    current = result.part;
  }
  return { xml: serializeOoxmlPart(current), refusal: null };
}

function pairOps(rng: Random, part: OoxmlPart): DeleteBookmarkOp[] {
  const ops = listBookmarkPairs(part)
    .filter(() => rng.chance(0.7))
    .map((record) => ({
      op: 'deleteBookmark' as const,
      name: record.name,
      pair: { startNodeId: record.startNodeId, endNodeId: record.endNodeId },
    }));
  // Sometimes out of document order, as a caller may send them.
  if (rng.chance(0.3)) ops.reverse();
  return ops;
}

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

describe('generated removal of pairs that share a w:id', () => {
  for (const anomalies of [false, true]) {
    test(`each result equals one-by-one removal (anomalies: ${anomalies})`, () => {
      const together = spyOn(many, 'removeNodesTogether');
      spies.push(together);
      let batched = 0;
      let separate = 0;
      for (let seed = 1; seed <= 150; seed += 1) {
        const rng = random(anomalies ? seed + 10_000 : seed);
        const part = load(generatedBody(rng, anomalies));
        const ops = pairOps(rng, part);
        if (ops.length < 2) continue;
        const label = `seed ${seed}`;

        together.mockClear();
        const preview = previewRangeDeletion(part, ops);
        const took = together.mock.results.some((result) => result.value !== null);
        if (took) batched += 1;
        else separate += 1;
        // Without anomalies each w:id holds only disjoint pairs, so the batch always applies.
        if (!anomalies) expect(took, label).toBe(true);
        const fresh = { ...preview.part, root: { ...preview.part.root } };
        expect(listBookmarkPairs(preview.part), label).toEqual(listBookmarkPairs(fresh));
        expect(listBookmarks(preview.part), label).toEqual(listBookmarks(fresh));

        const reference = oneByOne(part, ops);
        expect({ xml: serializeOoxmlPart(preview.part), refusal: preview.refusal }, label).toEqual(
          reference
        );

        const store = new TreeDocumentStore(part);
        const outcome = store.transact((ctx) => {
          if (!tryPreparedBodyOps(ctx, ops)) for (const op of ops) ctx.apply(op);
        });
        expect(outcome.ok ? null : outcome.reason, label).toBe(reference.refusal);
        expect(serializeOoxmlPart(store.part), label).toBe(
          reference.refusal ? serializeOoxmlPart(part) : reference.xml
        );
        if (outcome.ok) {
          store.undo();
          expect(serializeOoxmlPart(store.part), label).toBe(serializeOoxmlPart(part));
        }
      }
      // Both paths ran, so the check compares the batch with the reference.
      expect(batched).toBeGreaterThan(anomalies ? 10 : 100);
      if (anomalies) expect(separate).toBeGreaterThan(10);
    });
  }
});
