// A range selection reads only the pages that hold it, before and after edits.
//
// The document has two sections and a table row that breaks across pages with cells of different
// heights. Each step compares the pages of many ranges with a filter that reads every page.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { documentOrder, documentOrderIndex } from '../../layout/document-order.ts';
import { lineSegments } from '../../layout/line-segments.ts';
import { pagesHoldingRange, selectionRects } from '../../layout/selection-rects.ts';
import { paragraphFragmentsOf } from '../../layout/semantic-records.ts';
import type { PageRecord, SemanticLayout } from '../../layout/semantic-records.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

const open: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of open.splice(0)) {
    surface.destroy();
    container.remove();
  }
});

function mount(bytes: Uint8Array): PaginatedSurface {
  const container = document.body.appendChild(document.createElement('div'));
  const result = mountPaginatedSurface(container, bytes, { scale: 1 });
  if (!result.ok) throw new Error(result.reason);
  open.push({ surface: result.surface, container });
  return result.surface;
}

const lines = (name: string, count: number) =>
  Array.from({ length: count }, (_, at) => paragraph(`${name} ${at} alpha beta`)).join('');
const cell = (body: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${body}</w:tc>`;
const size = (width: number, height: number) =>
  `<w:pgSz w:w="${width}" w:h="${height}"/>` +
  '<w:pgMar w:top="720" w:bottom="720" w:left="720" w:right="720"/>';

// w:tr (CT_Row, ECMA-376 Part 1 §17.4.78) with w:tc (CT_Tc, §17.4.65) of unequal height, then a
// w:sectPr (CT_SectPr, §17.6.18) whose w:type (CT_SectType, §17.6.22) skips to an odd page.
const BODY =
  lines('Opening', 12) +
  `<w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/></w:tblPr>` +
  '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
  `<w:tr>${cell(lines('Tall', 1) + paragraph('word '.repeat(420)))}${cell(lines('Short', 3))}</w:tr></w:tbl>` +
  lines('Middle', 14) +
  `<w:p><w:pPr><w:sectPr>${size(9000, 6000)}</w:sectPr></w:pPr></w:p>` +
  lines('Closing', 30) +
  `<w:sectPr><w:type w:val="oddPage"/>${size(7000, 9000)}</w:sectPr>`;

/** The positions in `layout.pages` that `run` reads. */
function pageReads(layout: SemanticLayout, run: () => void): number[] {
  const pages = layout.pages as PageRecord[];
  const slots = pages.map((_, at) => Object.getOwnPropertyDescriptor(pages, at)!);
  const reads = new Set<number>();
  slots.forEach((slot, at) =>
    Object.defineProperty(pages, at, {
      configurable: true,
      enumerable: true,
      get() {
        reads.add(at);
        return slot.value;
      },
    })
  );
  try {
    run();
    return [...reads];
  } finally {
    slots.forEach((slot, at) => Object.defineProperty(pages, at, slot));
  }
}

/** Check every range between sampled paragraphs. Returns the page count of the layout. */
function checkRanges(surface: PaginatedSurface): number {
  const layout = surface.layout();
  const order = documentOrder(layout);
  const index = documentOrderIndex(layout);
  expect(order).toEqual([...surface.session.paragraphIds()]);
  const drawn = layout.pages.map((page) =>
    paragraphFragmentsOf(page).flatMap((held) =>
      held.lines.flatMap((line) => lineSegments(line).map((part) => index.get(part.paragraphId)!))
    )
  );
  for (let a = 0; a < order.length; a += 7)
    for (let b = a; b < order.length; b += 9) {
      const anchor = { paragraphId: order[a]!, offset: 0 };
      const head = { paragraphId: order[b]!, offset: 2 };
      const expected = layout.pages.filter(
        (_, at) => Math.max(...drawn[at]!) >= a && Math.min(...drawn[at]!) <= b
      );
      expect(pagesHoldingRange(layout, anchor, head, index)).toEqual(expected);
      const held = expected.map((page) => layout.pages.indexOf(page));
      const read = pageReads(layout, () => selectionRects(layout, { anchor, head }, order));
      expect(read.filter((at) => !held.includes(at))).toEqual([]);
    }
  return layout.pages.length;
}

function caret(surface: PaginatedSurface, index: number, offset: number): void {
  const position = { paragraphId: surface.session.paragraphIds()[index]!, offset };
  surface.setSelection({ anchor: position, head: position });
}

/** The painted rectangles of a range between two paragraph numbers. */
function rects(surface: PaginatedSurface, a: number, b: number) {
  const layout = surface.layout();
  const order = documentOrder(layout);
  return selectionRects(
    layout,
    {
      anchor: { paragraphId: order[a]!, offset: 1 },
      head: { paragraphId: order[b]!, offset: 3 },
    },
    order
  );
}

test('range pages follow edits, history, and a reopened document', () => {
  const surface = mount(docx(BODY));
  const pages = checkRanges(surface);
  expect(pages).toBeGreaterThan(6);
  // The document has a blank page before the odd section, and a paragraph on several pages
  // beside a cell that ends on the first of them.
  expect(surface.layout().pages.some((page) => paragraphFragmentsOf(page).length === 0)).toBe(true);
  const order = documentOrder(surface.layout());
  const index = documentOrderIndex(surface.layout());
  const tall = { paragraphId: order[13]!, offset: 0 };
  expect(pagesHoldingRange(surface.layout(), tall, tall, index).length).toBeGreaterThan(2);

  // Typing keeps the paragraph order and publishes a new layout.
  const before = surface.layout();
  caret(surface, 4, 2);
  surface.type('typed ');
  expect(surface.layout()).not.toBe(before);
  expect(documentOrder(surface.layout())).toBe(order);
  checkRanges(surface);

  // New paragraphs near the start move the rest of the section to other pages.
  for (let at = 0; at < 6; at += 1) {
    caret(surface, 2, 3);
    surface.splitParagraph();
  }
  expect(surface.session.paragraphIds()).toHaveLength(order.length + 6);
  checkRanges(surface);
  const split = rects(surface, 5, 40);

  for (let at = 0; at < 6; at += 1) surface.undo();
  expect(surface.session.paragraphIds()).toHaveLength(order.length);
  expect(checkRanges(surface)).toBe(pages);
  for (let at = 0; at < 6; at += 1) surface.redo();
  checkRanges(surface);
  expect(rects(surface, 5, 40)).toEqual(split);

  // Deleting a range that crosses a page removes paragraphs from the order.
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[45]!, offset: 1 },
    head: { paragraphId: ids[58]!, offset: 2 },
  });
  surface.deleteSelection();
  expect(surface.session.paragraphIds().length).toBeLessThan(ids.length);
  checkRanges(surface);

  // A fresh layout of the saved bytes paints the same rectangles.
  const reopened = mount(surface.save());
  checkRanges(reopened);
  const count = documentOrder(reopened.layout()).length;
  expect(count).toBe(documentOrder(surface.layout()).length);
  for (const [a, b] of [
    [0, count - 1],
    [20, 27],
    [count - 4, count - 2],
  ] as const)
    expect(rects(reopened, a, b)).toEqual(rects(surface, a, b));
});
