// The probe owns the DOM observer. Production selection writes have no recorder.
import { expect, spyOn } from 'bun:test';
import {
  mount,
  paragraph,
  putCaret,
} from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { semanticSelectionFromDom } from '../../packages/core/src/editor/dom-selection.ts';
import { mountPaginatedSurface } from '../../packages/core/src/editor/paginated-surface.ts';
import { caretAt } from '../../packages/core/src/layout/semantic-interaction.ts';
import { checked, editorFrames } from './action-evidence.ts';
import { reads } from './read-registry.ts';

// A single w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) can wrap across pages.
export function checkCaretReads(words: number) {
  const { surface, container } = mount(paragraph('ending'));
  document.body.append(container);
  try {
    surface.focus();
    putCaret(surface, 0);
    const root = container.querySelector<HTMLElement>('.docx-pages')!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    const inserted = 'word '.repeat(words - 1) + 'ALPHA';
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', inserted);

    function verify(text: string) {
      const expected = { paragraphId, offset: text.length };
      expect(surface.session.bodyText()).toBe(text + 'ending');
      expect(surface.state().selection).toEqual({ anchor: expected, head: expected });
      const native = document.getSelection()!;
      expect(semanticSelectionFromDom(root, native)).toEqual(surface.state().selection);
      const caret = caretAt(surface.layout(), expected)!;
      const line = native.anchorNode?.parentElement?.closest<HTMLElement>('[data-line-id]');
      expect(line?.dataset.lineId).toBe(caret.lineId);
      expect(line?.closest('[data-page-index]')?.getAttribute('data-page-index')).toBe(
        String(caret.pageIndex)
      );
      return line!;
    }

    function measure(action: string, text: string, edit: () => void) {
      const spans: Element[] = [];
      const callers = new Set<string>();
      const lookup = Element.prototype.querySelectorAll;
      const query = spyOn(Element.prototype, 'querySelectorAll').mockImplementation(function (
        this: Element,
        selector: string
      ) {
        const result = lookup.call(this, selector);
        const before = spans.length;
        // Count returned spans even when the caller uses a class or a broader selector.
        for (const element of result) if (element.hasAttribute('data-start')) spans.push(element);
        if (spans.length > before)
          callers.add(
            new Error().stack?.match(/packages\/core\/src\/[\w./-]+\.ts:\d+/)?.[0] ??
              'unknown caller'
          );
        return result;
      } as typeof lookup);
      try {
        edit();
      } finally {
        query.mockRestore();
      }
      const line = verify(text);
      const expected = line.querySelectorAll('[data-start]').length;
      expect(expected).toBeGreaterThan(0);
      // A missed probe, a duplicate lookup and an off-line span each fail independently.
      const owner = reads['editor.nativeCaret'].owner;
      const label =
        action +
        ' (' +
        text.length +
        ' characters), ' +
        owner +
        ', ' +
        [...callers].join(', ') +
        '. Run bun run check:reads.';
      expect(spans.length, label).toBe(expected);
      expect(new Set(spans).size, label).toBe(expected);
      expect(spans.filter((span) => !line.contains(span)).length, label).toBe(0);
    }

    // Take the stack where the paste handler hands the text to the surface.
    const pasteRich = surface.pasteRich;
    let frames: readonly string[] = [];
    const pasted = spyOn(surface, 'pasteRich').mockImplementation((...args) => {
      frames = editorFrames();
      return pasteRich(...args);
    });
    measure('paste', inserted, () => {
      const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
      root.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
    expect(pasted).toHaveBeenCalledTimes(1);
    pasted.mockRestore();
    if (words === 2000) expect(surface.layout().pages.length).toBeGreaterThan(2);
    measure('next key', inserted + 'q', () => {
      surface.type('q');
      surface.flushPendingInput();
    });
    surface.undo();
    verify(inserted);
    surface.undo();
    verify('');
    surface.redo();
    verify(inserted);
    surface.redo();
    verify(inserted + 'q');
    const reopened = mountPaginatedSurface(document.createElement('div'), surface.save());
    if (!reopened.ok) throw Error(reopened.reason);
    try {
      expect(reopened.surface.session.bodyText()).toBe(inserted + 'qending');
    } finally {
      reopened.surface.destroy();
    }
    const handler = 'handler:surface-input.ts:createClipboardHandlers';
    checked('caret-' + words, [handler, handler + '.onPaste'], frames);
  } finally {
    surface.destroy();
    document.getSelection()?.removeAllRanges();
    container.remove();
  }
}
