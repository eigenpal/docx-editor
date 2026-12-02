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
import { strToU8, zipSync } from 'fflate';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { textboxDocx } from './textbox-editing-fixture.ts';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { docx, mount as mountDetached, paragraph, putCaret } from './paginated-surface-fixtures.ts';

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

describe('a page break outside the body', () => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  const withHeader = (): Uint8Array =>
    zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
          `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/></Types>`
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId10" Type="${R}/header" Target="header1.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${paragraph('Body')}` +
          '<w:sectPr><w:headerReference w:type="default" r:id="rId10"/></w:sectPr></w:body></w:document>'
      ),
      'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${paragraph('Head')}</w:hdr>`),
    });

  test('Ctrl+Enter in a header is refused and writes nothing', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(container, withHeader(), { scale: 1 });
    if (!opened.ok) throw new Error(opened.reason);
    mounted.push({ surface: opened.surface, container });
    const surface = opened.surface;
    expect(surface.enterHeaderFooter({ rId: 'rId10' })).toBe(true);
    const scope = { kind: 'headerFooter', rId: 'rId10' } as const;
    const paragraphId = surface.session.paragraphIdsIn(scope)[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 4 },
      head: { paragraphId, offset: 4 },
    });
    container.querySelector('.docx-pages')!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
    expect(surface.session.storyText(scope)).toBe('Head');
    expect(surface.state().lastRejection).toBe(
      'a page break can only be inserted in the editable document body'
    );
  });
});

describe('a page break in a text box', () => {
  test('Ctrl+Enter is refused, as the command gate refuses it', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({ container, document: textboxDocx() });
    try {
      const match = editor.findMatches('boxed needle')[0]!;
      expect(editor.surface!.setActiveScope(match.scope!)).toBe(true);
      const at = { paragraphId: match.blockId, offset: 5 };
      editor.surface!.setSelection({ anchor: at, head: at });
      expect(editor.can({ type: 'insertBreak', kind: 'page' }).ok).toBe(false);
      const before = serializeOoxmlPart(editor.surface!.session.part());
      container.querySelector('.docx-pages')!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
      expect(serializeOoxmlPart(editor.surface!.session.part())).toBe(before);
      expect(editor.surface!.state().lastRejection).toBe(
        'a page break can only be inserted in the editable document body'
      );
    } finally {
      editor.destroy();
      container.remove();
    }
  });
});

describe('a page break in suggesting mode', () => {
  test('before a bookmarked heading, a page reference names the page of the heading', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(
      container,
      docx(
        '<w:p><w:r><w:t xml:space="preserve">page </w:t></w:r>' +
          '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
          '<w:r><w:instrText> PAGEREF target \\h </w:instrText></w:r>' +
          '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
          '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
          '<w:p><w:bookmarkStart w:id="1" w:name="target"/><w:r><w:t>Target</w:t></w:r>' +
          '<w:bookmarkEnd w:id="1"/></w:p>'
      ),
      { author: 'Author' }
    );
    if (!opened.ok) throw new Error(opened.reason);
    mounted.push({ surface: opened.surface, container });
    const surface = opened.surface;
    surface.setEditingMode('suggest');
    putCaret(surface, 0, 1);
    surface.insertPageBreak();
    expect(serializeOoxmlPart(surface.session.part())).toMatch(
      /<w:ins [^>]*><w:r><w:br w:type="page"\/>/
    );
    const firstLine = surface
      .layout()
      .pages[0]!.fragments.flatMap((fragment) =>
        fragment.kind === 'paragraph' ? fragment.lines : []
      )[0]!;
    expect(firstLine.spans.map((span) => span.text).join('')).toBe('page 2');
  });

  test('keeps the caret run formatting for the text typed on the next page', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(
      container,
      docx('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Hello</w:t></w:r></w:p>'),
      { author: 'Author' }
    );
    if (!opened.ok) throw new Error(opened.reason);
    mounted.push({ surface: opened.surface, container });
    const surface = opened.surface;
    surface.setEditingMode('suggest');
    putCaret(surface, 5);
    surface.insertPageBreak();
    surface.type('x');
    surface.flushPendingInput();
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).toMatch(/<w:ins [^>]*><w:r><w:rPr><w:b\/><\/w:rPr><w:t>x<\/w:t>/);
    expect(surface.state().selection.head.paragraphId).toBe(surface.session.paragraphIds()[1]);
  });
});

describe('a page break at the end of a heading', () => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  const styled = (): Uint8Array =>
    zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
          `<Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/></Types>`
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>`
      ),
      'word/styles.xml': strToU8(
        `<w:styles xmlns:w="${W}">` +
          '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
          '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
          '<w:next w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>'
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body>` +
          '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>' +
          '</w:body></w:document>'
      ),
    });

  test('starts the next paragraph in the style that the heading names to follow it', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(container, styled(), { scale: 1 });
    if (!opened.ok) throw new Error(opened.reason);
    mounted.push({ surface: opened.surface, container });
    putCaret(opened.surface, 5);
    opened.surface.insertPageBreak();
    const xml = serializeOoxmlPart(opened.surface.session.part());
    const [head, tail] = xml.split('</w:p>');
    expect(head).toContain('<w:pStyle w:val="Heading1"/>');
    expect(head).toContain('<w:br w:type="page"/>');
    expect(tail).not.toContain('Heading1');
  });
});

describe('a refused break', () => {
  for (const kind of ['page', 'line'] as const) {
    test(`exec reports a ${kind} break that locked content refuses`, () => {
      const container = document.createElement('div');
      document.body.append(container);
      const editor = createDocxEditor({
        container,
        document: docx(
          '<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>' +
            paragraph('Locked') +
            '</w:sdtContent></w:sdt>' +
            paragraph('After')
        ),
      });
      try {
        const paragraphId = editor.surface!.session.paragraphIds()[0]!;
        const at = { paragraphId, offset: 3 };
        editor.surface!.setSelection({ anchor: at, head: at });
        expect(editor.exec({ type: 'insertBreak', kind })).toMatchObject({
          ok: false,
          code: 'locked',
        });
        expect(editor.surface!.session.bodyText()).toBe('Locked\nAfter');
      } finally {
        editor.destroy();
        container.remove();
      }
    });
  }
});
