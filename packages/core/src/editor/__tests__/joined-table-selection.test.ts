// A selection in a paragraph that a tracked deletion joined, inside a table row that breaks
// across pages. Typing in another row changes the column widths. A word of the paragraph then
// moves to the next page while every line keeps its height, so the table updates in place.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { documentOrder, documentOrderIndex, everyStoryOrder } from '../../layout/document-order.ts';
import { lineSegments } from '../../layout/line-segments.ts';
import { caretAt } from '../../layout/semantic-interaction.ts';
import { paragraphLinesFor } from '../../layout/paragraph-lines.ts';
import {
  pagesHoldingRange,
  rangeMayShowOnPages,
  selectionRects,
} from '../../layout/selection-rects.ts';
import { paragraphFragmentsOf } from '../../layout/semantic-records.ts';
import { tableTextUpdateTestRecorder } from '../../layout/table-text-session.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

const open: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of open.splice(0)) {
    surface.destroy();
    container.remove();
  }
});

function mount(document_: string | Uint8Array): PaginatedSurface {
  const container = document.body.appendChild(document.createElement('div'));
  const bytes = typeof document_ === 'string' ? docx(document_) : document_;
  const result = mountPaginatedSurface(container, bytes, {
    scale: 1,
    revisionDisplayMode: 'proposed',
  });
  if (!result.ok) throw new Error(result.reason);
  open.push({ surface: result.surface, container });
  return result.surface;
}

// w:del in the w:rPr of a paragraph mark (CT_TrackChange, ECMA-376 Part 1 §17.13.5.15).
const DELETED = '<w:rPr><w:del w:id="1" w:author="Reviewer"/></w:rPr>';
const block = (text: string, mark = '') =>
  `<w:p><w:pPr><w:widowControl w:val="0"/>${mark}</w:pPr>` +
  `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const cell = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${content}</w:tc>`;
const body = (content: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
  `<w:tr>${cell(paragraph('a'))}${cell(paragraph('bbbbbb'))}</w:tr>` +
  `<w:tr>${cell(content)}${cell(paragraph('cc'))}</w:tr></w:tbl>${paragraph('after')}`;
const TEXT = Array.from({ length: 442 }, (_, i) =>
  'abcdefghijkl'.slice(0, 2 + ((i * i * 7 + i * 3 + 260) % 10))
).join(' ');

test('a joined paragraph keeps its selection when a word moves to the next page', () => {
  const plain = mount(body(block(TEXT)));
  const cut = paragraphLinesFor(plain.layout(), plain.session.paragraphIds()[2]!)
    .filter((placed) => placed.pageIndex === 0)
    .at(-1)!.line.range.end;
  const surface = mount(body(block(TEXT.slice(0, cut), DELETED) + block(TEXT.slice(cut))));
  const [, typedIn] = surface.session.paragraphIds();

  /** What the reads give for the last word of the first joined paragraph, and a full walk. */
  const reads = (view: PaginatedSurface) => {
    const layout = view.layout();
    const order = documentOrder(layout);
    const head = order[2]!;
    const range = {
      anchor: { paragraphId: head, offset: cut - 12 },
      head: { paragraphId: head, offset: cut },
    };
    const reversed = { anchor: range.head, head: range.anchor };
    const rects = selectionRects(layout, range, order);
    for (const names of [order, view.session.paragraphIds(), everyStoryOrder(layout)])
      for (const selection of [range, reversed])
        expect(selectionRects(layout, selection, names)).toEqual(rects);
    const walked = layout.pages.flatMap((page, at) =>
      paragraphFragmentsOf(page).some((fragment) =>
        fragment.lines.some((line) => lineSegments(line).some((part) => part.paragraphId === head))
      )
        ? [at]
        : []
    );
    const held = pagesHoldingRange(layout, range.anchor, range.head, documentOrderIndex(layout));
    expect(held.map((page) => page.index)).toEqual(walked);
    expect([...new Set(paragraphLinesFor(layout, head).map((line) => line.pageIndex))]).toEqual(
      walked
    );
    for (const page of layout.pages.keys())
      expect(rangeMayShowOnPages(layout, new Set([page]), head, head)).toBe(walked.includes(page));
    const caret = caretAt(layout, { paragraphId: head, offset: cut - 2 });
    return { walked, rects, caret };
  };
  const expectReopened = () => {
    const current = reads(surface);
    const reopened = mount(surface.save());
    expect(current).toEqual(reads(reopened));
    const { surface: last, container } = open.pop()!;
    last.destroy();
    container.remove();
    return current;
  };

  const opened = expectReopened();
  expect(opened.walked).toEqual([0]);
  const recorder = tableTextUpdateTestRecorder();
  try {
    for (const offset of [3, 4]) {
      const at = { paragraphId: typedIn!, offset };
      surface.setSelection({ anchor: at, head: at });
      surface.type('w');
      reads(surface);
    }
    expect(recorder.updates).toBeGreaterThan(0);
  } finally {
    recorder.dispose();
  }
  const moved = expectReopened();
  expect(moved.walked).toEqual([0, 1]);
  expect(new Set(moved.rects.map((rect) => rect.pageIndex))).toEqual(new Set([0, 1]));

  while (surface.state().canUndo) surface.undo();
  expect(expectReopened()).toEqual(opened);
  while (surface.state().canRedo) surface.redo();
  expect(expectReopened()).toEqual(moved);
});
