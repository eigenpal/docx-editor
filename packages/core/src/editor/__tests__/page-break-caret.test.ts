// A PAGE BREAK ENDS ITS PARAGRAPH, AND THE CARET STARTS THE NEXT PAGE (#2286).
//
// `w:br w:type="page"` (CT_Br, ECMA-376 Part 1 §17.3.3.1, ST_BrType §17.18.4) restarts the
// following content on the next page. Kept in one paragraph (§17.3.1.22), the paragraph mark
// and the empty rest of the line stayed on the earlier page, so the caret, the next typed
// character, and an input method's composed text stayed there too.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { caretAt } from '@docx-editor.dev/core/layout';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { mount as mountDetached, paragraph, putCaret } from './paginated-surface-fixtures.ts';

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
});

function mount(body: string): PaginatedSurface {
  const opened = mountDetached(body);
  document.body.append(opened.container);
  mounted.push(opened);
  return opened.surface;
}

function caretPage(surface: PaginatedSurface): number | undefined {
  return caretAt(surface.layout(), surface.state().selection.head)?.pageIndex;
}

const secondText = (surface: PaginatedSurface) => surface.session.bodyText().split('\n')[1];

describe('inserting a page break', () => {
  test('at the end of a paragraph puts the caret at the start of the next page', () => {
    const surface = mount(paragraph('Hello'));
    putCaret(surface, 5);
    surface.insertPageBreak();
    const ids = surface.session.paragraphIds();
    expect(ids).toHaveLength(2);
    expect(surface.state().selection.head).toEqual({ paragraphId: ids[1]!, offset: 0 });
    expect(caretPage(surface)).toBe(1);
    surface.type('x');
    surface.flushPendingInput();
    expect(secondText(surface)).toBe('x');
    expect(caretAt(surface.layout(), { paragraphId: ids[1]!, offset: 1 })?.pageIndex).toBe(1);
  });

  test('in the middle of a paragraph moves the rest of the text to a new paragraph', () => {
    const surface = mount(paragraph('HelloWorld'));
    putCaret(surface, 5);
    surface.insertPageBreak();
    const ids = surface.session.paragraphIds();
    expect(ids).toHaveLength(2);
    expect(secondText(surface)).toBe('World');
    expect(surface.state().selection.head).toEqual({ paragraphId: ids[1]!, offset: 0 });
    expect(caretPage(surface)).toBe(1);
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).toMatch(/Hello<\/w:t><w:br w:type="page"\/><\/w:r><\/w:p><w:p[ >]/);
  });

  test('is one undo step that restores the single paragraph', () => {
    const surface = mount(paragraph('HelloWorld'));
    putCaret(surface, 5);
    surface.insertPageBreak();
    surface.undo();
    expect(surface.session.paragraphIds()).toHaveLength(1);
    expect(surface.session.bodyText()).toBe('HelloWorld');
    expect(serializeOoxmlPart(surface.session.part())).not.toContain('w:type="page"');
  });

  test('replaces a selection', () => {
    const surface = mount(paragraph('Hello big World'));
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 5 },
      head: { paragraphId, offset: 10 },
    });
    surface.insertPageBreak();
    const ids = surface.session.paragraphIds();
    expect(ids).toHaveLength(2);
    expect(secondText(surface)).toBe('World');
    expect(surface.state().selection.head).toEqual({ paragraphId: ids[1]!, offset: 0 });
  });

  test('keeps the caret run formatting for the text typed on the next page', () => {
    const surface = mount(
      '<w:p><w:r><w:rPr><w:b/><w:sz w:val="48"/></w:rPr><w:t>Hello</w:t></w:r></w:p>'
    );
    putCaret(surface, 5);
    surface.insertPageBreak();
    surface.type('x');
    surface.flushPendingInput();
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).toMatch(
      /<w:p[ >](?:(?!<\/w:p>).)*<w:b\/><w:sz w:val="48"\/><\/w:rPr><w:t>x<\/w:t>/
    );
  });

  test('Ctrl+Enter splits after the break', () => {
    const surface = mount(paragraph('Hello'));
    putCaret(surface, 5);
    const pages = mounted[0]!.container.querySelector('.docx-pages')!;
    pages.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })
    );
    expect(surface.session.paragraphIds()).toHaveLength(2);
    expect(caretPage(surface)).toBe(1);
  });
});

describe('a caret right after a page break in the same paragraph', () => {
  const pageOf = (node: Node | null | undefined, container: HTMLElement) => {
    const element = node instanceof Element ? node : node?.parentElement;
    return [...container.querySelectorAll('.docx-page')].indexOf(element?.closest('.docx-page')!);
  };
  const BROKEN = '<w:p><w:r><w:t>Hello</w:t><w:br w:type="page"/><w:t>World</w:t></w:r></w:p>';

  test('puts the DOM selection on the page after the break, where the caret is drawn', () => {
    const surface = mount(BROKEN);
    const container = mounted[0]!.container;
    putCaret(surface, 6);
    expect(caretPage(surface)).toBe(1);
    const selection = document.getSelection()!;
    expect(pageOf(selection.focusNode, container)).toBe(1);
    expect(selection.focusNode?.textContent).toBe('World');
    expect(selection.focusOffset).toBe(0);
  });

  test('composes text there once', () => {
    const surface = mount(BROKEN);
    const pages = mounted[0]!.container.querySelector<HTMLElement>('.docx-pages')!;
    putCaret(surface, 6);
    for (const syllable of ['안', '녕']) {
      const selection = document.getSelection()!;
      const node = selection.focusNode as Text;
      const at = selection.focusOffset;
      pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      node.data = node.data.slice(0, at) + syllable + node.data.slice(at);
      selection.setBaseAndExtent(node, at + 1, node, at + 1);
      pages.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          inputType: 'insertCompositionText',
          data: syllable,
        })
      );
      const end = new CompositionEvent('compositionend', { bubbles: true });
      Object.defineProperty(end, 'data', { value: syllable });
      pages.dispatchEvent(end);
      surface.flushPendingInput();
    }
    expect(surface.session.bodyText()).toBe('Hello\f안녕World');
  });
});
