// WEBKIT PRUNES EMPTY PARAGRAPH CONTAINERS DURING `deleteCompositionText`.
//
// When composing in an empty paragraph (for example right after pressing Enter) or over a
// selection covering a whole paragraph, WebKit's `deleteCompositionText` empties the
// `.docx-line` / `.docx-paragraph-fragment` and removes those empty divs, then inserts the
// committed text (wrapped in `<font><span>...</span></font>`) directly under
// `.docx-page-content` — outside any `[data-paragraph-id]` container.
//
// Because `reconcileParagraphFromDom` only reads inside `[data-paragraph-id]`, it finds no
// diff and drops the commit, even though `compositionend.data` carries the finished string.
// When readback commits nothing and the DOM selection anchor inside `.docx-pages` has escaped
// the active `[data-paragraph-id]`, `onCompositionEnd` falls back to `replaceSelectionWith`
// and discards retained paint so the orphan nodes are rebuilt away.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { paragraphTextOf, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx } from './paginated-surface-fixtures.ts';

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
  document.getSelection()?.removeAllRanges();
});

function mount(
  body: string,
  options?: { author?: string; mode?: 'edit' | 'suggest' | 'view' }
): { surface: PaginatedSurface; container: HTMLElement; pages: HTMLElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, docx(body), {
    scale: 1,
    ...(options?.author ? { author: options.author } : {}),
  });
  if (!opened.ok) throw new Error(opened.reason);
  if (options?.mode) opened.surface.setEditingMode(options.mode);
  mounted.push({ surface: opened.surface, container });
  return {
    surface: opened.surface,
    container,
    pages: container.querySelector('.docx-pages')!,
  };
}

function compositionEnd(data: string): CompositionEvent {
  const event = new CompositionEvent('compositionend', { bubbles: true });
  Object.defineProperty(event, 'data', { value: data, configurable: true });
  return event;
}

/**
 * Simulate WebKit's `DeleteSelectionCommand` pruning the active paragraph DOM fragment and
 * inserting `<font><span>text</span></font>` directly under `.docx-page-content`.
 */
function simulateWebKitPrunedCommit(
  container: HTMLElement,
  paragraphId: string,
  committed: string
): void {
  const fragment = container.querySelector(`[data-paragraph-id="${paragraphId}"]`)!;
  const pageContent = fragment.closest('.docx-page-content')!;
  fragment.remove();

  const font = document.createElement('font');
  const span = document.createElement('span');
  const textNode = document.createTextNode(committed);
  span.append(textNode);
  font.append(span);
  pageContent.append(font);

  const selection = document.getSelection()!;
  selection.setBaseAndExtent(textNode, committed.length, textNode, committed.length);
}

describe('WebKit composition readback fallback when paragraph DOM is pruned', () => {
  test('commits composed text into a newly created empty paragraph and removes orphan nodes', () => {
    const { surface, container, pages } = mount(p('first'));
    const firstId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId: firstId, offset: 5 },
      head: { paragraphId: firstId, offset: 5 },
    });
    surface.splitParagraph();
    const newId = surface.session.paragraphIds()[1]!;

    pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    simulateWebKitPrunedCommit(container, newId, '测试');
    pages.dispatchEvent(compositionEnd('测试'));

    expect(paragraphTextOf(surface.session.part(), newId)).toBe('测试');
    expect(container.querySelectorAll('font')).toHaveLength(0);

    // One undo step removes the fallback commit.
    surface.undo();
    expect(paragraphTextOf(surface.session.part(), newId)).toBe('');
  });

  test('replaces a whole-paragraph selection when WebKit prunes the emptied fragment', () => {
    const { surface, container, pages } = mount(p('你好'));
    const id = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId: id, offset: 0 },
      head: { paragraphId: id, offset: 2 },
    });

    pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    simulateWebKitPrunedCommit(container, id, '诉讼');
    pages.dispatchEvent(compositionEnd('诉讼'));

    expect(paragraphTextOf(surface.session.part(), id)).toBe('诉讼');
    expect(container.querySelectorAll('font')).toHaveLength(0);

    surface.undo();
    expect(paragraphTextOf(surface.session.part(), id)).toBe('你好');
  });

  test('records a tracked insertion in suggesting mode when an empty paragraph is pruned', () => {
    const { surface, container, pages } = mount('<w:p/>', {
      author: 'Ada Lovelace',
      mode: 'suggest',
    });
    const id = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId: id, offset: 0 },
      head: { paragraphId: id, offset: 0 },
    });

    pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    simulateWebKitPrunedCommit(container, id, '修订');
    pages.dispatchEvent(compositionEnd('修订'));

    expect(paragraphTextOf(surface.session.part(), id)).toBe('修订');
    expect(serializeOoxmlPart(surface.session.part())).toMatch(
      /<w:ins[^>]*><w:r><w:t[^>]*>修订<\/w:t><\/w:r><\/w:ins>/
    );
    expect(container.querySelectorAll('font')).toHaveLength(0);
  });

  test('does not commit when composition is cancelled with empty data, and still cleans orphan DOM', () => {
    const { surface, container, pages } = mount('<w:p/>');
    const id = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId: id, offset: 0 },
      head: { paragraphId: id, offset: 0 },
    });

    pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    simulateWebKitPrunedCommit(container, id, '');
    pages.dispatchEvent(compositionEnd(''));

    expect(paragraphTextOf(surface.session.part(), id)).toBe('');
    expect(container.querySelectorAll('font')).toHaveLength(0);
  });

  test('does not trigger fallback when selection stays inside the active paragraph with unchanged DOM', () => {
    const { surface, container, pages } = mount(p('hello'));
    const id = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId: id, offset: 5 },
      head: { paragraphId: id, offset: 5 },
    });

    const span = container.querySelector(`[data-paragraph-id="${id}"] [data-start]`)!;
    const textNode = span.firstChild!;
    document.getSelection()!.setBaseAndExtent(textNode, 5, textNode, 5);

    pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    pages.dispatchEvent(compositionEnd('ghost'));

    expect(paragraphTextOf(surface.session.part(), id)).toBe('hello');
  });

  test('refuses edits in view mode and still discards orphan DOM nodes', () => {
    const { surface, container, pages } = mount('<w:p/>', { mode: 'view' });
    const id = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId: id, offset: 0 },
      head: { paragraphId: id, offset: 0 },
    });

    pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    simulateWebKitPrunedCommit(container, id, '只读');
    pages.dispatchEvent(compositionEnd('只读'));

    expect(paragraphTextOf(surface.session.part(), id)).toBe('');
    expect(container.querySelectorAll('font')).toHaveLength(0);
  });
});
