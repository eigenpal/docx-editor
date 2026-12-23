// Generated pages, a lookup counter and a complete reference for paragraph highlights. The
// reference searches for every page of the layout, so it shares no page selection with the editor.

import { paragraphContentBounds } from '../../layout/paragraph-content-bounds.ts';
import type {
  BlockFragmentRecord,
  ParagraphFragmentRecord,
} from '../../layout/semantic-records.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { createDocumentRefresh } from '../document-refresh.ts';
import { docx } from './paginated-surface-fixtures.ts';

const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
export const SOURCE = 'packages/core/src/editor/paragraph-highlights.ts';
export const STILL = { animation: false, timeoutMs: null } as const;
export const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
export const paraId = (index: number) => (index + 1).toString(16).padStart(8, '0').toUpperCase();

export function identified(index: number, text: string, properties = ''): string {
  return (
    `<w:p xmlns:w14="${W14}" w14:paraId="${paraId(index)}">` +
    (properties ? `<w:pPr>${properties}</w:pPr>` : '') +
    `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
  );
}

// ECMA-376 Part 1: w:p (CT_P, §17.3.1.22) with w:pageBreakBefore (CT_OnOff, §17.3.1.23).
export function pagedDocx(pages: number): Uint8Array {
  return docx(
    Array.from({ length: pages * 4 }, (_, i) =>
      identified(i, `Paragraph ${i}`, i && i % 4 === 0 ? '<w:pageBreakBefore/>' : '')
    ).join('')
  );
}

/** State viewport metrics because happy-dom does not calculate CSS layout. */
export function mountHighlightEditor(bytes: Uint8Array) {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const container = scroller.appendChild(document.createElement('div'));
  document.body.append(scroller);
  Object.defineProperty(scroller, 'clientHeight', { value: 800, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 10_000_000, configurable: true });
  const editor = createDocxEditor({ container, document: bytes, fonts: [] });
  return {
    editor,
    container,
    scroller,
    caret(paragraph: number, offset: number) {
      const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
      const point = { paragraphId, offset };
      editor.surface!.setSelection({ anchor: point, head: point });
    },
    key(key: string) {
      container
        .querySelector('.docx-pages')!
        .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    },
    async scrollTo(top: number) {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event('scroll'));
      await settle(50);
    },
    destroy() {
      editor.destroy();
      scroller.remove();
      document.getSelection()?.removeAllRanges();
    },
  };
}
export type HighlightEditor = ReturnType<typeof mountHighlightEditor>;

/** Accept the same bytes again and report the paragraphs at `indexes` as changed. */
export async function refreshed(
  editor: DocxEditorInstance,
  bytes: Uint8Array,
  changes: readonly { index: number; text: string }[]
) {
  const refresh = createDocumentRefresh(editor);
  const submission = await refresh.capture();
  const result = await refresh.applyUpdate({
    submission,
    sequence: 1,
    bytes,
    changes: changes.map(({ index, text }) => ({
      id: `change-${index}`,
      location: { paragraphId: paraId(index), start: 0, end: text.length, text },
    })),
  });
  if (!result.ok) throw new Error(result.message);
  return refresh;
}

export const mountedPages = (container: Element) =>
  container.querySelectorAll('.docx-page[data-materialized="true"]').length;

/** Count searches for page content on `container`, and layout pages that the highlights read. */
export function countHighlightWork(editor: DocxEditorInstance, container: HTMLElement) {
  const total = { searches: 0, pages: 0 };
  const own = container as unknown as Record<string, unknown>;
  for (const name of ['querySelector', 'querySelectorAll', 'getElementsByClassName'] as const) {
    const lookup = container[name].bind(container) as (selector: string) => unknown;
    own[name] = (selector: string) => {
      if (selector.includes('docx-page-content')) total.searches++;
      return lookup(selector);
    };
  }
  const watched = new Map<readonly unknown[], PropertyDescriptor[]>();
  /** An edit publishes a new page list. Watch the list that the next action reads. */
  const watch = () => {
    const pages = editor.surface!.layout().pages;
    if (watched.has(pages)) return;
    const slots = pages.map((_, i) => Object.getOwnPropertyDescriptor(pages, i)!);
    watched.set(pages, slots);
    slots.forEach((slot, i) =>
      Object.defineProperty(pages, i, {
        configurable: true,
        enumerable: slot.enumerable,
        get() {
          if (new Error().stack?.split('\n').slice(0, 4).join().includes(SOURCE)) total.pages++;
          return slot.value;
        },
      })
    );
  };
  return {
    /** Work inside `run`, then the work that its DOM changes cause. */
    async measure(run: () => void) {
      watch();
      total.searches = total.pages = 0;
      run();
      const now = { ...total };
      watch();
      await settle(5);
      return { now, settled: { ...total } };
    },
    restore() {
      for (const name of ['querySelector', 'querySelectorAll', 'getElementsByClassName'])
        delete own[name];
      for (const [pages, slots] of watched)
        slots.forEach((slot, i) => Object.defineProperty(pages, i, slot));
    },
  };
}

/** Paragraphs in body order. A repeated header row (`w:tblHeader`) keeps its first copy only. */
function bodyParagraphs(blocks: readonly BlockFragmentRecord[]): ParagraphFragmentRecord[] {
  return blocks.flatMap((block) =>
    block.kind === 'paragraph'
      ? [block]
      : block.rows
          .filter((row) => !row.isHeaderRepeat)
          .flatMap((row) => row.cells.flatMap((cell) => bodyParagraphs(cell.blocks)))
  );
}

export interface PlacedBand {
  readonly parent: Element;
  readonly box: readonly number[];
}
const round = (value: number) => Math.round(value * 1000) / 1000;

/** Every band the document needs: search once for each page of the complete layout. */
export function expectedBands(
  editor: Pick<DocxEditorInstance, 'getRenderScale' | 'snapshot'>,
  pages: ReturnType<NonNullable<DocxEditorInstance['surface']>['layout']>['pages'],
  container: Element,
  paragraphIds: ReadonlySet<string>
): PlacedBand[] {
  const scale = editor.getRenderScale();
  const pad = 4 * editor.snapshot().zoom;
  return pages.flatMap((page) => {
    const parent = container.querySelector(
      `[data-page-index="${page.index}"] > .docx-page-content`
    );
    if (!parent) return [];
    const x = (page.contentBox.x - page.box.x) * scale;
    const y = (page.contentBox.y - page.box.y) * scale;
    return bodyParagraphs(page.fragments)
      .filter((paragraph) => paragraphIds.has(paragraph.paragraphId))
      .map((paragraph) => {
        const bounds = paragraphContentBounds(paragraph);
        const rows =
          paragraph.clipToBox || !paragraph.lines.length
            ? [bounds]
            : paragraph.lines.map((line) => line.box);
        const inset = paragraph.clipToBox ? 0 : pad;
        const left = Math.max(-x, bounds.x * scale - inset);
        const right = Math.min(
          page.box.width * scale - x,
          (bounds.x + bounds.width) * scale + inset
        );
        const top = Math.max(-y, Math.min(...rows.map((row) => row.y)) * scale - inset);
        const bottom = Math.min(
          page.box.height * scale - y,
          Math.max(...rows.map((row) => row.y + row.height)) * scale + inset
        );
        return {
          parent,
          box: [left, top, Math.max(0, right - left), Math.max(0, bottom - top)].map(round),
        };
      });
  });
}

export function paintedBands(container: Element, marker: string): PlacedBand[] {
  return [...container.querySelectorAll<HTMLElement>(`[${marker}]`)].map((band) => ({
    parent: band.parentElement!,
    box: [band.style.left, band.style.top, band.style.width, band.style.height].map((value) =>
      round(Number.parseFloat(value))
    ),
  }));
}
