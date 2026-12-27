// Range pages with clipped table rows, with several open editors, and in both directions.
//
// The display order and its page positions are remembered in the module, for the last layout that
// asked. Editors that take turns replace that memory, so each one must still find its own pages.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { documentOrder, indexPositions } from '../../layout/document-order.ts';
import { lineSegments } from '../../layout/line-segments.ts';
import {
  pagesHoldingRange,
  selectionMarkRects,
  selectionRects,
} from '../../layout/selection-rects.ts';
import { paragraphFragmentsOf } from '../../layout/semantic-records.ts';
import type { SemanticSelection } from '../../layout/semantic-interaction.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

interface Opened {
  readonly surface: PaginatedSurface;
  readonly container: HTMLElement;
  /** Every selection that the surface reported, in order. */
  readonly reported: SemanticSelection[];
}
const open: Opened[] = [];
afterEach(() => {
  for (const { surface, container } of open.splice(0)) {
    surface.destroy();
    container.remove();
  }
});

function mount(bytes: Uint8Array): Opened {
  const container = document.body.appendChild(document.createElement('div'));
  const reported: SemanticSelection[] = [];
  const result = mountPaginatedSurface(container, bytes, {
    scale: 1,
    onChange: ({ selection }) => reported.push(selection),
  });
  if (!result.ok) throw new Error(result.reason);
  const opened = { surface: result.surface, container, reported };
  open.push(opened);
  return opened;
}

const idsOf = ({ surface }: Opened) => surface.session.paragraphIds();

function select(opened: Opened, from: readonly [number, number], to: readonly [number, number]) {
  const ids = idsOf(opened);
  const at = ([index, offset]: readonly [number, number]) => ({
    paragraphId: ids[index]!,
    offset,
  });
  const selection = { anchor: at(from), head: at(to) };
  opened.surface.setSelection(selection);
  return selection;
}

/**
 * Read the lines of every page once. The result gives the pages between two paragraphs, or null
 * when an end has no line.
 */
function drawnPages({ surface }: Opened): (a: string, b: string) => number[] | null {
  const rank = indexPositions(surface.session.paragraphIds());
  const drawn = surface
    .layout()
    .pages.map((page) =>
      paragraphFragmentsOf(page).flatMap((held) =>
        held.lines.flatMap((line) => lineSegments(line).map((part) => rank.get(part.paragraphId)!))
      )
    );
  const all = new Set(drawn.flat());
  return (a, b) => {
    const [from, to] = [rank.get(a)!, rank.get(b)!];
    if (!all.has(from) || !all.has(to)) return null;
    const [low, high] = [Math.min(from, to), Math.max(from, to)];
    return drawn.flatMap((held, page) =>
      Math.max(...held) >= low && Math.min(...held) <= high ? [page] : []
    );
  };
}

/** Compare the pages of sampled ranges. Returns how many ranges have an end that is not drawn. */
function checkRanges(opened: Opened, step = 7): number {
  const { surface } = opened;
  const layout = surface.layout();
  const ids = surface.session.paragraphIds();
  const story = indexPositions(ids);
  const drawn = drawnPages(opened);
  let hidden = 0;
  for (let a = 0; a < ids.length; a += step)
    for (let b = a; b < ids.length; b += step + 2) {
      const [from, to] = [
        { paragraphId: ids[a]!, offset: 0 },
        { paragraphId: ids[b]!, offset: 1 },
      ];
      const expected = drawn(ids[a]!, ids[b]!);
      if (!expected) hidden += 1;
      expect(pagesHoldingRange(layout, from, to, story).map((page) => page.index)).toEqual(
        expected ?? layout.pages.map((page) => page.index)
      );
    }
  return hidden;
}

const lines = (name: string, count: number) =>
  Array.from({ length: count }, (_, at) => paragraph(`${name} ${at} alpha beta`)).join('');
const table = (rows: string, width = 4000) =>
  `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/></w:tblPr>` +
  `<w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid>${rows}</w:tbl>`;
const row = (content: string, height = '') =>
  `<w:tr>${height && `<w:trPr>${height}</w:trPr>`}<w:tc>${content}</w:tc></w:tr>`;
// w:trHeight with w:hRule="exact" (CT_Height, ECMA-376 Part 1 §17.4.80) clips the row content.
const EXACT = '<w:trHeight w:val="900" w:hRule="exact"/>';

test('ranges around clipped rows find the pages that draw them', () => {
  const nested = table(
    ['One', 'Two', 'Three', 'Four'].map((text) => row(paragraph(text))).join(''),
    3000
  );
  const clipped = row(lines('Lead', 1) + nested + paragraph('End'), EXACT);
  const opened = mount(
    docx(lines('Before', 44) + table(clipped.repeat(12)) + lines('After', 60) + '<w:sectPr/>')
  );
  const { surface } = opened;
  // The rows that the clip hides have no line, so a range that ends in one keeps every page.
  expect(checkRanges(opened)).toBeGreaterThan(10);
  expect(documentOrder(surface.layout()).length).toBeLessThan(idsOf(opened).length);

  // Text above the nested table pushes more of its rows below the clip.
  const drawnBefore = documentOrder(surface.layout()).length;
  for (let at = 0; at < 2; at += 1) {
    select(opened, [44, 3], [44, 3]);
    surface.splitParagraph();
  }
  expect(documentOrder(surface.layout()).length).toBeLessThan(drawnBefore + 2);
  checkRanges(opened);
  surface.undo();
  surface.undo();
  expect(documentOrder(surface.layout())).toHaveLength(drawnBefore);
  checkRanges(opened);
  checkRanges(mount(surface.save()));

  // A range over the clipped rows paints the same in both directions.
  const painted = (from: readonly [number, number], to: readonly [number, number]) => {
    const selection = select(opened, from, to);
    expect(surface.state().selection).toEqual(selection);
    return selectionRects(surface.layout(), selection, idsOf(opened));
  };
  const down = painted([40, 2], [110, 1]);
  expect(down.length).toBeGreaterThan(20);
  expect(painted([110, 1], [40, 2])).toEqual(down);
});

test('editors that take turns keep their own pages, highlight, and direction', () => {
  const same = docx(lines('Shared', 135) + '<w:sectPr/>');
  const other = docx(
    Array.from(
      { length: 9 },
      (_, at) => lines(`Other ${at}`, 9) + '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
    ).join('') + '<w:sectPr/>'
  );
  const editors = [mount(same), mount(same), mount(other)];
  const [first, second, third] = editors as [Opened, Opened, Opened];
  // One selection goes backward. The inactive editors hold theirs while another one is edited.
  const held = [
    select(first, [60, 5], [40, 2]),
    select(second, [70, 1], [130, 3]),
    select(third, [12, 1], [33, 2]),
  ];
  for (const { surface } of editors) surface.retainSelection();
  const highlight = ({ container }: Opened) =>
    [...container.querySelectorAll<HTMLElement>('.docx-retained-selection-rect')].map(
      (rect) => rect.style.cssText
    );
  const rects = ({ surface }: Opened) =>
    selectionRects(surface.layout(), surface.state().selection, surface.session.paragraphIds());
  const before = editors.map((opened) => [rects(opened), highlight(opened)]);
  expect(before.every(([all, shown]) => all!.length > 0 && shown!.length > 0)).toBe(true);
  for (const { reported } of editors) reported.length = 0;

  for (let turn = 0; turn < 4; turn += 1) {
    const active = editors[turn % 3]!;
    const { surface } = active;
    // The edit is on the first page, before the selection, and moves every later paragraph.
    select(active, [2, 3], [2, 3]);
    surface.splitParagraph();
    for (const opened of editors) checkRanges(opened, 40);
    surface.undo();
    surface.setSelection(held[turn % 3]!);
    surface.retainSelection();
    for (const opened of editors) checkRanges(opened, 40);
    for (const [index, opened] of editors.entries()) {
      expect(opened.surface.state().selection).toEqual(held[index]!);
      expect([rects(opened), highlight(opened)]).toEqual(before[index]!);
    }
    // Only the active editor reports a change. The reads of the others have no side effect.
    expect(active.reported.length).toBeGreaterThan(0);
    expect(active.reported.at(-1)).toEqual(held[turn % 3]!);
    active.reported.length = 0;
    expect(editors.map(({ reported }) => reported.length)).toEqual([0, 0, 0]);
  }
});

test('extending in both directions reports each step once with its own formatting', () => {
  // w:b (CT_OnOff, ECMA-376 Part 1 §17.3.2.1) covers the paragraphs on both sides of a page end.
  const bold = (at: number) => at >= 40 && at < 80;
  const opened = mount(
    docx(
      Array.from(
        { length: 120 },
        (_, at) =>
          `<w:p><w:r>${bold(at) ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t>Line ${at}</w:t></w:r></w:p>`
      ).join('') + '<w:sectPr/>'
    )
  );
  const { surface, reported } = opened;
  const ids = idsOf(opened);
  const drawn = drawnPages(opened);
  const pageOf = (at: number) => drawn(ids[at]!, ids[at]!)![0]!;
  const edge = ids.findIndex((_, at) => bold(at) && pageOf(at) !== pageOf(at - 1));
  expect(edge).toBeGreaterThan(41);

  for (const [key, step] of [
    ['down', 1],
    ['up', -1],
  ] as const) {
    const start = edge - step * 2;
    select(opened, [start, 2], [start, 2]);
    reported.length = 0;
    const stop = step > 0 ? 82 : 38;
    for (let at = start + step; at !== stop; at += step) {
      surface.navigate(key, true);
      const { selection } = surface.state();
      expect(selection.anchor).toEqual({ paragraphId: ids[start]!, offset: 2 });
      expect(selection.head.paragraphId).toBe(ids[at]!);
      expect(reported.splice(0)).toEqual([selection]);
      // Bold stays active until the range reaches text that is not bold.
      expect(surface.formatting().bold).toBe(bold(at));
      const pages = drawn(ids[start]!, ids[at]!)!;
      const marks = selectionMarkRects(surface.layout(), selection, ids);
      expect(marks).toHaveLength(Math.abs(at - start));
      expect(marks.every((mark) => pages.includes(mark.pageIndex))).toBe(true);
    }
  }
});
