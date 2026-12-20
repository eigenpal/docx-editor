// A range deletion removes its enclosed bookmarks with one `deleteBookmark` pair op each. A run
// of such ops leaves with one rebuild of the shared ancestors, and must give the result of
// applying the ops one by one: the same tree, the same refusal, the same undo and redo.
//
// A pair is a w:bookmarkStart (CT_Bookmark, ECMA-376 Part 1 §17.13.6.2) and the
// w:bookmarkEnd (CT_MarkupRange, §17.13.6.1) with the same w:id, in a w:p (CT_P, §17.3.1.22)
// or between the blocks of the w:body (CT_Body, §17.2.2).

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '../package/ooxml-tree.ts';
import { serializeOoxmlPart } from '../package/ooxml-serialize.ts';
import {
  bookmarkPairScanTestRecorder,
  listBookmarkPairs,
  listBookmarks,
  type BookmarkRecord,
} from '../package/bookmark-list.ts';
import {
  observeCanonicalPrimitiveJournal,
  runObservedStoreTransaction,
} from '../package/canonical-primitive-capture.ts';
import * as edit from '../package/ooxml-edit.ts';
import * as many from '../package/ooxml-remove-many.ts';
import { applyTreeOp, type TreeDocOp } from '../store/tree-ops.ts';
import { TreeDocumentStore } from '../store/tree-store.ts';
import { tryPreparedBodyOps } from '../store/prepared-body-ops.ts';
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

function pairOp(record: BookmarkRecord): DeleteBookmarkOp {
  return {
    op: 'deleteBookmark',
    name: record.name,
    pair: { startNodeId: record.startNodeId, endNodeId: record.endNodeId },
  };
}

/** The ops applied one at a time: the reference for every batched result. */
function oneByOne(part: OoxmlPart, ops: readonly TreeDocOp[]) {
  let current = part;
  for (const op of ops) {
    const result = applyTreeOp(current, op, { deferValidation: true });
    if (!result.ok) return { xml: serializeOoxmlPart(current), refusal: result.reason };
    current = result.part;
  }
  return { xml: serializeOoxmlPart(current), refusal: null };
}

function previewed(part: OoxmlPart, ops: readonly TreeDocOp[]) {
  const result = previewRangeDeletion(part, ops);
  return { xml: serializeOoxmlPart(result.part), refusal: result.refusal };
}

/** The ops through the editor's transaction lane, which offers the batch to the store. */
function transacted(store: TreeDocumentStore, ops: readonly TreeDocOp[]) {
  return store.transact((ctx) => {
    if (!tryPreparedBodyOps(ctx, ops)) for (const op of ops) ctx.apply(op);
  });
}

function markedBody(count: number, idOf: (index: number) => string = String): string {
  let body = '';
  for (let index = 0; index < count; index += 1) {
    const text = `<w:r><w:t>p${index}</w:t></w:r>`;
    body +=
      index === 0 || index === count - 1
        ? `<w:p>${text}</w:p>`
        : `<w:p><w:bookmarkStart w:id="${idOf(index)}" w:name="b${index}"/>${text}` +
          `<w:bookmarkEnd w:id="${idOf(index)}"/></w:p>`;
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

// Crossing, nested, duplicate names in two cases, markers between blocks, a point bookmark,
// a table cell, and two w:id values that two pairs share.
const MIXED =
  '<w:bookmarkStart w:id="20" w:name="between"/>' +
  '<w:p><w:bookmarkStart w:id="1" w:name="cross1"/><w:r><w:t>A</w:t></w:r>' +
  '<w:bookmarkStart w:id="2" w:name="cross2"/><w:r><w:t>B</w:t></w:r><w:bookmarkEnd w:id="1"/>' +
  '<w:r><w:t>C</w:t></w:r><w:bookmarkEnd w:id="2"/></w:p>' +
  '<w:p><w:bookmarkStart w:id="4" w:name="Dup"/><w:r><w:t>E</w:t></w:r><w:bookmarkEnd w:id="4"/>' +
  '<w:bookmarkStart w:id="5" w:name="DUP"/><w:r><w:t>F</w:t></w:r><w:bookmarkEnd w:id="5"/>' +
  '<w:bookmarkStart w:id="10" w:name="x"/><w:r><w:t>G</w:t></w:r><w:bookmarkEnd w:id="10"/>' +
  '<w:bookmarkStart w:id="10" w:name="y"/><w:r><w:t>H</w:t></w:r><w:bookmarkEnd w:id="10"/>' +
  '<w:bookmarkStart w:id="11" w:name="n1"/><w:bookmarkStart w:id="11" w:name="n2"/>' +
  '<w:r><w:t>I</w:t></w:r><w:bookmarkEnd w:id="11"/><w:bookmarkEnd w:id="11"/></w:p>' +
  '<w:bookmarkEnd w:id="20"/>' +
  '<w:tbl><w:tr><w:tc><w:p><w:bookmarkStart w:id="30" w:name="cell"/><w:r><w:t>J</w:t></w:r>' +
  '<w:bookmarkEnd w:id="30"/></w:p></w:tc></w:tr></w:tbl>' +
  '<w:p><w:r><w:t>tail</w:t></w:r><w:bookmarkStart w:id="12" w:name="pt"/>' +
  '<w:bookmarkEnd w:id="12"/></w:p>';
const UNIQUE = ['between', 'cross1', 'cross2', 'Dup', 'DUP', 'cell', 'pt'];

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});
function watchRemovals() {
  const together = spyOn(many, 'removeNodesTogether');
  const single = spyOn(edit, 'removeNode');
  spies.push(together, single);
  return { together, single };
}

describe('batched bookmark pair removal', () => {
  test('1022 enclosed pairs leave with one rebuild in a preview and in a transaction', () => {
    const count = 1024;
    const part = load(markedBody(count));
    const ops = markedSelection(part, count);
    expect(ops).toHaveLength(count - 2);
    const recorder = bookmarkPairScanTestRecorder();
    recorder.reset();
    const removals = watchRemovals();

    const preview = previewRangeDeletion(part, ops);
    expect(preview.refusal).toBeNull();
    // One rebuild for all 2044 markers, and no rebuild for each marker.
    expect(removals.together.mock.calls.map((call) => call[1].length)).toEqual([2 * ops.length]);
    expect(removals.single).not.toHaveBeenCalled();
    expect(listBookmarkPairs(preview.part)).toEqual([]);
    expect(recorder.scans).toBe(0);
    // Compared afterwards: the 1022 roots of the reference leave the pair cache.
    const reference = oneByOne(part, ops);
    expect(serializeOoxmlPart(preview.part)).toBe(reference.xml);

    // The moved index answers as a new index of the same tree does.
    const fresh = { ...preview.part, root: { ...preview.part.root } };
    for (let index = 0; index < count; index += 1) {
      const id = PARAGRAPH(index);
      expect(edit.findNode(preview.part, id)).toBe(edit.findNode(fresh, id));
      expect(edit.parentNodeOf(preview.part, id)?.id).toBe(edit.parentNodeOf(fresh, id)?.id);
    }
    for (const op of ops) expect(edit.findNode(preview.part, op.pair!.startNodeId)).toBeNull();

    removals.together.mockClear();
    removals.single.mockClear();
    const store = new TreeDocumentStore(part);
    expect(transacted(store, ops).ok).toBe(true);
    expect(removals.together).toHaveBeenCalledTimes(1);
    expect(removals.single).not.toHaveBeenCalled();
    expect(serializeOoxmlPart(store.part)).toBe(reference.xml);
    store.undo();
    expect(serializeOoxmlPart(store.part)).toBe(serializeOoxmlPart(part));
    store.redo();
    expect(serializeOoxmlPart(store.part)).toBe(reference.xml);
  });

  test('a transaction removes the pairs first, then applies the text edits one by one', () => {
    const count = 16;
    const part = load(markedBody(count));
    const text: TreeDocOp[] = [
      { op: 'deleteText', paragraphId: PARAGRAPH(0), start: 1, end: 2 },
      { op: 'insertText', paragraphId: PARAGRAPH(0), offset: 1, text: 'x' },
    ];
    const ops = [...markedSelection(part, count), ...text];
    const removals = watchRemovals();
    const store = new TreeDocumentStore(part);
    expect(transacted(store, ops).ok).toBe(true);
    expect(removals.together).toHaveBeenCalledTimes(1);
    expect(serializeOoxmlPart(store.part)).toBe(oneByOne(part, ops).xml);
  });

  test('unique pairs of mixed markup give the tree and lists of one-by-one removal', () => {
    const part = load(MIXED);
    const pairs = listBookmarkPairs(part);
    const ops = UNIQUE.map((name) => pairOp(pairs.find((record) => record.name === name)!));
    const removals = watchRemovals();
    const preview = previewRangeDeletion(part, ops);
    expect(removals.together).toHaveBeenCalledTimes(1);
    expect(serializeOoxmlPart(preview.part)).toBe(oneByOne(part, ops).xml);
    const fresh = { ...preview.part, root: { ...preview.part.root } };
    expect(listBookmarkPairs(preview.part)).toEqual(listBookmarkPairs(fresh));
    expect(listBookmarks(preview.part)).toEqual(listBookmarks(fresh));
    expect(listBookmarkPairs(preview.part).map((record) => record.name)).toEqual(['x', 'y', 'n1']);
  });

  test('a shared w:id applies each op by itself and pairs the next marker', () => {
    const part = load(MIXED);
    const pairs = listBookmarkPairs(part);
    const ops = ['cross1', 'n1', 'x', 'pt'].map((name) =>
      pairOp(pairs.find((record) => record.name === name)!)
    );
    const removals = watchRemovals();
    const reference = oneByOne(part, ops);
    removals.single.mockClear();
    expect(previewed(part, ops)).toEqual(reference);
    expect(removals.together).not.toHaveBeenCalled();
    expect(removals.single).toHaveBeenCalledTimes(2 * ops.length);
    const store = new TreeDocumentStore(part);
    expect(transacted(store, ops).ok).toBe(true);
    expect(serializeOoxmlPart(store.part)).toBe(reference.xml);
  });

  test('each adversarial run refuses at the same op as one-by-one removal', () => {
    const part = load(MIXED);
    const pairs = listBookmarkPairs(part);
    const named = (name: string) => pairOp(pairs.find((record) => record.name === name)!);
    const cross1 = named('cross1');
    const cross2 = named('cross2');
    const cases: Record<string, readonly TreeDocOp[]> = {
      'the same pair twice': [cross1, named('pt'), cross1],
      'two ops with one start': [
        cross1,
        { ...cross2, pair: { startNodeId: cross1.pair!.startNodeId, endNodeId: 'x' } },
      ],
      'a mismatched end': [
        named('pt'),
        {
          ...cross1,
          pair: { startNodeId: cross1.pair!.startNodeId, endNodeId: cross2.pair!.endNodeId },
        },
      ],
      'a wrong name': [named('pt'), { ...cross1, name: 'cross2' }],
      'an unknown start': [
        named('pt'),
        { ...cross1, pair: { startNodeId: 'none', endNodeId: 'none' } },
      ],
      'a missing pair object': [named('pt'), { ...cross1, pair: null } as unknown as TreeDocOp],
      'keepFirst with a pair': [named('pt'), { ...cross1, keepFirst: true }],
      'an empty name': [named('pt'), { ...cross1, name: '' }],
    };
    for (const [label, ops] of Object.entries(cases)) {
      const reference = oneByOne(part, ops);
      expect(reference.refusal, label).not.toBeNull();
      expect(previewed(part, ops), label).toEqual(reference);
      const store = new TreeDocumentStore(part);
      const outcome = transacted(store, ops);
      expect(outcome.ok ? null : outcome.reason, label).toBe(reference.refusal);
      expect(serializeOoxmlPart(store.part), label).toBe(serializeOoxmlPart(part));
    }
  });

  test('a locked or bound pair refuses the run as one-by-one removal does', () => {
    for (const properties of [
      '<w:lock w:val="contentLocked"/>',
      '<w:dataBinding w:storeItemID="{123}" w:xpath="/value"/>',
    ]) {
      const part = load(
        markedBody(4) +
          `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent><w:p>` +
          '<w:bookmarkStart w:id="40" w:name="held"/><w:r><w:t>K</w:t></w:r>' +
          '<w:bookmarkEnd w:id="40"/></w:p></w:sdtContent></w:sdt>'
      );
      const ops = listBookmarkPairs(part).map(pairOp);
      expect(ops).toHaveLength(3);
      const reference = oneByOne(part, ops);
      expect(reference.refusal).not.toBeNull();
      expect(previewed(part, ops)).toEqual(reference);
      const store = new TreeDocumentStore(part);
      const outcome = transacted(store, ops);
      expect(outcome.ok ? null : outcome.reason).toBe(reference.refusal);
    }
  });

  test('a journal capture refuses the batch, so collaboration records each marker', () => {
    const part = load(markedBody(8));
    const host = {};
    const stop = observeCanonicalPrimitiveJournal(host, () => {});
    try {
      const ids = markedSelection(part, 8).flatMap((op) => [
        op.pair!.startNodeId,
        op.pair!.endNodeId,
      ]);
      const inside = runObservedStoreTransaction(
        host,
        () => many.removeNodesTogether(part, ids),
        () => false
      );
      expect(inside).toBeNull();
      expect(many.removeNodesTogether(part, ids)?.ok).toBe(true);
    } finally {
      stop();
    }
  });

  test('the primitive refuses a repeated id, a held node, and the root', () => {
    const part = load(markedBody(4));
    const [op] = markedSelection(part, 4);
    const start = op!.pair!.startNodeId;
    expect(many.removeNodesTogether(part, [start, start])).toBeNull();
    expect(many.removeNodesTogether(part, [PARAGRAPH(1), start])).toBeNull();
    expect(many.removeNodesTogether(part, [part.root.id])).toBeNull();
    expect(many.removeNodesTogether(part, ['missing'])).toBeNull();
    expect(many.removeNodesTogether(part, [])).toBeNull();
  });
});

// Pairs match by w:id (§17.13.6.1), and a file can repeat a w:id. A pair whose start is the first
// marker of its w:id or follows an end of it, and whose end is the next marker of that w:id, is
// detachable: other markers keep their pairs when it leaves, so such pairs leave in one rebuild.
// A pair whose start follows another start of its w:id applies each op by itself.
describe('batched removal of pairs that share a w:id', () => {
  for (const [label, idOf] of [
    ['one w:id', () => '7'],
    ['eight w:id values', (index: number) => String(index % 8)],
  ] as const) {
    test(`1022 disjoint pairs with ${label} leave with one rebuild and no pair scan`, () => {
      const count = 1024;
      const part = load(markedBody(count, idOf));
      const ops = markedSelection(part, count);
      expect(ops).toHaveLength(count - 2);
      const recorder = bookmarkPairScanTestRecorder();
      recorder.reset();
      const removals = watchRemovals();

      const preview = previewRangeDeletion(part, ops);
      expect(preview.refusal).toBeNull();
      expect(removals.together.mock.calls.map((call) => call[1].length)).toEqual([2 * ops.length]);
      expect(removals.single).not.toHaveBeenCalled();
      expect(recorder.scans).toBe(0);
      expect(listBookmarkPairs(preview.part)).toEqual([]);

      removals.together.mockClear();
      const store = new TreeDocumentStore(part);
      expect(transacted(store, ops).ok).toBe(true);
      expect(removals.together).toHaveBeenCalledTimes(1);
      expect(removals.single).not.toHaveBeenCalled();
      expect(recorder.scans).toBe(0);

      const reference = oneByOne(part, ops);
      expect(serializeOoxmlPart(preview.part)).toBe(reference.xml);
      expect(serializeOoxmlPart(store.part)).toBe(reference.xml);
      store.undo();
      expect(serializeOoxmlPart(store.part)).toBe(serializeOoxmlPart(part));
      store.redo();
      expect(serializeOoxmlPart(store.part)).toBe(reference.xml);
    });
  }

  test('one-by-one removal of disjoint pairs with one w:id derives each list', () => {
    const count = 64;
    const part = load(markedBody(count, () => '7'));
    const ops = markedSelection(part, count);
    const recorder = bookmarkPairScanTestRecorder();
    recorder.reset();
    let current = part;
    for (const op of ops) {
      const result = applyTreeOp(current, op, { deferValidation: true });
      if (!result.ok) throw new Error(result.reason);
      current = result.part;
    }
    expect(recorder.scans).toBe(0);
    expect(listBookmarkPairs(current)).toEqual([]);
  });

  test('a partial run of disjoint pairs keeps the other pairs of the w:id listed', () => {
    const count = 12;
    const part = load(markedBody(count, () => '7'));
    const order = Array.from({ length: count }, (_, index) => PARAGRAPH(index));
    const ops = enclosedBookmarkDeletions(
      part,
      { paragraphId: order[3]!, offset: 0 },
      { paragraphId: order[8]!, offset: 2 },
      order
    );
    expect(ops.map((op) => op.name)).toEqual(['b3', 'b4', 'b5', 'b6', 'b7', 'b8']);
    const removals = watchRemovals();
    const preview = previewRangeDeletion(part, ops);
    expect(removals.together).toHaveBeenCalledTimes(1);
    expect(serializeOoxmlPart(preview.part)).toBe(oneByOne(part, ops).xml);
    const fresh = { ...preview.part, root: { ...preview.part.root } };
    expect(listBookmarkPairs(preview.part)).toEqual(listBookmarkPairs(fresh));
    expect(listBookmarkPairs(preview.part).map((record) => record.name)).toEqual([
      'b1',
      'b2',
      'b9',
      'b10',
    ]);
  });

  const start = (id: string, name: string, extra = '') =>
    `<w:bookmarkStart w:id="${id}" w:name="${name}"${extra}/>`;
  const end = (id: string) => `<w:bookmarkEnd w:id="${id}"/>`;
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  const disjoint = (name: string) => `<w:p>${start('7', name)}${run(name)}${end('7')}</w:p>`;
  // Each body holds two disjoint pairs "a" and "b" with w:id 7, and other markers of w:id 7.
  // Only an open start before "a" or "b" takes their end, so only then "a" or "b" is unlisted.
  const OTHER_MARKERS: Record<string, string> = {
    'a nested start': `<w:p>${start('7', 'n1')}${start('7', 'n2')}${run('N')}${end('7')}${end('7')}</w:p>`,
    'a start without an end': `<w:p>${start('7', 'open')}${run('O')}</w:p>`,
    'an end without a start': `<w:p>${end('7')}${run('E')}</w:p>`,
    'an unlisted long name': `<w:p>${start('7', 'L'.repeat(257))}${run('L')}${end('7')}</w:p>`,
    'an unlisted empty name': `<w:p>${start('7', '')}${run('M')}${end('7')}</w:p>`,
    'a start without a name': `<w:p><w:bookmarkStart w:id="7"/>${run('U')}${end('7')}</w:p>`,
    'a pair with a second end': `<w:p>${start('7', 'x')}${run('X')}${end('7')}${end('7')}</w:p>`,
  };

  for (const [label, extra] of Object.entries(OTHER_MARKERS)) {
    for (const where of ['before', 'between', 'after'] as const) {
      test(`${label} ${where} the pairs gives the result of one-by-one removal`, () => {
        const parts = [disjoint('a'), disjoint('b')];
        parts.splice(where === 'before' ? 0 : where === 'between' ? 1 : 2, 0, extra);
        const part = load(`<w:p>${run('head')}</w:p>${parts.join('')}<w:p>${run('tail')}</w:p>`);
        const pairs = listBookmarkPairs(part);
        // An open start can take the end of "b", so only the listed pairs are removed.
        const ops = pairs
          .filter((record) => record.name === 'a' || record.name === 'b')
          .map(pairOp);
        expect(ops.length).toBeGreaterThan(0);
        const unlisted = label === 'a start without an end' && where !== 'after';
        expect(ops).toHaveLength(unlisted ? 1 : 2);
        const removals = watchRemovals();
        const preview = previewRangeDeletion(part, ops);
        // Both listed pairs are detachable, so two of them leave in one rebuild.
        expect(removals.together).toHaveBeenCalledTimes(unlisted ? 0 : 1);
        const fresh = { ...preview.part, root: { ...preview.part.root } };
        expect(listBookmarkPairs(preview.part)).toEqual(listBookmarkPairs(fresh));
        const reference = oneByOne(part, ops);
        expect({ xml: serializeOoxmlPart(preview.part), refusal: preview.refusal }).toEqual(
          reference
        );
        const store = new TreeDocumentStore(part);
        expect(transacted(store, ops).ok).toBe(reference.refusal === null);
        expect(serializeOoxmlPart(store.part)).toBe(reference.xml);
      });
    }
  }

  test('column bookmarks and markers between blocks with one w:id still leave together', () => {
    const part = load(
      `${start('7', 'blk')}<w:p>${run('head')}</w:p>${end('7')}` +
        '<w:tbl><w:tr><w:tc><w:p>' +
        `${start('7', 'col', ' w:colFirst="0" w:colLast="1"')}${run('cell')}${end('7')}` +
        '</w:p></w:tc></w:tr></w:tbl>' +
        `${disjoint('a')}<w:p>${run('tail')}${start('7', 'pt')}${end('7')}</w:p>`
    );
    const pairs = listBookmarkPairs(part);
    expect(pairs.map((record) => record.name)).toEqual(['blk', 'col', 'a', 'pt']);
    const ops = ['col', 'pt', 'blk'].map((name) =>
      pairOp(pairs.find((record) => record.name === name)!)
    );
    const removals = watchRemovals();
    const preview = previewRangeDeletion(part, ops);
    expect(removals.together).toHaveBeenCalledTimes(1);
    expect(serializeOoxmlPart(preview.part)).toBe(oneByOne(part, ops).xml);
    const fresh = { ...preview.part, root: { ...preview.part.root } };
    expect(listBookmarkPairs(preview.part)).toEqual(listBookmarkPairs(fresh));
  });
  // The scan ignores a second start with the same open w:id. Removing the
  // first pair could make that second start match a later end.
  for (const [label, ignored] of [
    ['a listed start', start('7', 'later')],
    ['a start without a name', '<w:bookmarkStart w:id="7"/>'],
  ] as const) {
    test(`${label} after an open start keeps the run on one-by-one removal`, () => {
      const part = load(
        `<w:p>${run('head')}</w:p>` +
          `<w:p>${start('7', 'open')}${run('O')}${ignored}${run('I')}${end('7')}</w:p>` +
          `${disjoint('b')}<w:p>${run('tail')}</w:p>`
      );
      const pairs = listBookmarkPairs(part);
      expect(pairs.map((record) => record.name)).toEqual(['open', 'b']);
      const ops = pairs.map(pairOp);
      const removals = watchRemovals();
      const reference = oneByOne(part, ops);
      if (label === 'a listed start') expect(reference.refusal).not.toBeNull();
      const preview = previewRangeDeletion(part, ops);
      expect(removals.together).not.toHaveBeenCalled();
      expect({ xml: serializeOoxmlPart(preview.part), refusal: preview.refusal }).toEqual(
        reference
      );
      const store = new TreeDocumentStore(part);
      const outcome = transacted(store, ops);
      expect(outcome.ok ? null : outcome.reason).toBe(reference.refusal);
      expect(serializeOoxmlPart(store.part)).toBe(
        reference.refusal ? serializeOoxmlPart(part) : reference.xml
      );
    });
  }

  test('a pair after an unlisted start of its w:id applies each op by itself', () => {
    const part = load(
      `<w:p>${run('head')}</w:p><w:p>${start('7', '')}${run('M')}</w:p>` +
        `${disjoint('a')}${disjoint('b')}<w:p>${run('tail')}</w:p>`
    );
    const ops = listBookmarkPairs(part).map(pairOp);
    expect(ops.map((op) => op.name)).toEqual(['a', 'b']);
    const removals = watchRemovals();
    const preview = previewRangeDeletion(part, ops);
    expect(removals.together).not.toHaveBeenCalled();
    expect({ xml: serializeOoxmlPart(preview.part), refusal: preview.refusal }).toEqual(
      oneByOne(part, ops)
    );
  });

  // One unmatched marker of the shared w:id at the end of the part keeps the other pairs
  // detachable, so it does not disable the batch.
  for (const [label, trailing] of [
    ['start', start('7', 'open')],
    ['end', end('7')],
    ['start without a name', '<w:bookmarkStart w:id="7"/>'],
  ] as const) {
    test(`1000 pairs with one w:id and a trailing unmatched ${label} leave in one rebuild`, () => {
      const count = 1002;
      const body = markedBody(count, () => '7');
      const part = load(body.replace(/<\/w:p>$/, `${trailing}</w:p>`));
      const ops = markedSelection(part, count);
      expect(ops).toHaveLength(1000);
      const recorder = bookmarkPairScanTestRecorder();
      recorder.reset();
      const removals = watchRemovals();

      const preview = previewRangeDeletion(part, ops);
      expect(preview.refusal).toBeNull();
      expect(removals.together.mock.calls.map((call) => call[1].length)).toEqual([2 * ops.length]);
      expect(removals.single).not.toHaveBeenCalled();
      // The selection read the one scan of the first root. The preview derived its result.
      expect(recorder.scans).toBe(0);

      const store = new TreeDocumentStore(part);
      expect(transacted(store, ops).ok).toBe(true);
      // Each operation rebuilt the ancestors once, first the preview and then the store.
      expect(removals.together).toHaveBeenCalledTimes(2);
      expect(recorder.scans).toBe(0);
      const fresh = { ...preview.part, root: { ...preview.part.root } };
      expect(listBookmarkPairs(preview.part)).toEqual(listBookmarkPairs(fresh));
      expect(recorder.scans).toBe(1);

      // The reference applies each op, and each op derives its list without a scan.
      recorder.reset();
      const reference = oneByOne(part, ops);
      expect(recorder.scans).toBe(0);
      expect(serializeOoxmlPart(preview.part)).toBe(reference.xml);
      expect(serializeOoxmlPart(store.part)).toBe(reference.xml);
      store.undo();
      expect(serializeOoxmlPart(store.part)).toBe(serializeOoxmlPart(part));
    });
  }
});
