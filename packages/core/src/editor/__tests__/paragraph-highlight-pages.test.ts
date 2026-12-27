// A highlight repaints on each selection change and on each page mount. It finds the mounted
// pages with one search, so its cost follows the pages on screen and not the document length.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { createParagraphHighlights } from '../paragraph-highlights.ts';
import { completeProgressiveOpen, progressiveOpenPending } from '../surface-progressive-open.ts';
import { docx } from './paginated-surface-fixtures.ts';
import {
  countHighlightWork,
  expectedBands,
  identified,
  mountedPages,
  mountHighlightEditor,
  pagedDocx,
  paintedBands,
  paraId,
  refreshed,
  settle,
  STILL,
  type HighlightEditor,
} from './paragraph-highlight-pages-support.ts';

const REFRESH = 'data-docx-refresh-highlight';
const ANCHOR = 'data-docx-anchor-highlight';
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function open(bytes: Uint8Array): HighlightEditor {
  const mounted = mountHighlightEditor(bytes);
  cleanups.push(mounted.destroy);
  return mounted;
}

for (const pages of [8, 128]) {
  test(`one search per repaint with ${pages} pages`, async () => {
    const bytes = pagedDocx(pages);
    const view = open(bytes);
    const { editor, container, caret, key } = view;
    const refresh = await refreshed(editor, bytes, [{ index: 1, text: 'Paragraph 1' }]);
    editor.focus();
    caret(0, 1);
    await settle(5);
    expect(editor.surface!.layout().pages).toHaveLength(pages);
    const mounted = mountedPages(container);
    expect(mounted).toBeLessThan(5);
    const work = countHighlightWork(editor, container);
    cleanups.push(work.restore);
    const bands = (marker: string) => paintedBands(container, marker).length;
    const idle = { searches: 0, pages: 0 };
    // A key can report the selection twice, and each report repaints.
    async function active(run: () => void, repaints = 1) {
      const { now, settled } = await work.measure(run);
      expect(now.searches).toBeGreaterThan(0);
      expect(now.searches).toBeLessThanOrEqual(repaints);
      expect(now.pages).toBeLessThanOrEqual(repaints * mounted);
      // The caret moves in the DOM, so the observer can repaint once more.
      expect(settled.searches).toBeLessThanOrEqual(repaints + 1);
      expect(settled.pages).toBeLessThanOrEqual((repaints + 1) * mounted);
    }

    // The search that this replaced ran once for each page of the layout.
    const complete = await work.measure(() =>
      expectedBands(editor, editor.surface!.layout().pages, container, new Set())
    );
    expect(complete.now.searches).toBe(pages);

    expect((await work.measure(() => caret(0, 2))).settled).toEqual(idle);
    await active(() => refresh.highlightChanges(STILL));
    await active(() => caret(0, 3));
    await active(() => caret(0, 4));
    await active(() => key('ArrowRight'), 2);
    expect(editor.surface!.state().selection.head.offset).toBe(5);
    expect(bands(REFRESH)).toBe(1);
    refresh.clearHighlights({ animation: false });
    await settle(5);
    expect((await work.measure(() => caret(0, 2))).settled).toEqual(idle);
    expect(bands(REFRESH)).toBe(0);

    // An anchor highlight follows its paragraph through an edit and the next key.
    await active(() => expect(editor.highlightAnchor({ paraId: paraId(2) }, STILL)).toBe(true));
    await active(() => caret(0, 3));
    const edit = await work.measure(() => {
      editor.surface!.type('x');
      editor.surface!.flushPendingInput();
    });
    expect(edit.settled.searches).toBeLessThanOrEqual(3);
    await active(() => key('ArrowRight'), 2);
    expect(editor.surface!.session.bodyText()).toContain('Parxagraph 0');
    expect(bands(ANCHOR)).toBe(1);
    editor.clearAnchorHighlight({ animation: false });
    await settle(5);
    expect((await work.measure(() => caret(0, 2))).settled).toEqual(idle);
  });
}

// ECMA-376 Part 1: w:tblHeader (CT_OnOff, §17.4.49) repeats the first row on each page.
// w:framePr (CT_FramePr, §17.3.1.11) with an exact height clips its paragraph.
const SPLIT = 'word '.repeat(2500);
const cell = (content: string, header = false) =>
  `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}<w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr>`;
const RICH = docx(
  identified(
    0,
    'Framed text that does not fit its frame',
    '<w:framePr w:w="900" w:h="300" w:hRule="exact" w:hAnchor="page" w:vAnchor="page" w:x="1500" w:y="1500"/>'
  ) +
    identified(1, 'Leading paragraph') +
    identified(2, SPLIT) +
    '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>' +
    cell(identified(3, 'Header row'), true) +
    Array.from({ length: 120 }, (_, i) => cell(identified(4 + i, `Row ${i}`))).join('') +
    '</w:tbl>' +
    Array.from({ length: 200 }, (_, i) =>
      identified(200 + i, `Line ${i}`, i % 10 === 0 ? '<w:pageBreakBefore/>' : '')
    ).join('')
);
const CHANGED = [
  { index: 0, text: 'Framed' },
  { index: 2, text: 'word' },
  { index: 3, text: 'Header row' },
  { index: 50, text: 'Row 46' },
  { index: 399, text: 'Line 199' },
];

async function openRich() {
  const view = open(RICH);
  const refresh = await refreshed(view.editor, RICH, CHANGED);
  const session = view.editor.surface!.session;
  const ids = new Set(CHANGED.map(({ index }) => session.nodeIdOf(paraId(index))!));
  expect(ids.has(undefined!)).toBe(false);
  expect(refresh.highlightChanges(STILL)).toBe(CHANGED.length);
  /** The painted bands against a search for every page of the layout. */
  const check = (minimum = 1) => {
    const pages = view.editor.surface!.layout().pages;
    const expected = expectedBands(view.editor, pages, view.container, ids);
    const painted = paintedBands(view.container, REFRESH);
    expect(painted.length).toBeGreaterThanOrEqual(minimum);
    expect(painted).toHaveLength(expected.length);
    for (const band of expected)
      expect(
        painted.filter(
          (item) => item.parent === band.parent && String(item.box) === String(band.box)
        )
      ).toHaveLength(1);
    return painted;
  };
  return { ...view, refresh, ids, check };
}

const pageOf = (band: { parent: Element }) =>
  band.parent.closest('[data-page-index]')!.getAttribute('data-page-index');

describe('bands match a complete search', () => {
  test('for split, clipped and repeated content through moves, zoom and scrolling', async () => {
    const { editor, ids, check, caret, scrollTo } = await openRich();
    const { pages } = editor.surface!.layout();
    expect(pages.length).toBeGreaterThan(20);
    const placed = pages.flatMap((page) =>
      page.fragments.flatMap((block) =>
        block.kind === 'paragraph' && ids.has(block.paragraphId) ? [{ page, block }] : []
      )
    );
    expect(placed.some(({ block }) => block.clipToBox)).toBe(true);
    const split = placed.filter(({ block }) => !block.clipToBox && block.lines.length > 20);
    expect(new Set(split.map(({ page }) => page.index)).size).toBeGreaterThan(2);
    expect(
      pages.some((page) =>
        page.fragments.some((b) => b.kind === 'table' && b.rows.some((row) => row.isHeaderRepeat))
      )
    ).toBe(true);

    // The clipped frame and the split paragraph share the first page.
    expect(new Set(check(3).map(pageOf)).size).toBeGreaterThan(1);
    caret(1, 1);
    check(3);
    caret(1, 2);
    await settle(5);
    check(3);
    for (const zoom of [5, 0.1, 1]) {
      editor.setZoom(zoom);
      expect(editor.snapshot().zoom).toBe(zoom);
      await settle(5);
      check();
    }
    const scale = editor.getRenderScale();
    for (const page of [pages.length - 1, 5, 0]) {
      await scrollTo(pages[page]!.box.y * scale);
      check(page === 5 ? 0 : 1);
    }
  });

  test('for a replaced page and other elements with the same page index', async () => {
    const { container, check, caret } = await openRich();
    const sheet = container.querySelector<HTMLElement>('[data-page-index="0"]')!;
    const decoy = (index: string) => {
      const element = document.createElement('div');
      element.dataset.pageIndex = index;
      element.innerHTML = '<div class="docx-page-content"></div>';
      return element;
    };
    // Only an exact index names a page: '' and '00' both convert to zero.
    container.prepend(decoy(''), decoy('00'), decoy('99999'), decoy('-1'));
    // A later sheet with the same index loses to the first one.
    const later = decoy('0');
    container.append(later);
    caret(1, 1);
    expect(check(3).some((band) => sheet.contains(band.parent))).toBe(true);
    // An earlier sheet with the same index wins.
    const earlier = decoy('0');
    container.prepend(earlier);
    await settle(5);
    expect(check(3).some((band) => earlier.contains(band.parent))).toBe(true);
    expect(sheet.querySelector(`[${REFRESH}]`)).toBeNull();
    earlier.remove();
    later.remove();
    await settle(5);
    check(3);

    const content = sheet.querySelector<HTMLElement>(':scope > .docx-page-content')!;
    const replacement = content.cloneNode(true) as HTMLElement;
    for (const band of replacement.querySelectorAll(`[${REFRESH}]`)) band.remove();
    content.replaceWith(replacement);
    await settle(5);
    expect(check(3).some((band) => band.parent === replacement)).toBe(true);
    expect(content.querySelector(`[${REFRESH}]`)).toBeNull();
  });

  test('after moving to another window and back', async () => {
    const { editor, container, refresh, caret } = await openRich();
    const frame = document.createElement('iframe');
    document.body.append(frame);
    cleanups.push(() => frame.remove());
    const away = frame.contentDocument!.createElement('div');
    frame.contentDocument!.body.append(away);
    const show = () => {
      const paragraphId = editor.surface!.session.nodeIdOf(paraId(1))!;
      expect(editor.highlightAnchor({ paraId: paraId(1) }, STILL)).toBe(true);
      caret(1, 2);
      return new Set([paragraphId]);
    };
    for (const [host, left] of [
      [away, container],
      [container, away],
    ] as const) {
      editor.attach(host);
      expect(refresh.highlightChanges(STILL)).toBe(0);
      const ids = show();
      const painted = paintedBands(host, ANCHOR);
      expect(painted).toHaveLength(1);
      expect(painted).toEqual(expectedBands(editor, editor.surface!.layout().pages, host, ids));
      expect(painted[0]!.parent.ownerDocument).toBe(host.ownerDocument);
      expect(paintedBands(left, ANCHOR)).toHaveLength(0);
    }
  });

  test('while the document opens and after the last page arrives', async () => {
    const scroller = document.createElement('div');
    scroller.className = 'docx-editor__scroll-container';
    const container = scroller.appendChild(document.createElement('div'));
    document.body.append(scroller);
    cleanups.push(() => scroller.remove());
    const mounted = mountPaginatedSurface(container, pagedDocx(80), {
      progressiveOpen: true,
    } as Parameters<typeof mountPaginatedSurface>[2]);
    if (!mounted.ok) throw new Error(mounted.reason);
    const { surface } = mounted;
    cleanups.push(() => surface.destroy());
    const editor = {
      getRenderScale: () => 1,
      snapshot: () => ({ zoom: 1 }),
      on: () => () => {},
    } as unknown as DocxEditorInstance;
    const highlights = createParagraphHighlights(
      editor,
      { surface: () => surface, container: () => container },
      { marker: ANCHOR, defaultColor: 'red' },
      () => {}
    );
    cleanups.push(highlights.clear);
    const ids = surface.session.paragraphIds();
    const targets = [ids[1]!, ids.at(-1)!];
    const check = () => {
      const painted = paintedBands(container, ANCHOR);
      expect(painted).toEqual(
        expectedBands(editor, surface.layout().pages, container, new Set(targets))
      );
      return painted.length;
    };
    expect(progressiveOpenPending(surface)).toBe(true);
    const partial = surface.layout().pages.length;
    expect(partial).toBeLessThan(80);
    highlights.show(
      targets.map((paragraphId) => ({ paragraphId })),
      STILL
    );
    expect(progressiveOpenPending(surface)).toBe(true);
    expect(check()).toBe(1);
    completeProgressiveOpen(surface);
    await settle(5);
    expect(surface.layout().pages).toHaveLength(80);
    expect(check()).toBe(2);
  });
});
