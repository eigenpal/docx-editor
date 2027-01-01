// The projection of final note marks (CT_FtnEdnRef, ECMA-376 Part 1 §17.11.14) reuses an
// unchanged page. Every interim publication and every edit projects all pages.
import { expect, test } from 'bun:test';
import { reprojectBodyNoteMarks } from '../note-mark-projection.ts';
import { noteMarkKey } from '../note-projection.ts';
import type { PageRecord, SemanticLayout } from '../semantic-records.ts';

/** Fragments whose `lines` count their reads, so a test sees each walk. */
function pageWithReference(index: number, noteId: number | null) {
  let walks = 0;
  const spans = [
    { text: 'body', projected: false },
    ...(noteId === null
      ? []
      : [
          {
            text: '?',
            projected: true,
            noteNav: { direction: 'to-note', scopeId: noteMarkKey('footnote', noteId) },
          },
        ]),
  ];
  const paragraph = {
    kind: 'paragraph',
    get lines() {
      walks += 1;
      return [{ spans }];
    },
  };
  const page = { index, fragments: [paragraph] } as unknown as PageRecord;
  return { page, walks: () => walks };
}

const layoutOf = (...pages: PageRecord[]) => ({ revision: 1, pages }) as unknown as SemanticLayout;
const marksOf = (entries: Record<number, string | null>) => ({
  marks: new Map(
    Object.entries(entries).map(([id, mark]) => [noteMarkKey('footnote', Number(id)), mark])
  ),
});
const markText = (page: PageRecord) => {
  const block = page.fragments[0]!;
  if (block.kind !== 'paragraph') throw new Error('expected a paragraph');
  return block.lines[0]!.spans[1]?.text;
};

test('a page with the same marks returns the same page without a walk', () => {
  const cited = pageWithReference(0, 1);
  const plain = pageWithReference(1, null);
  const layout = layoutOf(cited.page, plain.page);
  const first = reprojectBodyNoteMarks(layout, marksOf({ 1: 'i' }));
  const walks = [cited.walks(), plain.walks()];

  // A new mark for a note on another page must not touch these pages.
  const second = reprojectBodyNoteMarks(
    layoutOf(cited.page, plain.page),
    marksOf({ 1: 'i', 2: 'ii' })
  );
  expect(second.pages[0]).toBe(first.pages[0]!);
  expect(second.pages[1]).toBe(plain.page);
  expect([cited.walks(), plain.walks()]).toEqual(walks);
  expect(markText(second.pages[0]!)).toBe('i');
});

test('a changed, removed, or suppressed mark projects the page again', () => {
  const { page } = pageWithReference(0, 1);
  const shown = (entries: Record<number, string | null>) =>
    markText(reprojectBodyNoteMarks(layoutOf(page), marksOf(entries)).pages[0]!);
  expect(shown({ 1: 'i' })).toBe('i');
  expect(shown({ 1: 'ii' })).toBe('ii');
  // A custom mark suppresses the automatic one; a dangling reference keeps its text.
  expect(shown({ 1: null })).toBe('');
  expect(shown({ 2: 'i' })).toBe('?');
  expect(shown({ 1: 'i' })).toBe('i');
});

test('a new page over the same fragments keeps its own fields', () => {
  const { page, walks } = pageWithReference(0, 1);
  const marks = marksOf({ 1: 'i' });
  reprojectBodyNoteMarks(layoutOf(page), marks);
  const before = walks();
  const moved = { ...page, index: 4 };
  const shown = reprojectBodyNoteMarks(layoutOf(moved), marks).pages[0]!;
  expect(walks()).toBe(before);
  expect(shown.index).toBe(4);
  expect(markText(shown)).toBe('i');
});
