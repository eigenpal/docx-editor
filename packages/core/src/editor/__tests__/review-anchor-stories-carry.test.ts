import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer } from '../../layout/fixed-measurer.ts';
import { layoutSemanticDocument } from '../../layout/semantic-layout.ts';
import type {
  HeaderFooterStoryRecord,
  ParagraphFragmentRecord,
  SemanticLayout,
} from '../../layout/semantic-records.ts';
import { createAnchorIndex } from '../docx-editor-anchors.ts';
import { reviewPosition } from '../../layout/review-support.ts';

function fixture(): SemanticLayout {
  const parsed = readOoxmlPart(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:body><w:p><w:r><w:t>Anchor text</w:t></w:r></w:p></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw Error(parsed.reason);
  const layout = layoutSemanticDocument(parsed.part, 1, {
    measurer: createFixedMeasurer(),
    producer: 'test',
  });
  const page = layout.pages[0]!;
  const original = page.fragments[0]!;
  if (original.kind !== 'paragraph') throw Error('Expected paragraph');
  const named = (id: string): ParagraphFragmentRecord => ({
    ...original,
    paragraphId: id,
    lines: original.lines.map((line) => ({
      ...line,
      range: { ...line.range, paragraphId: id },
      spans: line.spans.map((span) => ({ ...span, range: { ...span.range, paragraphId: id } })),
    })),
  });
  const header: HeaderFooterStoryRecord = {
    kind: 'header',
    variant: 'default',
    partName: '/word/header1.xml',
    box: { ...page.contentBox, y: 10 },
    fragments: [named('header')],
  };
  return {
    ...layout,
    pages: [
      {
        ...page,
        header,
        footnotes: {
          kind: 'footnotes',
          placement: 'pageBottom',
          box: page.contentBox,
          notes: [
            {
              noteKind: 'footnote',
              noteId: 1,
              scopeId: 'footnote:1',
              mark: '1',
              box: { ...page.contentBox, y: 600 },
              fragments: [named('note')],
            },
          ],
        },
      },
      { ...page, index: 1, fragments: [], header },
    ],
  };
}

test('changed furniture and notes preserve first-occurrence anchors and old layouts', () => {
  const first = fixture();
  const read = createAnchorIndex();
  const original = read(first);
  const originalEntries = [...original];
  const changed: SemanticLayout = {
    ...first,
    revision: 2,
    pages: first.pages.map((page, i) => ({
      ...page,
      header: { ...page.header!, box: { ...page.header!.box, y: 30 + i * 100 } },
      ...(page.footnotes
        ? {
            footnotes: {
              ...page.footnotes,
              notes: page.footnotes.notes.map((note) => ({
                ...note,
                box: { ...note.box, y: 620 },
              })),
            },
          }
        : {}),
    })),
  };
  const carried = read(changed);
  expect([...carried].sort()).toEqual([...createAnchorIndex()(changed)].sort());
  expect(carried.get('header')?.contentY).toBe(30);
  expect(carried.get('header')?.pageIndex).toBe(0);
  expect(carried.get('note')?.contentY).toBe(620);
  expect([...original]).toEqual(originalEntries);

  // Removing the first occurrence makes the second page authoritative.
  const removed: SemanticLayout = {
    ...changed,
    revision: 3,
    pages: changed.pages.map((page, i) => (i === 0 ? { ...page, header: undefined } : page)),
  };
  expect([...read(removed)].sort()).toEqual([...createAnchorIndex()(removed)].sort());
  expect(read(removed).get('header')?.pageIndex).toBe(1);
});

// A paragraph can cross a page boundary inside a footnote or endnote
// (CT_FtnEdn, ECMA-376 Part 1, 17.11.10 and 17.11.2).
for (const kind of ['footnotes', 'endnotes'] as const) {
  test(`continued ${kind} use the line and origin of the page that holds the range`, () => {
    const layout = fixture();
    const area = layout.pages[0]!.footnotes!;
    const original = area.notes[0]!;
    const fragment = original.fragments[0] as ParagraphFragmentRecord;
    const boundary = fragment.lines[0]!.range.end;
    const pages: SemanticLayout['pages'] = layout.pages.map((page, i) => ({
      ...page,
      footnotes: undefined,
      [kind]: {
        ...area,
        kind,
        notes: [
          {
            ...original,
            noteKind: kind === 'footnotes' ? 'footnote' : 'endnote',
            box: { ...original.box, y: 600 + 800 * i },
            fragments: [
              {
                ...fragment,
                lines: fragment.lines.map((line) => ({
                  ...line,
                  range: { ...line.range, start: boundary * i, end: boundary * (i + 1) },
                  box: { ...line.box, y: 5 + i },
                })),
              },
            ],
          },
        ],
      },
    }));
    const read = createAnchorIndex();
    const index = read({ ...layout, pages });
    expect(reviewPosition(index.get('note')!, 'note', boundary)).toEqual({ pageIndex: 1, y: 1406 });
    const second = pages[1]!;
    const next = {
      ...layout,
      revision: 3,
      pages: [
        pages[0]!,
        {
          ...second,
          [kind]: {
            ...second[kind]!,
            notes: second[kind]!.notes.map((note) => ({ ...note, box: { ...note.box, y: 1410 } })),
          },
        },
      ],
    };
    for (const result of [read(next), createAnchorIndex()(next)]) {
      expect(reviewPosition(result.get('note')!, 'note', boundary)).toEqual({
        pageIndex: 1,
        y: 1416,
      });
    }
    expect(reviewPosition(index.get('note')!, 'note', boundary).y).toBe(1406);
  });
}
