// A transaction that splits a paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) records, beside
// its journal, the first character of the paragraph's old text the split moved, the paragraphs
// a join of the same transaction merged in, and the old text it deleted. A collaboration
// writer cannot read that from the journal's tree effects. The record is exact or absent: an
// edit of the paragraph the tracker cannot follow leaves no record, never a guess.

import { describe, expect, test } from 'bun:test';
import {
  flushPendingCanonicalJournals,
  observeCanonicalPrimitiveJournal,
  splitCutsOfJournal,
} from '../../collaboration/primitive-journal.ts';
import type { CanonicalSplitCut } from '../package/canonical-primitive-journal.ts';
import type { OoxmlNode } from '../package/ooxml-tree.ts';
import type { TreeDocOp } from '../store/tree-ops.ts';
import { MAX_TRACKED_LENGTH, observeSplitCutReads } from '../store/split-cut-tracker.ts';
import {
  openStore,
  paragraphIds,
  plainDoc,
} from './canonical-primitive-journal-coverage-support.ts';

const BODY = { kind: 'body' } as const;

/** The id of the text value that holds paragraph `index`'s text, as "Hello" or "World". */
function textValueOf(store: ReturnType<typeof openStore>, index: number): string {
  const paragraphId = paragraphIds(store)[index]!;
  let found: string | null = null;
  const walk = (node: OoxmlNode, inside: boolean): void => {
    const here = inside || node.id === paragraphId;
    if (here && !found && node.kind === 'textValue') found = node.id;
    if (node.kind !== 'textValue') for (const child of node.children) walk(child, here);
  };
  walk(store.bodyStore().part.root, false);
  if (!found) throw new Error('missing text value');
  return found;
}

/** The cuts one transaction of `ops` records on the paragraph "Hello" + "World" document. */
function cutsOf(ops: (ids: readonly string[]) => readonly TreeDocOp[], body?: string) {
  const store = openStore(plainDoc(body));
  const ids = paragraphIds(store);
  const hello = textValueOf(store, 0);
  const world = textValueOf(store, 1);
  const cuts: (readonly CanonicalSplitCut[])[] = [];
  const stop = observeCanonicalPrimitiveJournal(store, (journal) =>
    cuts.push(splitCutsOfJournal(journal))
  );
  let result: { readonly ok: boolean } = { ok: false };
  expect(() => {
    result = store.transact(BODY, (ctx) => {
      for (const op of ops(ids)) expect(ctx.apply(op)).toBe(true);
    });
  }).not.toThrow();
  flushPendingCanonicalJournals(store);
  stop();
  expect(result.ok).toBe(true);
  expect(cuts).toHaveLength(1);
  return { ids, hello, world, cuts: cuts[0]! };
}

describe('split cuts', () => {
  test('a split names the first old character it moved', () => {
    const { ids, hello, cuts } = cutsOf(([id]) => [
      { op: 'splitParagraph', paragraphId: id!, offset: 2 },
    ]);
    expect(cuts).toEqual([
      {
        paragraphId: ids[0],
        nodeId: hello,
        offset: 2,
        joined: [],
        products: [expect.any(String)],
        deleted: [],
      },
    ]);
  });

  test('a pasted line before the caret moves the old text from the caret on', () => {
    // "One." and "Two." pasted at the start of "Hello": all of "Hello" moved, from its "H".
    const { hello, cuts } = cutsOf(([id]) => [
      { op: 'insertText', paragraphId: id!, offset: 0, text: 'One.Two.' },
      { op: 'splitParagraphMany', paragraphId: id!, offsets: [4] },
    ]);
    expect(cuts).toEqual([expect.objectContaining({ nodeId: hello, offset: 0 })]);
  });

  test('a paste after the end moves none of the old text, whatever it repeats', () => {
    const { cuts } = cutsOf(([id]) => [
      { op: 'insertText', paragraphId: id!, offset: 5, text: 'Hello' },
      { op: 'splitParagraphMany', paragraphId: id!, offsets: [5] },
    ]);
    expect(cuts).toEqual([expect.objectContaining({ nodeId: null, offset: 0 })]);
  });

  test('deleted text before the caret counts as old text that is gone', () => {
    // "He" deleted, then a split after "ll": the "o" moved, at offset 4 of the old value.
    const { ids, hello, cuts } = cutsOf(([id]) => [
      { op: 'deleteText', paragraphId: id!, start: 0, end: 2 },
      { op: 'splitParagraph', paragraphId: id!, offset: 2 },
    ]);
    expect(cuts).toEqual([
      {
        paragraphId: ids[0],
        nodeId: hello,
        offset: 4,
        joined: [],
        products: [expect.any(String)],
        deleted: [{ paragraphId: ids[0], nodeId: hello, offset: 0, length: 2 }],
      },
    ]);
  });

  test('a paste over a selection across paragraphs names the joined text it moved', () => {
    // "llo" and "Wo" selected and replaced by "X" and "Y": "He" stays, "rld" moves.
    const { ids, hello, world, cuts } = cutsOf(([first, second]) => [
      { op: 'deleteText', paragraphId: first!, start: 2, end: 5 },
      { op: 'deleteText', paragraphId: second!, start: 0, end: 2 },
      { op: 'joinParagraphs', firstId: first!, secondId: second! },
      { op: 'insertText', paragraphId: first!, offset: 2, text: 'XY' },
      { op: 'splitParagraphMany', paragraphId: first!, offsets: [3] },
    ]);
    expect(cuts).toEqual([
      {
        paragraphId: ids[0],
        nodeId: null,
        offset: 0,
        joined: [{ paragraphId: ids[1], nodeId: world, offset: 2 }],
        products: [expect.any(String)],
        deleted: [
          { paragraphId: ids[0], nodeId: hello, offset: 2, length: 3 },
          { paragraphId: ids[1], nodeId: world, offset: 0, length: 2 },
        ],
      },
    ]);
  });

  test('an edit the tracker cannot follow leaves no record', () => {
    const { cuts } = cutsOf(([id]) => [
      { op: 'insertTab', paragraphId: id!, offset: 1 },
      { op: 'splitParagraph', paragraphId: id!, offset: 3 },
    ]);
    expect(cuts).toEqual([]);
  });

  test('a second split of the same paragraph leaves no record', () => {
    const { cuts } = cutsOf(([id]) => [
      { op: 'splitParagraph', paragraphId: id!, offset: 4 },
      { op: 'splitParagraph', paragraphId: id!, offset: 2 },
    ]);
    expect(cuts).toEqual([]);
  });

  test('a split inside joined text names where it cut the joined text', () => {
    // The split falls inside "World": its "Wo" stays in the first paragraph, "rld" moves.
    const { ids, world, cuts } = cutsOf(([first, second]) => [
      { op: 'joinParagraphs', firstId: first!, secondId: second! },
      { op: 'splitParagraph', paragraphId: first!, offset: 7 },
    ]);
    expect(cuts).toEqual([
      expect.objectContaining({
        paragraphId: ids[0],
        nodeId: null,
        joined: [{ paragraphId: ids[1], nodeId: world, offset: 2 }],
      }),
    ]);
  });

  test('an insert past the tracked length leaves no record and does not throw', () => {
    const long = 'a'.repeat(Math.max(1_000_000, MAX_TRACKED_LENGTH));
    const { cuts } = cutsOf(([id]) => [
      { op: 'insertText', paragraphId: id!, offset: 2, text: long },
      { op: 'splitParagraphMany', paragraphId: id!, offsets: [3] },
    ]);
    expect(cuts).toEqual([]);
  });

  describe('suggesting mode', () => {
    // A deletion in suggesting mode marks text deleted (w:del, CT_RunTrackChange, ECMA-376
    // Part 1 §17.13.5.14) and keeps it, but removes text inside the author's own insertion
    // (w:ins, CT_RunTrackChange, §17.13.5.18). Only removed text is listed as deleted.
    const revision = { author: 'Alice', date: '2026-01-01T00:00:00Z' };
    const ins = (author: string, text: string) =>
      `<w:ins w:id="${author.length}" w:author="${author}" w:date="2026-01-01T00:00:00Z">` +
      `<w:r><w:t>${text}</w:t></w:r></w:ins>`;
    /** "Hel" and an insertion of "lo" by `author`, then "World". */
    const body = (author: string) =>
      `<w:p><w:r><w:t>Hel</w:t></w:r>${ins(author, 'lo')}</w:p>` +
      '<w:p><w:r><w:t>World</w:t></w:r></w:p><w:sectPr/>';
    /** The id of the text value that holds `value`. */
    const valueId = (value: string, bodyXml: string) => {
      const store = openStore(plainDoc(bodyXml));
      let found = '';
      const walk = (node: OoxmlNode): void => {
        if (node.kind === 'textValue') {
          if (node.value === value) found = node.id;
          return;
        }
        for (const child of node.children) walk(child);
      };
      walk(store.bodyStore().part.root);
      return found;
    };
    const pasteOver = (start: number, end: number, at: number) => (ids: readonly string[]) =>
      [
        { op: 'deleteText', paragraphId: ids[0]!, start, end, revision },
        { op: 'insertText', paragraphId: ids[0]!, offset: at, text: 'X.Y', revision },
        { op: 'splitParagraphMany', paragraphId: ids[0]!, offsets: [at + 2], revision },
      ] as TreeDocOp[];

    test("a deletion of the author's own insertion removes it", () => {
      const xml = body('Alice');
      const { ids, cuts } = cutsOf(pasteOver(3, 5, 3), xml);
      expect(cuts).toEqual([
        expect.objectContaining({
          nodeId: null,
          deleted: [{ paragraphId: ids[0], nodeId: valueId('lo', xml), offset: 0, length: 2 }],
        }),
      ]);
    });

    test("a deletion of another author's insertion marks it and keeps it", () => {
      // "lo" stays as deleted text, so the split at the end of the paste moves none of it.
      const { cuts } = cutsOf(pasteOver(3, 5, 5), body('Bob'));
      expect(cuts).toEqual([expect.objectContaining({ nodeId: null, deleted: [] })]);
    });

    test('a deletion over both removes only the own insertion', () => {
      // "l" of "Hel" stays marked deleted; "lo" goes. The paste lands after the marked "l".
      const xml = body('Alice');
      const { ids, cuts } = cutsOf(pasteOver(2, 5, 3), xml);
      expect(cuts).toEqual([
        expect.objectContaining({
          nodeId: null,
          deleted: [{ paragraphId: ids[0], nodeId: valueId('lo', xml), offset: 0, length: 2 }],
        }),
      ]);
    });

    test('a suggested merge at a mark the author inserted joins the paragraphs', () => {
      const xml =
        '<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="Alice" w:date="2026-01-01T00:00:00Z"/>' +
        '</w:rPr></w:pPr><w:r><w:t>Hello</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>World</w:t></w:r></w:p><w:sectPr/>';
      const { ids, cuts } = cutsOf(
        ([first, second]) => [
          { op: 'proposeParagraphMerge', paragraphId: second!, revision },
          { op: 'insertText', paragraphId: first!, offset: 7, text: 'X.Y', revision },
          { op: 'splitParagraphMany', paragraphId: first!, offsets: [9], revision },
        ],
        xml
      );
      // "HelloWo" and "X." stay; "Y" and "rld" move.
      expect(cuts).toEqual([
        expect.objectContaining({
          paragraphId: ids[0],
          nodeId: null,
          joined: [{ paragraphId: ids[1], nodeId: valueId('World', xml), offset: 2 }],
        }),
      ]);
    });
  });

  describe('the work of typing', () => {
    // A paragraph of a million characters: typing in it must not read it.
    const body =
      `<w:p><w:r><w:t>${'a'.repeat(1_000_000)}</w:t></w:r></w:p>` +
      '<w:p><w:r><w:t>World</w:t></w:r></w:p><w:sectPr/>';

    test('a transaction without a split reads no text', () => {
      const store = openStore(plainDoc(body));
      const [id] = paragraphIds(store);
      const stop = observeCanonicalPrimitiveJournal(store, () => {});
      let read = 0;
      const stopReads = observeSplitCutReads((characters) => (read += characters));
      const started = performance.now();
      for (let key = 0; key < 200; key += 1) {
        const result = store.transact(BODY, (ctx) => {
          ctx.apply({ op: 'insertText', paragraphId: id!, offset: 10 + key, text: 'q' });
          ctx.apply({ op: 'deleteText', paragraphId: id!, start: 5, end: 6 });
        });
        expect(result.ok).toBe(true);
      }
      flushPendingCanonicalJournals(store);
      stop();
      stopReads();
      expect(read).toBe(0);
      // About a millisecond for each keystroke here; the bound only catches work per character.
      expect(performance.now() - started).toBeLessThan(10_000);
    });

    test('a split reads each paragraph it follows about once', () => {
      const store = openStore(plainDoc(body));
      const [id] = paragraphIds(store);
      const stop = observeCanonicalPrimitiveJournal(store, () => {});
      let read = 0;
      const stopReads = observeSplitCutReads((characters) => (read += characters));
      store.transact(BODY, (ctx) => {
        ctx.apply({ op: 'insertText', paragraphId: id!, offset: 3, text: 'One.Two.' });
        ctx.apply({ op: 'splitParagraphMany', paragraphId: id!, offsets: [7] });
      });
      flushPendingCanonicalJournals(store);
      stop();
      stopReads();
      expect(read).toBeGreaterThan(0);
      expect(read).toBeLessThanOrEqual(3 * 1_000_010);
    });
  });
});
