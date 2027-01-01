// Range deletions remove enclosed bookmarks one `deleteBookmark` pair op at a time. Each op
// must find its pair without listing every pair of the part again.
//
// A pair is a w:bookmarkStart (CT_Bookmark, ECMA-376 Part 1 §17.13.6.2) and the
// w:bookmarkEnd (CT_MarkupRange, §17.13.6.1) with the same w:id.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, validateOoxmlPart, type OoxmlPart } from '../package/ooxml-tree.ts';
import {
  bookmarkColumnRange,
  bookmarkPairScanTestRecorder,
  listBookmarkPairs,
  listBookmarks,
  MAX_LISTED_BOOKMARKS,
  type BookmarkRecord,
} from '../package/bookmark-list.ts';
import { withFieldResultsMode } from '../package/field-result-mode.ts';
import {
  flushPendingCanonicalJournals,
  observeCanonicalPrimitiveJournal,
  packageTransactionPublished,
  runObservedStoreTransaction,
} from '../package/canonical-primitive-capture.ts';
import type { CanonicalPrimitiveJournal } from '../package/canonical-primitive-journal.ts';
import { applyTreeOp, type TreeDocOp } from '../store/tree-ops.ts';
import { TreeDocumentStore } from '../store/tree-store.ts';
import { enclosedBookmarkDeletions, type DeleteBookmarkOp } from '../store/tree-op-bookmarks.ts';
import { previewRangeDeletion } from '../store/range-deletion-preview.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PARAGRAPH = (index: number) => `/word/document.xml#0.0.${index}`;

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

test('all row bookmarks share one grid read even when the table has no properties', () => {
  const rows = Array.from(
    { length: 640 },
    (_, i) =>
      '<w:tr><w:tc><w:p>' +
      '<w:bookmarkStart w:id="' +
      i +
      '" w:name="Row' +
      i +
      '" w:colFirst="0" w:colLast="0"/>' +
      '<w:r><w:t>text</w:t></w:r><w:bookmarkEnd w:id="' +
      i +
      '"/></w:p></w:tc></w:tr>'
  );
  const part = load(
    '<w:tbl><w:tblGrid><w:gridCol w:w="1500"/></w:tblGrid>' + rows.join('') + '</w:tbl>'
  );
  const ranges = listBookmarkPairs(part).map((pair) => bookmarkColumnRange(part, pair));
  expect(ranges).toHaveLength(rows.length);
  const first = ranges[0];
  expect(first).toBeTruthy();
  expect(
    ranges.every(
      (range, i) => range?.table === first?.table && range?.firstRow === i && range.lastRow === i
    )
  ).toBe(true);
});

/** A complete scan of the same tree: a new root object misses every root cache. */
function scanned(part: OoxmlPart): readonly BookmarkRecord[] {
  return listBookmarkPairs({ ...part, root: { ...part.root } });
}

function pairOp(record: BookmarkRecord): DeleteBookmarkOp {
  return {
    op: 'deleteBookmark',
    name: record.name,
    pair: { startNodeId: record.startNodeId, endNodeId: record.endNodeId },
  };
}

function apply(part: OoxmlPart, op: TreeDocOp): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return result.part;
}

/** First and last paragraphs plain; each other paragraph holds one bookmark around its text. */
function markedBody(count: number): string {
  let body = '';
  for (let index = 0; index < count; index += 1) {
    const text = `<w:r><w:t>p${index}</w:t></w:r>`;
    body +=
      index === 0 || index === count - 1
        ? `<w:p>${text}</w:p>`
        : `<w:p><w:bookmarkStart w:id="${index}" w:name="b${index}"/>${text}` +
          `<w:bookmarkEnd w:id="${index}"/></w:p>`;
  }
  return body;
}

function markedSelection(part: OoxmlPart, count: number): readonly DeleteBookmarkOp[] {
  const order = Array.from({ length: count }, (_, index) => PARAGRAPH(index));
  return enclosedBookmarkDeletions(
    part,
    { paragraphId: order[0]!, offset: 1 },
    { paragraphId: order[count - 1]!, offset: 1 },
    order
  );
}

// Crossing, nested, duplicate names in two cases, a hidden name, orphan markers, malformed
// starts, repeated w:id values, markers between blocks, and a point bookmark.
const MIXED =
  '<w:bookmarkStart w:id="20" w:name="between"/>' +
  '<w:p><w:bookmarkStart w:id="1" w:name="cross1"/><w:r><w:t>A</w:t></w:r>' +
  '<w:bookmarkStart w:id="2" w:name="cross2"/><w:r><w:t>B</w:t></w:r><w:bookmarkEnd w:id="1"/>' +
  '<w:r><w:t>C</w:t></w:r><w:bookmarkEnd w:id="2"/></w:p>' +
  '<w:p><w:bookmarkStart w:id="3" w:name="_Hidden"/><w:r><w:t>D</w:t></w:r><w:bookmarkEnd w:id="3"/>' +
  '<w:bookmarkStart w:id="4" w:name="Dup"/><w:r><w:t>E</w:t></w:r><w:bookmarkEnd w:id="4"/>' +
  '<w:bookmarkStart w:id="5" w:name="DUP"/><w:r><w:t>F</w:t></w:r><w:bookmarkEnd w:id="5"/>' +
  '<w:bookmarkStart w:id="6" w:name="orphan"/><w:bookmarkEnd w:id="7"/>' +
  '<w:bookmarkStart w:id="8"/><w:bookmarkEnd w:id="8"/>' +
  '<w:bookmarkStart w:name="noId"/><w:bookmarkStart w:id="9" w:name=""/><w:bookmarkEnd w:id="9"/>' +
  '<w:bookmarkStart w:id="10" w:name="x"/><w:r><w:t>G</w:t></w:r><w:bookmarkEnd w:id="10"/>' +
  '<w:bookmarkStart w:id="10" w:name="y"/><w:r><w:t>H</w:t></w:r><w:bookmarkEnd w:id="10"/>' +
  '<w:bookmarkStart w:id="11" w:name="n1"/><w:bookmarkStart w:id="11" w:name="n2"/>' +
  '<w:r><w:t>I</w:t></w:r><w:bookmarkEnd w:id="11"/><w:bookmarkEnd w:id="11"/></w:p>' +
  '<w:bookmarkEnd w:id="20"/>' +
  '<w:p><w:r><w:t>tail</w:t></w:r><w:bookmarkStart w:id="12" w:name="pt"/>' +
  '<w:bookmarkEnd w:id="12"/></w:p>';

describe('bookmark pair removal', () => {
  test('removes 1022 enclosed pairs from 1024 paragraphs with one pair scan', () => {
    const count = 1024;
    const part = load(markedBody(count));
    const recorder = bookmarkPairScanTestRecorder();
    recorder.reset();
    const ops = markedSelection(part, count);
    expect(ops).toHaveLength(count - 2);
    expect(recorder.scans).toBe(1);

    const preview = previewRangeDeletion(part, ops);
    expect(preview.refusal).toBeNull();
    // No pair op reads the part's pairs again: each finds its pair in the derived list.
    expect(recorder.scans).toBe(1);
    expect(listBookmarkPairs(preview.part)).toEqual([]);
    expect(recorder.scans).toBe(1);
    expect(scanned(preview.part)).toEqual([]);
    expect(validateOoxmlPart(preview.part).ok).toBe(true);
  });

  test('one transaction removes every pair, and undo and redo restore the same pairs', () => {
    const count = 1024;
    const part = load(markedBody(count));
    const before = listBookmarkPairs(part);
    const ops = markedSelection(part, count);
    const store = new TreeDocumentStore(part);
    const recorder = bookmarkPairScanTestRecorder();
    recorder.reset();
    const outcome = store.transact((tx) => {
      for (const op of ops) tx.apply(op);
    });
    expect(outcome.ok).toBe(true);
    expect(recorder.scans).toBe(0);
    expect(listBookmarkPairs(store.part)).toEqual([]);
    store.undo();
    expect(listBookmarkPairs(store.part)).toEqual(before);
    store.redo();
    expect(listBookmarkPairs(store.part)).toEqual([]);
  });

  test('records one marker removal primitive per marker for collaboration', () => {
    const count = 64;
    const part = load(markedBody(count));
    const ops = markedSelection(part, count);
    const host = {};
    let journal: CanonicalPrimitiveJournal | null = null;
    const stop = observeCanonicalPrimitiveJournal(host, (next) => {
      journal = next;
    });
    let result = part;
    try {
      runObservedStoreTransaction(
        host,
        () => {
          for (const op of ops) result = apply(result, op);
          return { ok: true as const, change: result };
        },
        packageTransactionPublished
      );
      flushPendingCanonicalJournals(host);
    } finally {
      stop();
    }
    const removals = (journal as CanonicalPrimitiveJournal | null)?.effects.filter(
      (effect) => effect.kind === 'spliceChildren' && effect.deleteCount === 1
    );
    expect(removals).toHaveLength(2 * (count - 2));
    expect(listBookmarkPairs(result)).toEqual([]);
  });

  test('every removal order of mixed markup lists what a complete scan lists', () => {
    const part = load(MIXED);
    const names = listBookmarkPairs(part).map((record) => record.name);
    expect(names).toEqual([
      'between',
      'cross1',
      'cross2',
      '_Hidden',
      'Dup',
      'DUP',
      'x',
      'y',
      'n1',
      'pt',
    ]);
    for (const direction of ['forward', 'backward'] as const) {
      let current = part;
      for (;;) {
        const pairs = listBookmarkPairs(current);
        if (pairs.length === 0) break;
        const record = direction === 'forward' ? pairs[0]! : pairs[pairs.length - 1]!;
        current = apply(current, pairOp(record));
        expect(listBookmarkPairs(current)).toEqual(scanned(current));
        expect(listBookmarks(current)).toEqual(
          listBookmarks({ ...current, root: { ...current.root } })
        );
        expect(validateOoxmlPart(current).ok).toBe(true);
      }
    }
  });

  test('duplicate names recount copies, and the first name moves to the next pair', () => {
    const part = load(MIXED);
    const dup = listBookmarks(part).find((record) => record.name === 'Dup')!;
    expect(dup.copies).toBe(2);
    const result = apply(part, pairOp(dup));
    const first = listBookmarks(result).find((record) => record.name.toLowerCase() === 'dup')!;
    expect(first).toMatchObject({ name: 'DUP', markerId: '5', copies: 1 });
    expect(listBookmarkPairs(result)).toEqual(scanned(result));
  });

  test('a repeated w:id falls back to a complete scan that pairs the next marker', () => {
    const part = load(MIXED);
    const n1 = listBookmarkPairs(part).find((record) => record.name === 'n1')!;
    const recorder = bookmarkPairScanTestRecorder();
    recorder.reset();
    const result = apply(part, pairOp(n1));
    expect(recorder.scans).toBe(0);
    const names = listBookmarkPairs(result).map((record) => record.name);
    expect(recorder.scans).toBe(1);
    // n2 was ignored while n1 stayed open; without n1 it pairs with the remaining end.
    expect(names).toContain('n2');
    expect(listBookmarkPairs(result)).toEqual(scanned(result));
  });

  test('a unique w:id derives the list with no scan', () => {
    const part = load(MIXED);
    const pairs = listBookmarkPairs(part);
    const recorder = bookmarkPairScanTestRecorder();
    recorder.reset();
    let current = part;
    for (const name of ['cross1', 'between', '_Hidden', 'pt']) {
      current = apply(current, pairOp(pairs.find((record) => record.name === name)!));
    }
    expect(listBookmarkPairs(current).map((record) => record.name)).toEqual([
      'cross2',
      'Dup',
      'DUP',
      'x',
      'y',
      'n1',
    ]);
    expect(recorder.scans).toBe(0);
  });

  test('two removals from one root keep separate lists', () => {
    const part = load(MIXED);
    const pairs = listBookmarkPairs(part);
    const cross1 = pairs.find((record) => record.name === 'cross1')!;
    const cross2 = pairs.find((record) => record.name === 'cross2')!;
    const first = apply(part, pairOp(cross1));
    const second = apply(part, pairOp(cross2));
    const third = apply(first, pairOp(cross2));
    const recorder = bookmarkPairScanTestRecorder();
    recorder.reset();
    expect(listBookmarkPairs(first).map((record) => record.name)).not.toContain('cross1');
    expect(listBookmarkPairs(first).map((record) => record.name)).toContain('cross2');
    expect(listBookmarkPairs(second).map((record) => record.name)).toContain('cross1');
    expect(listBookmarkPairs(second).map((record) => record.name)).not.toContain('cross2');
    expect(listBookmarkPairs(third)).toHaveLength(pairs.length - 2);
    expect(listBookmarkPairs(part)).toEqual(pairs);
    expect(recorder.scans).toBe(0);
    for (const current of [first, second, third]) {
      expect(listBookmarkPairs(current)).toEqual(scanned(current));
    }
  });

  test('a removed pair, a wrong name, or a mismatched end is refused', () => {
    const part = load(MIXED);
    const pairs = listBookmarkPairs(part);
    const cross1 = pairs.find((record) => record.name === 'cross1')!;
    const cross2 = pairs.find((record) => record.name === 'cross2')!;
    const removed = apply(part, pairOp(cross1));
    expect(applyTreeOp(removed, pairOp(cross1))).toMatchObject({
      ok: false,
      reason: 'invalidArgs',
    });
    expect(applyTreeOp(part, { ...pairOp(cross1), name: 'cross2' })).toMatchObject({
      ok: false,
      reason: 'invalidArgs',
    });
    expect(
      applyTreeOp(part, {
        ...pairOp(cross1),
        pair: { startNodeId: cross1.startNodeId, endNodeId: cross2.endNodeId },
      })
    ).toMatchObject({ ok: false, reason: 'invalidArgs' });
    // A name differing only in case still addresses the pair, as names compare without case.
    expect(applyTreeOp(part, { ...pairOp(cross1), name: 'CROSS1' }).ok).toBe(true);
  });

  test('derived lists keep field-mode offsets apart', () => {
    const part = load(MIXED);
    const atomic = withFieldResultsMode('atomic', () => listBookmarkPairs(part));
    const editable = withFieldResultsMode('editable', () => listBookmarkPairs(part));
    const result = apply(part, pairOp(atomic[0]!));
    expect(withFieldResultsMode('atomic', () => listBookmarkPairs(result))).toEqual(
      atomic.slice(1)
    );
    expect(withFieldResultsMode('editable', () => listBookmarkPairs(result))).toEqual(
      editable.slice(1)
    );
  });

  test('a scan that reached the listing cap does not derive', () => {
    const markers = Array.from(
      { length: MAX_LISTED_BOOKMARKS + 1 },
      (_, index) =>
        `<w:bookmarkStart w:id="${index}" w:name="c${index}"/><w:bookmarkEnd w:id="${index}"/>`
    ).join('');
    const part = load(`<w:p><w:r><w:t>x</w:t></w:r>${markers}</w:p>`);
    const pairs = listBookmarkPairs(part);
    expect(pairs).toHaveLength(MAX_LISTED_BOOKMARKS);
    const recorder = bookmarkPairScanTestRecorder();
    recorder.reset();
    const result = apply(part, pairOp(pairs[0]!));
    const after = listBookmarkPairs(result);
    expect(recorder.scans).toBe(1);
    // The capped start now fits under the cap.
    expect(after).toHaveLength(MAX_LISTED_BOOKMARKS);
    expect(after[after.length - 1]!.name).toBe(`c${MAX_LISTED_BOOKMARKS}`);
  });
});
