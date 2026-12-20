import { expect } from 'bun:test';
import { fragmentFromHtml } from '../../packages/core/src/editor/clipboard-fragment-codec.ts';
import { readXml, textContent } from '../../packages/core/src/store/package/xml-reader.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { VIEWING_WRITE_LOCK } from '../../packages/core/src/editor/write-lock.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { monitorPages, pageFixture, type PageBudget } from './action-gesture-pages.ts';

// The fixture is eight one-line w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) per
// page, each with one w:r (CT_R, §17.3.2.25) and the w:t (CT_Text, §17.3.3.31)
// "abcdefgh". The expected clipboard text, model text, and offsets come from
// this fixture and the pasted strings.
export const CLIPBOARD = 'handler:surface-input.ts:createClipboardHandlers';

// The limits pin the observed reads on the generated fixture. The target is
// the last page, so a search of the paragraph order up to the selection reads
// the whole order. Unspecified counters have a zero limit, and the total for
// other pages is the per-page limit times their number. A copy and a refusal
// publish no layout. A cut and a paste publish one layout each. The monitor
// counts a published layout from its first cache lookup and an order from its
// cache insertion.
export function clipboardLimits(size: number) {
  // A copy builds its text from the layout once per page and finds both
  // ends of the selection in the paragraph order (editor/surface-selection-ops.ts).
  const copy = { targetReads: 1, perOtherPage: 1, displayIds: 4 * size };
  // A cut also repaints and publishes the layout after the delete.
  const cut = { targetReads: 25, perOtherPage: 14, displayIds: 4 * size };
  // A plain paste repaints and publishes, and searches no paragraph order.
  // The cost depends on the caret, so each route has its own limit. A paste at a
  // caret that the user placed resolves that caret first. A paste at the caret
  // that the previous edit left (a cut, a typed character, a replaced range)
  // reads each page two fewer times.
  const pasteAtPlacedCaret = { targetReads: 26, perOtherPage: 15 };
  const pasteAfterEdit = { targetReads: 24, perOtherPage: 13 };
  return {
    // A whole-document copy also reads the field text and finds the covered blocks.
    largeCopy: { targetReads: 2, perOtherPage: 2, displayIds: 7 * size + 4 },
    copy,
    // A collapsed copy still reads each page three times and searches the order once.
    collapsedCopy: { targetReads: 3, perOtherPage: 3, displayIds: 2 * size },
    // A paste with no text and no HTML reads nothing.
    emptyPaste: {},
    cut,
    pasteAtPlacedCaret,
    pasteAfterEdit,
    // The rich paste reads the model order once to place the fragment.
    fragmentEvent: { ...pasteAtPlacedCaret, modelIds: size },
    fragmentCommand: { ...pasteAfterEdit, modelIds: size },
    copyCommand: copy,
    cutCommand: cut,
    // The paste command in the check runs after the cut command.
    pasteCommand: pasteAfterEdit,
    // Viewing mode refuses a cut before it reads anything.
    refusedCut: {},
    // A refused paste reads the target page and publishes the refusal.
    refusedPaste: { targetReads: 6, perOtherPage: 4, displayIds: 1 },
  } satisfies Record<string, PageBudget>;
}

/** The flavours of one clipboard write. */
export interface Flavours {
  readonly text: string;
  readonly html: string | null;
}

/**
 * Check both flavours of a copy or a cut: the plain text, and the HTML whose
 * visible text is the same and that carries the editor fragment for a paste.
 */
export function expectFlavours(label: string, flavours: Flavours, text: string) {
  expect(flavours.text, label + ': text/plain').toBe(text);
  const html = flavours.html ?? '';
  expect(html, label + ': text/html is missing').not.toBe('');
  // The generated HTML contains a div with one p per line and no void
  // elements. Read that subset as bounded XML, without creating DOM nodes.
  const parsed = readXml(html);
  const wrapper = parsed.ok && parsed.nodes.length === 1 ? parsed.nodes[0] : undefined;
  const paragraphs =
    wrapper?.type === 'element' && wrapper.name === 'div'
      ? wrapper.children.map((p) =>
          p.type === 'element' && p.name === 'p' ? textContent(p) : null
        )
      : null;
  expect(paragraphs, label + ': HTML paragraphs').toEqual(text.split('\n'));
  expect(fragmentFromHtml(html), label + ': editor fragment in text/html').not.toBeNull();
}

/** The flavours that a clipboard event wrote to its transfer. */
export function transferFlavours(event: ClipboardEvent): Flavours {
  const data = event.clipboardData!;
  return {
    text: data.getData('text/plain'),
    html: data.types.includes('text/html') ? data.getData('text/html') : null,
  };
}

/** Check that a refused edit published the viewing reason, so the user sees why. */
export function expectViewingRefusal(label: string, reason: string | null | undefined) {
  expect(reason, label + ': refusal reason').toBe(VIEWING_WRITE_LOCK);
}

/**
 * Replace the system clipboard with a recorder, as the engine sees it in a
 * browser. The `rich` lane offers `write` with `ClipboardItem`, as browsers do.
 * The `plain` lane offers only `writeText`. With `refuse`, the browser rejects
 * every write, as it does without a user gesture or permission.
 */
export function recordClipboard(lane: 'rich' | 'plain', refuse = false) {
  const writes: Array<Promise<Flavours>> = [];
  const itemCounts: number[] = [];
  const answer = () =>
    refuse
      ? Promise.reject(new DOMException('Write refused', 'NotAllowedError'))
      : Promise.resolve();
  const blobText = (item: ClipboardItem, type: string) =>
    item.types.includes(type) ? item.getType(type).then((blob) => blob.text()) : null;
  const clipboard: Partial<Clipboard> = {
    writeText: (text: string) => {
      writes.push(Promise.resolve({ text, html: null }));
      return answer();
    },
  };
  if (lane === 'rich')
    clipboard.write = (items: ClipboardItem[]) => {
      itemCounts.push(items.length);
      if (items.length !== 1) return answer();
      const item = items[0]!;
      // A large copy gives the browser a promise for each Blob. Complete the
      // write only when both formats are ready.
      const content = Promise.all([blobText(item, 'text/plain'), blobText(item, 'text/html')]).then(
        ([text, html]) => ({ text: text ?? '', html })
      );
      writes.push(content);
      return content.then(answer);
    };
  const own = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  return {
    /** Every write so far, after its promises settle. */
    async written() {
      // The engine records or forgets the copy when the write settles.
      await new Promise((resolve) => setTimeout(resolve, 0));
      // The editor catches errors from write() and falls back to plain text.
      // Check the calls here so a fallback cannot hide the original error.
      for (const count of itemCounts) expect(count, 'one ClipboardItem per write').toBe(1);
      return Promise.all(writes);
    },
    restore() {
      if (own) Object.defineProperty(navigator, 'clipboard', own);
      else delete (navigator as { clipboard?: unknown }).clipboard;
    },
  };
}

/** A real ClipboardEvent over a real DataTransfer, as the browser sends it to the pages. */
export function clipboardEvent(type: 'copy' | 'cut' | 'paste', text?: string, html?: string) {
  const clipboardData = new DataTransfer();
  if (text !== undefined) clipboardData.setData('text/plain', text);
  if (html !== undefined) clipboardData.setData('text/html', html);
  return new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true });
}

/** Mount the generated fixture and return the probes that the clipboard checks share. */
export function mountClipboard(pageCount: number, mode: 'edit' | 'view') {
  const size = pageCount * 8;
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: pageFixture(size), mode, fonts: [] });
  const surface = editor.surface!;
  const root = container.querySelector<HTMLElement>('.docx-pages')!;
  const ids = surface.session.paragraphIds();
  const target = pageCount - 1;
  const id = (index: number) => ids[target * 8 + index]!;
  const at = (index: number, offset: number) => ({ paragraphId: id(index), offset });
  const modelOrder = () => storyParagraphOrder(surface.session, { kind: 'body' });
  // publishedLayout() does not flush.
  const published = {
    layout: () => surface.publishedLayout(),
    display: (layout: unknown) =>
      documentOrder(layout as ReturnType<typeof surface.publishedLayout>),
    model: modelOrder,
    modelKey: () => surface.session.part().root,
  };
  /** Measure one step on the published layout and orders. */
  function measure<T>(
    label: string,
    budget: PageBudget,
    run: () => T,
    test: 'clipboard' | 'clipboard-witness' = 'clipboard'
  ) {
    const layout = surface.publishedLayout();
    const watch = monitorPages(test, layout.pages, documentOrder(layout), modelOrder(), published);
    try {
      const maxOtherReads = budget.maxOtherReads ?? (budget.perOtherPage ?? 0) * (pageCount - 1);
      return watch.measure(label, { targetPage: target, ...budget, maxOtherReads }, run);
    } finally {
      watch.close();
    }
  }
  const close = () => {
    editor.destroy();
    container.remove();
  };
  return { editor, surface, root, size, id, at, measure, close };
}
