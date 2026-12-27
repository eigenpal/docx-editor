import { expect } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  mountTestSurface,
  testViewportHost,
} from '../../packages/core/src/editor/__tests__/large-surface-cleanup.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { monitorPages, otherPageAdvisory, pageFixture, TEXT } from './action-gesture-pages.ts';

/** Reads of the page list in one step. The pages can have different counts. */
export interface PageReads {
  /** Reads of the last page, which holds the change. */
  target: number;
  /** The most reads of one other page. */
  other: number;
  /** Reads of all other pages together. */
  total: number;
}

// Upper bounds for reads of page-list slots in the old and new layouts. Fewer reads always
// pass. They do not count paragraphs visited on a page, and they do not measure time.
//
// The caret is on page one before each step. `away`: the change is off screen, so the step
// also scrolls to it. `shown`: the change is on screen, and the view stays. The page with the
// caret has more reads than the pages between the caret and the change. On eight pages, the
// last page starts outside the painted window, so scrolling to it needs one more paint pass
// than on two pages. That pass adds reads of each page.
const CASES = {
  '2': {
    pages: 2,
    scroller: true,
    away: { target: 31, other: 29, total: 29 },
    shown: { target: 26, other: 27, total: 27 },
  },
  '8': {
    pages: 8,
    scroller: true,
    away: { target: 48, other: 35, total: 173 },
    shown: { target: 26, other: 27, total: 117 },
  },
  // Without a scroller, there is no view to move.
  headless: {
    pages: 2,
    scroller: false,
    away: { target: 20, other: 20, total: 20 },
    shown: { target: 20, other: 20, total: 20 },
  },
};
export type HistoryCase = keyof typeof CASES;
export const HISTORY_CASES = Object.keys(CASES) as HistoryCase[];

const STEPS = [
  ['undo', 'away'],
  ['redo', 'away'],
  ['undo', 'shown'],
  ['redo', 'shown'],
] as const;

type Layout = ReturnType<
  NonNullable<ReturnType<typeof createDocxEditor>['surface']>['publishedLayout']
>;

/** What an extra scan inside a measured step can read. */
export interface StepReads {
  old: Layout;
  next: Layout;
  /** The paragraph order of the document. A first call after an edit builds it. */
  model(): readonly string[];
}

export interface HistoryStep {
  /** The position in Undo, Redo, Undo, Redo. */
  index: number;
  label: string;
  pageCount: number;
  limit: PageReads;
  run(limit: PageReads, extra?: (reads: StepReads) => void): PageReads;
  /** The painted lines of the two changed paragraphs. */
  painted(): HTMLElement[];
}

/**
 * Center two paragraphs on the last page, and then undo and redo twice. Only Undo and Redo
 * are measured. Before each step, the caret moves to page one, so the step must restore the
 * range that the edit was made from. After each step, check the selection, the saved
 * document, the layout and painted alignment, the page that holds the change, and the view.
 * A control passes `measure` to run a step with different limits or with an extra scan.
 */
export async function verifyHistoryRange(
  name: HistoryCase,
  measure: (step: HistoryStep) => PageReads = (step) => step.run(step.limit)
) {
  const { pages: pageCount, scroller: scrolls, ...limits } = CASES[name];
  const size = pageCount * 8;
  const start = size - 5;
  const { scroller, container } = testViewportHost();
  // The test DOM has no scroll height, so it would refuse to scroll.
  Object.defineProperty(scroller, 'scrollHeight', { value: 1_000_000 });
  if (!scrolls) container.remove();
  using fixture = mountTestSurface(scrolls ? scroller : container, (own) => {
    const editor = createDocxEditor({ container, document: pageFixture(size), fonts: [] });
    own(editor);
    return { editor };
  });
  const { editor } = fixture;
  const surface = editor.surface!;
  const ids = surface.session.paragraphIds();
  const position = (index: number, offset: number) => ({ paragraphId: ids[index]!, offset });
  const range = { anchor: position(start, 2), head: position(start + 1, 5) };
  const caret = { anchor: position(1, 1), head: position(1, 1) };
  const title = `history range${scrolls ? '' : ' without a scroller'}`;
  const advisory = otherPageAdvisory(title, pageCount);
  const model = () => storyParagraphOrder(surface.session, { kind: 'body' });
  const published = {
    layout: () => surface.publishedLayout(),
    display: (layout: unknown) => documentOrder(layout as Layout),
    model,
    modelKey: () => surface.session.part().root,
    // The monitor needs the order before a step, which caches it for that tree. A later step
    // returns to the tree. Only the first Undo returns to a tree without a cached order.
    earlier: [] as (readonly string[])[],
  };
  // The painted lines of one paragraph.
  const painted = (index: number) => {
    const lines = container.querySelectorAll<HTMLElement>('.docx-line[data-paragraph-id]');
    return [...lines].filter((line) => line.dataset.paragraphId === ids[index]);
  };

  function run(
    index: number,
    label: string,
    limit: PageReads,
    extra?: (reads: StepReads) => void
  ): PageReads {
    const old = published.layout();
    published.earlier.push(model());
    const watch = monitorPages('keyboard-input', old.pages, documentOrder(old), model(), published);
    try {
      const { hits, otherReads } = watch.measure(
        label,
        {
          targetPage: pageCount - 1,
          targetReads: limit.target,
          perOtherPage: limit.other,
          maxOtherReads: limit.total,
        },
        () => {
          expect(editor.exec({ type: STEPS[index]![0] })).toEqual({ ok: true, changed: true });
          surface.flushPendingInput();
          const next = published.layout();
          expect(next).not.toBe(old);
          extra?.({ old, next, model });
        }
      );
      const others = Array.from({ length: pageCount - 1 }, (_, i) => hits[i] ?? 0);
      return { target: hits[pageCount - 1] ?? 0, other: Math.max(...others), total: otherReads };
    } finally {
      watch.close();
    }
  }

  // Read the saved paragraphs without the editor. Each w:p (CT_P, ECMA-376 Part 1, 17.3.1.22)
  // holds its alignment in w:pPr (CT_PPr, ECMA-376 Part 1, 17.3.1.26), as one w:jc (CT_Jc,
  // ECMA-376 Part 1, 17.3.1.13).
  async function checkDocument(label: string, centered: boolean) {
    const files = unzipSync(new Uint8Array(await editor.save()));
    const xml = strFromU8(files['word/document.xml']!);
    const saved = [...xml.matchAll(/<w:p[ >].*?<\/w:p>/gs)].map(([paragraph]) => ({
      alignment: /<w:jc w:val="(\w+)"/.exec(paragraph)?.[1],
      text: [...paragraph.matchAll(/<w:t(?: [^>]*)?>([^<]*)</g)].map((match) => match[1]).join(''),
    }));
    expect(saved, `${label}: saved document`).toEqual(
      Array.from({ length: size }, (_, i) => ({
        alignment: centered && (i === start || i === start + 1) ? 'center' : undefined,
        text: TEXT,
      }))
    );
  }

  // The last page holds the change in its fourth and fifth paragraphs. Check where the layout
  // and the painted page put each line.
  function checkPage(label: string, centered: boolean) {
    const { pages } = surface.layout();
    const { fragments } = pages[pageCount - 1]!;
    const expected: number[] = [];
    const laidOut = fragments.map((fragment, i) => {
      if (fragment.kind !== 'paragraph') throw new Error(`${label}: expected only paragraphs`);
      const [line] = fragment.lines;
      const free = fragment.box.width - line!.spans.reduce((sum, { box }) => sum + box.width, 0);
      expect(free).toBeGreaterThan(100);
      expected.push(centered && (i === 3 || i === 4) ? free / 2 : 0);
      return { paragraphId: fragment.paragraphId, x: line!.contentX };
    });
    const lines = expected.map((x, i) => ({ paragraphId: ids[size - 8 + i]!, x }));
    expect(laidOut, `${label}: layout alignment on the last page`).toEqual(
      lines.map(({ paragraphId, x }) => ({ paragraphId, x: expect.closeTo(x, 3) }))
    );
    // The layout uses points, and the painted lines use CSS pixels.
    const left = expected.map((_, i) =>
      painted(size - 8 + i).map((line) => parseFloat(line.style.left))
    );
    expect(left, `${label}: painted alignment on the last page`).toEqual(
      expected.map((x) => [expect.closeTo((x * 96) / 72, 3)])
    );
  }

  const scrollTo = (top: number) => {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event('scroll'));
    surface.flushPendingInput();
  };
  editor.focus();
  surface.setSelection(range);
  expect(surface.layout().pages).toHaveLength(pageCount);
  const center = { type: 'setAlignment', align: 'center' } as const;
  expect(editor.exec(center)).toEqual({ ok: true, changed: true });
  await checkDocument(title, true);
  const reads: PageReads[] = [];
  let shown = 0;
  for (const [index, [type, view]] of STEPS.entries()) {
    const round = `${type} ${index < 2 ? 1 : 2}`;
    const step = scrolls ? `${round}, change ${view === 'away' ? 'off' : 'on'} screen` : round;
    const label = `${title} · ${step}`;
    // Move the caret away. The step must bring back the range, not keep it.
    surface.setSelection(caret);
    expect(surface.state().selection).toEqual(caret);
    scrollTo(view === 'away' ? 0 : shown);
    const limit = limits[view];
    const count = measure({
      index,
      label,
      pageCount,
      limit,
      run: (most, extra) => run(index, label, most, extra),
      painted: () => [...painted(start), ...painted(start + 1)],
    });
    reads.push(count);
    advisory.add(step, count.total, limit.total);
    expect(surface.state().selection, `${label}: restored selection`).toEqual(range);
    if (!scrolls) expect(scroller.scrollTop).toBe(0);
    else if (view === 'shown') expect(scroller.scrollTop, `${label}: view`).toBe(shown);
    else {
      const { y, height } = surface.layout().pages[pageCount - 1]!.contentBox;
      const top = scroller.scrollTop * (72 / 96);
      expect(top, `${label}: view`).toBeGreaterThan(y);
      expect(top, `${label}: view`).toBeLessThan(y + height);
      shown = scroller.scrollTop;
    }
    await checkDocument(label, type === 'redo');
    checkPage(label, type === 'redo');
    // Less work must pass, but the unused part of a limit would hide a new scan.
    if (count.target < limit.target || count.other < limit.other || count.total < limit.total)
      console.warn(
        `[advisory] ${label} · ${pageCount} pages · reads ${count.target}/${limit.target} of the ` +
          `last page, ${count.other}/${limit.other} of one other page, and ` +
          `${count.total}/${limit.total} of all other pages · ` +
          'Lower the limits in scripts/bench/action-history-range.ts'
      );
  }
  expect(reads).toHaveLength(STEPS.length);
  advisory.report();
  return reads;
}
