// The link between a cut and the paste of that cut (`clipboard-cut-link.ts`): the cut id
// rides on the clipboard fragment, only the session's last cut matches, and only the first
// journal a linked run publishes carries the mark.

import { describe, expect, test } from 'bun:test';
import { cutIdFromHtml, withCutId, wrapInteropHtml } from '../clipboard-fragment-codec.ts';
import { asPasteOfCut, linkCut, linkDrag, pastedCutOf } from '../clipboard-cut-link.ts';
import {
  notePastedFragment,
  observeCanonicalPrimitiveJournal,
  runObservedStoreTransaction,
} from '../../store/package/canonical-primitive-capture.ts';
import {
  clipboardMoveOfJournal,
  cutLinksOfJournal,
  type CanonicalPrimitiveJournal,
} from '../../store/package/canonical-primitive-journal.ts';

const fragmentHtml = wrapInteropHtml('<p>Text</p>', {
  bytes: new Uint8Array([1, 2, 3]),
  lastMarkCovered: true,
});

describe('cut id on the clipboard fragment', () => {
  test('a marked fragment names its cut, and keeps its other attributes', () => {
    const marked = withCutId(fragmentHtml, '0123456789abcdef0123456789abcdef');
    expect(cutIdFromHtml(marked)).toBe('0123456789abcdef0123456789abcdef');
    expect(marked.replace(' data-docx-cut="0123456789abcdef0123456789abcdef"', '')).toBe(
      fragmentHtml
    );
    expect(cutIdFromHtml(fragmentHtml)).toBeNull();
  });

  test('HTML without a fragment, or an id of another shape, names no cut', () => {
    expect(withCutId('<p>Text</p>', '0123456789abcdef0123456789abcdef')).toBe('<p>Text</p>');
    expect(
      cutIdFromHtml('<p data-docx-cut="0123456789abcdef0123456789abcdef">Text</p>')
    ).toBeNull();
    expect(withCutId(fragmentHtml, 'a"b')).toBe(fragmentHtml);
    const forged = fragmentHtml.replace('<div ', '<div data-docx-cut="a b" ');
    expect(cutIdFromHtml(forged)).toBeNull();
  });
});

describe('a paste of the cut', () => {
  test("only the session's last cut matches its own fragment", () => {
    const session = {};
    const other = {};
    const first = linkCut(session, { text: 'Text', html: fragmentHtml, sourceParagraphIds: ['p'] });
    expect(first.remove(() => true)).toBe(true);
    const second = linkCut(session, {
      text: 'Text',
      html: fragmentHtml,
      sourceParagraphIds: ['p'],
    });
    expect(second.remove(() => true)).toBe(true);
    const secondId = cutIdFromHtml(second.flavours.html!);
    expect(secondId).not.toBeNull();
    expect(pastedCutOf(session, second.flavours.html)).toBe(secondId);
    // An older cut, another session, a copy without a cut id: no link.
    expect(pastedCutOf(session, first.flavours.html)).toBeNull();
    expect(pastedCutOf(other, second.flavours.html)).toBeNull();
    expect(pastedCutOf(session, fragmentHtml)).toBeNull();
  });

  test('a refused cut is not remembered, and a drawing copy is not marked', () => {
    const session = {};
    const refused = linkCut(session, {
      text: 'Text',
      html: fragmentHtml,
      sourceParagraphIds: ['p'],
    });
    expect(refused.remove(() => false)).toBe(false);
    expect(pastedCutOf(session, refused.flavours.html)).toBeNull();
    const drawing = { text: '', html: fragmentHtml, drawingNodeId: 'n1' };
    expect(linkCut(session, drawing).flavours).toBe(drawing);
  });

  test('a deferred HTML flavour carries the cut id too', async () => {
    const cut = linkCut(
      {},
      {
        text: 'Text',
        html: null,
        pendingHtml: Promise.resolve(fragmentHtml),
        sourceParagraphIds: ['p'],
      }
    );
    expect(cutIdFromHtml((await cut.flavours.pendingHtml)!)).not.toBeNull();
  });
});

describe('the journal mark', () => {
  test('only the first journal of a linked run carries the cut or the paste', () => {
    const store = {};
    const seen: CanonicalPrimitiveJournal[] = [];
    const stop = observeCanonicalPrimitiveJournal(store, (journal) => seen.push(journal));
    const transaction = () =>
      runObservedStoreTransaction(
        store,
        () => 1,
        () => true
      );
    const session = {};
    linkCut(session, { text: 'Text', html: fragmentHtml, sourceParagraphIds: ['p'] }).remove(() => {
      transaction();
      transaction();
      return true;
    });
    asPasteOfCut('cut-2', transaction);
    asPasteOfCut(null, transaction);
    transaction();
    stop();
    const marks = seen.map((journal) => clipboardMoveOfJournal(journal));
    expect(marks[0]?.kind).toBe('cut');
    expect(marks.slice(1)).toEqual([
      undefined,
      { kind: 'paste', id: 'cut-2' },
      undefined,
      undefined,
    ]);
  });

  test('a clipboard journal keeps the copied paragraph order and the destination offsets', () => {
    const store = {};
    const session = {};
    const seen: CanonicalPrimitiveJournal[] = [];
    const stop = observeCanonicalPrimitiveJournal(store, (journal) => seen.push(journal));
    const paragraphs = ['first', 'second'];
    const landed = [
      { paragraphId: 'target', offset: 3 },
      { paragraphId: 'next', offset: 0 },
    ];
    const cut = linkCut(session, {
      text: 'Text',
      html: fragmentHtml,
      sourceParagraphIds: paragraphs,
    });
    const cutId = cutIdFromHtml(cut.flavours.html!)!;
    cut.remove(() =>
      runObservedStoreTransaction(
        store,
        () => true,
        (value) => value
      )
    );
    asPasteOfCut(cutId, () =>
      runObservedStoreTransaction(
        store,
        () => notePastedFragment(() => landed),
        () => true
      )
    );
    stop();
    expect(seen.map(cutLinksOfJournal)).toEqual([
      { cut: { cutId, paragraphIds: paragraphs } },
      { paste: { cutId, landed } },
    ]);
  });

  test('a run without an observer leaves no mark for a later transaction', () => {
    const store = {};
    asPasteOfCut('cut-3', () =>
      runObservedStoreTransaction(
        store,
        () => 1,
        () => true
      )
    );
    const seen: CanonicalPrimitiveJournal[] = [];
    const stop = observeCanonicalPrimitiveJournal(store, (journal) => seen.push(journal));
    runObservedStoreTransaction(
      store,
      () => 1,
      () => true
    );
    stop();
    expect(seen.map((journal) => clipboardMoveOfJournal(journal))).toEqual([undefined]);
  });
});

describe('a text drag', () => {
  test('its fragment names it only while its landing runs, and the last cut stays', () => {
    const session = {};
    const cut = linkCut(session, { text: 'Text', html: fragmentHtml, sourceParagraphIds: ['p'] });
    expect(cut.remove(() => true)).toBe(true);
    const drag = linkDrag(session, fragmentHtml);
    const dragId = cutIdFromHtml(drag.html);
    expect(dragId).not.toBeNull();
    expect(dragId).not.toBe(cutIdFromHtml(cut.flavours.html!));
    expect(drag.remove(() => pastedCutOf(session, drag.html))).toBeNull();
    expect(drag.land(() => pastedCutOf(session, drag.html))).toBe(dragId);
    expect(drag.land(() => pastedCutOf({}, drag.html))).toBeNull();
    expect(pastedCutOf(session, drag.html)).toBeNull();
    // The clipboard cut still links its own paste after the drag.
    expect(pastedCutOf(session, cut.flavours.html)).toBe(cutIdFromHtml(cut.flavours.html!));
  });

  test('its removal and landing journals say drag', () => {
    const store = {};
    const seen: CanonicalPrimitiveJournal[] = [];
    const stop = observeCanonicalPrimitiveJournal(store, (journal) => seen.push(journal));
    const transaction = () =>
      runObservedStoreTransaction(
        store,
        () => 1,
        () => true
      );
    const session = {};
    const drag = linkDrag(session, fragmentHtml);
    const id = cutIdFromHtml(drag.html)!;
    drag.remove(transaction);
    transaction();
    drag.land(() => asPasteOfCut(pastedCutOf(session, drag.html), transaction));
    asPasteOfCut(id, transaction);
    stop();
    expect(seen.map((journal) => clipboardMoveOfJournal(journal))).toEqual([
      { kind: 'cut', id, drag: true },
      undefined,
      { kind: 'paste', id, drag: true },
      { kind: 'paste', id },
    ]);
  });

  test('HTML without an embedded fragment lands unlinked', () => {
    const drag = linkDrag({}, '<p>Text</p>');
    expect(drag.html).toBe('<p>Text</p>');
    expect(drag.land(() => 1)).toBe(1);
  });
});
