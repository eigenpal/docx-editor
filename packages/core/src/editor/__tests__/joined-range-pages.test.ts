// Selections around two paragraphs that a tracked deletion joins exactly where a page ends.
//
// The resolved view lays both paragraphs out as one. The last fragment of the first page has the
// name of the second paragraph, but it draws only the first one. A range in the second paragraph
// paints nothing there, and formatting still reads that fragment, because it is the first one of
// the paragraph. A plain document with the same content in one paragraph gives the expected
// rectangles and formatting.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { documentOrder, documentOrderIndex, indexPositions } from '../../layout/document-order.ts';
import { lineSegments } from '../../layout/line-segments.ts';
import {
  keyedRangeRects,
  pagesHoldingRange,
  rangeMayShowOnPages,
  selectionMarkRects,
  selectionRects,
  selectionRectsOnPages,
} from '../../layout/selection-rects.ts';
import { paragraphFragmentsOf } from '../../layout/semantic-records.ts';
import type { SelectionRect, SemanticSelection } from '../../layout/semantic-interaction.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { bodyFormatting, paragraphFormattingEntry } from '../surface-formatting-index.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

const open: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of open.splice(0)) {
    surface.destroy();
    container.remove();
  }
});

type Options = NonNullable<Parameters<typeof mountPaginatedSurface>[2]>;
function mount(body: string, options: Options = {}): PaginatedSurface {
  const container = document.body.appendChild(document.createElement('div'));
  const result = mountPaginatedSurface(container, docx(body), {
    scale: 1,
    revisionDisplayMode: 'proposed',
    ...options,
  });
  if (!result.ok) throw new Error(result.reason);
  open.push({ surface: result.surface, container });
  return result.surface;
}

const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const run = (text: string, properties = '') =>
  `<w:r>${properties}<w:t xml:space="preserve">${text}</w:t></w:r>`;
// w:del in the w:rPr of a paragraph mark (CT_TrackChange, ECMA-376 Part 1 §17.13.5.15).
const DELETED_MARK = '<w:rPr><w:del w:id="1" w:author="Reviewer"/></w:rPr>';
// The second paragraph keeps its w:tabs (CT_Tabs, §17.3.1.38) and w:ind (CT_Ind, §17.3.1.12).
const KEPT =
  '<w:widowControl w:val="0"/><w:tabs><w:tab w:val="left" w:pos="3000"/></w:tabs>' +
  '<w:ind w:left="720" w:right="360"/><w:jc w:val="center"/>';
const block = (properties: string, content: string) =>
  `<w:p><w:pPr>${properties}</w:pPr>${content}</w:p>`;

const HEAD_TEXT = 'Joined text';
const HEAD = run(HEAD_TEXT, '<w:rPr><w:b/></w:rPr>');
/** w:br with the type page (CT_Br, §17.3.3.1) takes one offset at the end of the first one. */
const PAGE_BREAK = '<w:r><w:br w:type="page"/></w:r>';
// m:oMath (CT_OMath, §22.1.2.77) takes one offset. Native selection does not paint it.
const EQUATION = `<m:oMath xmlns:m="${M}"><m:r><m:t>x</m:t></m:r></m:oMath>`;
const TAIL = run('Kept ') + EQUATION + run(' words');
const TAIL_LENGTH = 12;
const AFTER = Array.from({ length: 40 }, (_, at) => paragraph(`After ${at}`)).join('');

interface Case {
  readonly joined: PaginatedSurface;
  /** The same content with the two paragraphs written as one. */
  readonly plain: PaginatedSurface;
  /** The number of paragraphs before the join, and the offsets in the first joined one. */
  readonly before: number;
  readonly headLength: number;
}

function authored(): Case {
  return {
    joined: mount(
      paragraph('Before') + block(DELETED_MARK, HEAD + PAGE_BREAK) + block(KEPT, TAIL) + AFTER
    ),
    plain: mount(paragraph('Before') + block(KEPT, HEAD + PAGE_BREAK + TAIL) + AFTER),
    before: 1,
    headLength: HEAD_TEXT.length + 1,
  };
}

/** The deletion comes from the Delete key in suggesting mode instead of from the file. */
function edited(): Case {
  const joined = mount(
    paragraph('Before') + block('', HEAD + PAGE_BREAK) + block(KEPT, TAIL) + AFTER,
    { editingMode: 'suggest', author: 'Reviewer', revisionDisplayMode: 'all-markup' }
  );
  const position = {
    paragraphId: joined.session.paragraphIds()[1]!,
    offset: HEAD_TEXT.length + 1,
  };
  joined.setSelection({ anchor: position, head: position });
  joined.deleteForward();
  joined.setRevisionDisplayMode('proposed');
  return { ...authored(), joined };
}

const plainBody = (content: string) => content;
const WIDE = 'W'.repeat(76);
const cell = (content: string) =>
  `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>` +
  `<w:tr><w:tc><w:tcPr><w:tcW w:w="9360" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr></w:tbl>`;

const fillers = new Map<(content: string) => string, number>();

/** No break in the text: the join is where the last line of the page ends. */
function overflowing(wrap: (content: string) => string): Case {
  const text = run(`${HEAD_TEXT} `);
  const tail = run(WIDE + ' words');
  for (let before = fillers.get(wrap) ?? 10; before < 60; before += 1) {
    const lines = Array.from({ length: before }, (_, at) => paragraph(`Before ${at}`)).join('');
    const joined = mount(
      wrap(lines + block(DELETED_MARK, text) + block('<w:widowControl w:val="0"/>', tail)) + AFTER
    );
    if (joinPage(joined, before) !== null) {
      fillers.set(wrap, before);
      return {
        joined,
        plain: mount(wrap(lines + block('<w:widowControl w:val="0"/>', text + tail)) + AFTER),
        before,
        headLength: HEAD_TEXT.length + 1,
      };
    }
    open.pop()!.container.remove();
    joined.destroy();
  }
  throw new Error('no page ends at the join');
}

/** The page whose last fragment has the name of the second paragraph and draws none of it. */
function joinPage(surface: PaginatedSurface, before: number): number | null {
  const layout = surface.layout();
  const [head, tail] = documentOrder(layout).slice(before);
  const at = layout.pages.findIndex((page) => {
    const last = paragraphFragmentsOf(page).at(-1);
    const drawn = last?.lines.flatMap((line) => lineSegments(line).map((part) => part.paragraphId));
    return last?.paragraphId === tail && drawn!.length > 0 && drawn!.every((id) => id === head);
  });
  return at === -1 ? null : at;
}

const reversed = ({ anchor, head }: SemanticSelection): SemanticSelection => ({
  anchor: head,
  head: anchor,
});
const rounded = (rects: readonly SelectionRect[]) =>
  rects.map(({ pageIndex, x, y, width, height }) => ({
    pageIndex,
    x: Number(x.toFixed(6)),
    y: Number(y.toFixed(6)),
    width: Number(width.toFixed(6)),
    height: Number(height.toFixed(6)),
  }));

describe.each([
  ['authored in the file', authored],
  ['made with the Delete key', edited],
  ['at the last line of a page', () => overflowing(plainBody)],
  ['in a table row that breaks across pages', () => overflowing(cell)],
] as const)('a join at a page boundary, %s', (_, create) => {
  test('keeps the pages that the second paragraph names and draws', () => {
    const { joined, before } = create();
    const layout = joined.layout();
    const page = joinPage(joined, before)!;
    expect(page).not.toBeNull();
    const order = documentOrder(layout);
    const drawnOn = (id: string) =>
      layout.pages.flatMap((held, at) =>
        paragraphFragmentsOf(held).some((fragment) =>
          fragment.lines.some((line) => lineSegments(line).some((part) => part.paragraphId === id))
        )
          ? [at]
          : []
      );
    const [head, tail, next] = [before, before + 1, before + 2];
    expect(drawnOn(order[head]!)).toEqual([page]);
    expect(drawnOn(order[tail]!)[0]).toBe(page + 1);

    // A second array with the same paragraphs has its own index, as another story order does.
    for (const index of [documentOrderIndex(layout), indexPositions([...order])]) {
      const held = (from: number, to: number) =>
        pagesHoldingRange(
          layout,
          { paragraphId: order[from]!, offset: 0 },
          { paragraphId: order[to]!, offset: 1 },
          index
        ).map((found) => found.index);
      expect(held(head, head)).toEqual([page]);
      expect(held(tail, tail)).toEqual([page, page + 1]);
      expect(held(head, tail)).toEqual([page, page + 1]);
      expect(held(before - 1, tail)).toEqual([page, page + 1]);
      expect(held(tail, next)).toEqual([page, page + 1]);
      expect(held(next, next + 1)).toEqual([page + 1]);
    }
    const shows = (from: number, to: number) =>
      [page, page + 1].map((at) =>
        rangeMayShowOnPages(layout, new Set([at]), order[from]!, order[to]!)
      );
    expect(shows(tail, next)).toEqual([true, true]);
    expect(shows(next, next + 1)).toEqual([false, true]);
  });

  test('paints the same rectangles as one plain paragraph', () => {
    const { joined, plain, before, headLength } = create();
    const layout = joined.layout();
    const page = joinPage(joined, before)!;
    const order = documentOrder(layout);
    const plainOrder = documentOrder(plain.layout());
    expect(order).toHaveLength(plainOrder.length + 1);
    /** A position in the joined document, and the same place in the plain one. */
    const places = [
      [before - 1, 2],
      [before, 0],
      [before, 4],
      [before, headLength],
      [before + 1, 0],
      [before + 1, 3],
      [before + 1, 6],
      [before + 1, TAIL_LENGTH - 1],
      [before + 2, 0],
      [before + 2, 3],
      [before + 5, 2],
    ] as const;
    const at = ([index, offset]: (typeof places)[number]) => ({
      paragraphId: order[index]!,
      offset,
    });
    const plainAt = ([index, offset]: (typeof places)[number]) =>
      index <= before
        ? { paragraphId: plainOrder[index]!, offset }
        : index === before + 1
          ? { paragraphId: plainOrder[before]!, offset: headLength + offset }
          : { paragraphId: plainOrder[index - 1]!, offset };

    let silent = 0;
    for (const [i, a] of places.entries())
      for (const b of places.slice(i + 1)) {
        const selection = { anchor: at(a), head: at(b) };
        const expected = { anchor: plainAt(a), head: plainAt(b) };
        const text = (surface: PaginatedSurface, { anchor, head }: SemanticSelection) =>
          rounded(
            keyedRangeRects(surface.layout(), [{ key: 'range', from: anchor, to: head }]).get(
              'range'
            ) ?? []
          );
        expect(text(joined, selection)).toEqual(text(plain, expected));

        const crosses = a[0] <= before && b[0] > before;
        for (const read of [selectionRects, selectionMarkRects]) {
          const rects = rounded(read(layout, selection, order));
          expect(rounded(read(layout, reversed(selection), order))).toEqual(rects);
          const wanted = rounded(read(plain.layout(), expected, plainOrder));
          const after = (list: typeof rects) => list.filter((rect) => rect.pageIndex > page);
          expect(after(rects)).toEqual(after(wanted));
          // The mark of the first joined paragraph is selected too. The plain one has no mark there.
          if (!crosses) expect(rects).toEqual(wanted);
        }

        // A viewport that shows only the page before the boundary.
        const only = new Set([page]);
        const visible = selectionRectsOnPages(layout, selection, order, undefined, only);
        expect(visible).toEqual(
          selectionRects(layout, selection, order).filter((rect) => rect.pageIndex === page)
        );
        if (a[0] > before) {
          expect(visible).toEqual([]);
          silent += 1;
        }
      }
    expect(silent).toBeGreaterThan(10);
  });

  test('reads the formatting of one plain paragraph in both directions', () => {
    const { joined, plain, before, headLength } = create();
    const layout = joined.layout();
    const order = documentOrder(layout);
    const plainOrder = documentOrder(plain.layout());
    const tail = order[before + 1]!;
    const first = paragraphFormattingEntry(layout, tail)!.fragment;
    // A short range, and one long enough to collect its formatting in one walk.
    for (const count of [2, 36])
      for (const offset of [0, 3]) {
        const selection = {
          anchor: { paragraphId: tail, offset },
          head: { paragraphId: order[before + 1 + count]!, offset: 2 },
        };
        const expected = {
          anchor: { paragraphId: plainOrder[before]!, offset: headLength + offset },
          head: { paragraphId: plainOrder[before + count]!, offset: 2 },
        };
        plain.setSelection(expected);
        const wanted = plain.formatting();
        for (const range of [selection, reversed(selection)]) {
          joined.setSelection(range);
          expect(joined.formatting()).toEqual(wanted);
          const body = bodyFormatting(layout, range, order);
          if (count === 36) expect(body!.fragments[0]).toBe(first);
          else expect(body).toBeNull();
        }
      }
  });
});

test('a selected equation after the boundary paints only on its own page', () => {
  const { joined, before } = authored();
  const layout = joined.layout();
  const order = documentOrder(layout);
  const span = paragraphFragmentsOf(layout.pages[1]!)[0]!.lines[0]!.spans.find(
    (candidate) => candidate.equation
  )!;
  const paragraphId = order[before + 1]!;
  const selection = {
    anchor: { paragraphId, offset: span.range.start },
    head: { paragraphId, offset: span.range.end },
  };
  for (const range of [selection, reversed(selection)]) {
    const [band, ...others] = selectionMarkRects(layout, range, order);
    expect(others).toEqual([]);
    expect(band!.pageIndex).toBe(1);
    expect(band!.x).toBeCloseTo(span.box.x, 6);
    expect(band!.width).toBeCloseTo(span.box.width, 6);
  }
});

test('undoing the deletion releases the page that the second paragraph only named', () => {
  const { joined, before } = edited();
  const held = () => {
    const layout = joined.layout();
    const position = { paragraphId: documentOrder(layout)[before + 1]!, offset: 0 };
    return pagesHoldingRange(layout, position, position, documentOrderIndex(layout)).map(
      (page) => page.index
    );
  };
  const order = [...documentOrder(joined.layout())];
  expect(held()).toEqual([0, 1]);
  // Each page still draws the same paragraphs. Only the name of the last fragment changes.
  joined.undo();
  expect(documentOrder(joined.layout())).toEqual(order);
  expect(joinPage(joined, before)).toBeNull();
  expect(held()).toEqual([1]);
  joined.redo();
  expect(documentOrder(joined.layout())).toEqual(order);
  expect(held()).toEqual([0, 1]);
});
