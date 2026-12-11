// The selection overlay paints rectangles only on the pages on screen. A select all in a long
// document painted one paragraph-mark rectangle for each paragraph of every page, also on the
// pages that hold no content. The highlight and presence painters already keep to these pages.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import {
  selectionMarkRects,
  selectionRects,
  selectionRectsOnPages,
} from '../../layout/selection-rects.ts';
import { documentOrder } from '../../layout/document-order.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

const BODY = Array.from({ length: 160 }, (_, index) =>
  paragraph(`Paragraph ${String(index)} ${'word '.repeat(6)}`)
).join('');

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** A surface inside a scroller with a supplied viewport: happy-dom reports zero layout. */
function mountInViewport(): {
  surface: PaginatedSurface;
  host: HTMLElement;
  scroller: HTMLElement;
} {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  document.body.append(scroller);
  const host = document.createElement('div');
  scroller.append(host);
  Object.defineProperty(scroller, 'clientHeight', { value: 800, configurable: true });
  const result = mountPaginatedSurface(host, docx(BODY), { scale: 1 });
  if (!result.ok) throw new Error(result.reason);
  const surface = result.surface;
  cleanups.push(() => {
    surface.destroy();
    scroller.remove();
  });
  return { surface, host, scroller };
}

/** The pages the surface built, from their elements. */
const builtPages = (host: HTMLElement): ReadonlySet<number> =>
  new Set(
    [...host.querySelectorAll<HTMLElement>('.docx-page[data-materialized="true"]')].map((page) =>
      Number(page.dataset.pageIndex)
    )
  );

const marks = (host: HTMLElement) => [
  ...host.querySelectorAll<HTMLElement>('.docx-selection-mark-rect'),
];

test('select all paints paragraph marks only on the materialized pages', async () => {
  const { surface, host, scroller } = mountInViewport();
  surface.selectAll();
  const layout = surface.layout();
  const pageCount = layout.pages.length;
  expect(pageCount).toBeGreaterThan(4);
  const materialized = builtPages(host);
  expect(materialized.size).toBeLessThan(pageCount);
  // Every paragraph mark but the last one is selected: one rectangle each on all pages.
  const order = documentOrder(layout);
  const everyPage = selectionMarkRects(layout, surface.state().selection, order);
  expect(everyPage.length).toBe(order.length - 1);
  const painted = marks(host);
  const expected = everyPage.filter((rect) => materialized.has(rect.pageIndex));
  expect(painted.length).toBe(expected.length);
  expect(painted.length).toBeLessThan(everyPage.length / 2);

  // Scroll to the last page: its marks paint when the page is built.
  const last = layout.pages[pageCount - 1]!;
  scroller.scrollTop = last.box.y;
  scroller.dispatchEvent(new Event('scroll'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  const nowMaterialized = builtPages(host);
  expect(nowMaterialized.has(pageCount - 1)).toBe(true);
  expect(marks(host).length).toBe(
    everyPage.filter((rect) => nowMaterialized.has(rect.pageIndex)).length
  );
  expect(marks(host).length).toBeGreaterThan(0);
});

test('a page filter keeps exactly the rectangles on those pages', () => {
  const { surface } = mountInViewport();
  surface.selectAll();
  const layout = surface.layout();
  const order = documentOrder(layout);
  const selection = surface.state().selection;
  const pages = new Set([1, layout.pages.length - 1]);
  for (const [read, readOn] of [
    [selectionMarkRects, selectionMarkRects],
    [selectionRects, selectionRectsOnPages],
  ] as const) {
    const all = read(layout, selection, order);
    const kept = readOn(layout, selection, order, undefined, pages);
    expect(kept).toEqual(all.filter((rect) => pages.has(rect.pageIndex)));
    expect(kept.length).toBeGreaterThan(0);
  }
  // A range that starts and ends on pages outside the filter still marks the paragraphs on
  // the kept pages: each paragraph's last line is found on every page the range holds.
  const ids = surface.session.paragraphIds();
  const range = {
    anchor: { paragraphId: ids[0]!, offset: 0 },
    head: { paragraphId: ids[ids.length - 1]!, offset: 3 },
  };
  const middle = new Set([2]);
  expect(selectionMarkRects(layout, range, order, undefined, middle)).toEqual(
    selectionMarkRects(layout, range, order).filter((rect) => rect.pageIndex === 2)
  );
});
