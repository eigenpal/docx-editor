// A PAGE BREAK GOES IN A PARAGRAPH OF ITS OWN, AND THE CARET STARTS THE NEXT PAGE (#2286).
//
// `w:br w:type="page"` (CT_Br, ECMA-376 Part 1 §17.3.3.1, ST_BrType §17.18.4) restarts the
// following content on the next page. Kept in one paragraph (§17.3.1.22), the paragraph mark
// and the empty rest of the line stayed on the earlier page, so the caret, the next typed
// character, and an input method's composed text stayed there too. The command puts the
// break in a new paragraph between the text before the caret and the text after it.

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

const textAt = (surface: PaginatedSurface, index: number) =>
  surface.session.bodyText().split('\n')[index];
/** The body paragraphs as XML, without the document wrapper. */
const bodyParagraphs = (surface: PaginatedSurface): string[] =>
  serializeOoxmlPart(surface.session.part())
    .split('<w:body>')[1]!
    .split('</w:p>')
    .slice(0, -1)
    .map((xml) => `${xml}</w:p>`);

describe('inserting a page break', () => {
  test('at the end of a paragraph puts the caret at the start of the next page', () => {
    const surface = mount(paragraph('Hello'));
    putCaret(surface, 5);
    surface.insertPageBreak();
    const ids = surface.session.paragraphIds();
    expect(ids).toHaveLength(3);
    expect(surface.session.bodyText()).toBe('Hello\n\f\n');
    expect(surface.state().selection.head).toEqual({ paragraphId: ids[2]!, offset: 0 });
    expect(caretPage(surface)).toBe(1);
    surface.type('x');
    surface.flushPendingInput();
    expect(textAt(surface, 2)).toBe('x');
    expect(caretAt(surface.layout(), { paragraphId: ids[2]!, offset: 1 })?.pageIndex).toBe(1);
  });

  test('in the middle of a paragraph puts the break in a paragraph between the halves', () => {
    const surface = mount(paragraph('HelloWorld'));
    putCaret(surface, 5);
    surface.insertPageBreak();
    const ids = surface.session.paragraphIds();
    expect(ids).toHaveLength(3);
    expect(surface.session.bodyText()).toBe('Hello\n\f\nWorld');
    expect(surface.state().selection.head).toEqual({ paragraphId: ids[2]!, offset: 0 });
    expect(caretPage(surface)).toBe(1);
    const [head, breakParagraph, tail] = bodyParagraphs(surface);
    expect(head).toMatch(/<w:t>Hello<\/w:t><\/w:r><\/w:p>$/);
    expect(breakParagraph).toMatch(
      /^<w:p[ >](?:(?!<w:t).)*<w:r><w:br w:type="page"\/><\/w:r><\/w:p>$/
    );
    expect(tail).toContain('<w:t>World</w:t>');
  });

  test('at the start of a paragraph leaves no empty paragraph before the break', () => {
    const surface = mount(paragraph('Before') + paragraph('Hello'));
    const helloId = surface.session.paragraphIds()[1]!;
    surface.setSelection({
      anchor: { paragraphId: helloId, offset: 0 },
      head: { paragraphId: helloId, offset: 0 },
    });
    surface.insertPageBreak();
    expect(surface.session.bodyText()).toBe('Before\n\f\nHello');
    expect(surface.state().selection.head).toEqual({ paragraphId: helloId, offset: 0 });
    expect(caretPage(surface)).toBe(1);
  });

  test('at the start of a numbered paragraph keeps the empty item before the break', () => {
    const numbered =
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
      '<w:r><w:t>Item</w:t></w:r></w:p>';
    const surface = mount(numbered);
    putCaret(surface, 0);
    surface.insertPageBreak();
    expect(surface.session.bodyText()).toBe('\n\f\nItem');
    const [head, breakParagraph, tail] = bodyParagraphs(surface);
    expect(head).toContain('<w:numId w:val="1"/>');
    expect(breakParagraph).not.toContain('w:numPr');
    expect(tail).toContain('<w:numId w:val="1"/>');
  });

  test('gives the break paragraph no paragraph properties and the caret formatting', () => {
    const surface = mount(
      '<w:p><w:pPr><w:spacing w:after="240"/><w:jc w:val="center"/></w:pPr>' +
        '<w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:t>HelloWorld</w:t></w:r></w:p>'
    );
    putCaret(surface, 5);
    surface.insertPageBreak();
    const [head, breakParagraph, tail] = bodyParagraphs(surface);
    expect(head).toContain('<w:jc w:val="center"/>');
    expect(tail).toContain('<w:jc w:val="center"/>');
    expect(breakParagraph).not.toContain('w:jc');
    expect(breakParagraph).not.toContain('w:spacing');
    expect(breakParagraph).toContain(
      '<w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:br w:type="page"/></w:r>'
    );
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
    expect(ids).toHaveLength(3);
    expect(surface.session.bodyText()).toBe('Hello\n\f\nWorld');
    expect(surface.state().selection.head).toEqual({ paragraphId: ids[2]!, offset: 0 });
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
    expect(surface.session.paragraphIds()).toHaveLength(3);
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
    expect(surface.state().selection.head.paragraphId).toBe(surface.session.paragraphIds()[2]);
  });

  test('proposes the break paragraph and both new paragraph marks', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(container, docx(paragraph('HelloWorld')), {
      author: 'Author',
    });
    if (!opened.ok) throw new Error(opened.reason);
    mounted.push({ surface: opened.surface, container });
    const surface = opened.surface;
    surface.setEditingMode('suggest');
    putCaret(surface, 5);
    surface.insertPageBreak();
    const [head, breakParagraph] = bodyParagraphs(surface);
    expect(head).toMatch(/<w:pPr><w:rPr><w:ins [^>]*\/><\/w:rPr><\/w:pPr>/);
    expect(breakParagraph).toMatch(/<w:pPr><w:rPr><w:ins [^>]*\/><\/w:rPr><\/w:pPr>/);
    expect(breakParagraph).toMatch(/<w:ins [^>]*><w:r><w:br w:type="page"\/><\/w:r><\/w:ins>/);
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

  test('keeps the heading style on the empty paragraph after the break', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(container, styled(), { scale: 1 });
    if (!opened.ok) throw new Error(opened.reason);
    mounted.push({ surface: opened.surface, container });
    putCaret(opened.surface, 5);
    opened.surface.insertPageBreak();
    const xml = serializeOoxmlPart(opened.surface.session.part());
    const [head, breakParagraph, tail] = xml.split('</w:p>');
    expect(head).toContain('<w:pStyle w:val="Heading1"/>');
    expect(breakParagraph).toContain('<w:br w:type="page"/>');
    expect(breakParagraph).not.toContain('Heading1');
    expect(tail).toContain('<w:pStyle w:val="Heading1"/>');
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

describe('a page break in a table cell', () => {
  const row = (text: string) => `<w:tr><w:tc>${paragraph(text)}</w:tc></w:tr>`;
  const TABLE =
    '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' + row('A1') + row('A2') + '</w:tbl>';

  test('splits the table before the caret row and keeps the caret in its cell', () => {
    const surface = mount(TABLE + paragraph('After'));
    const a2 = surface.session.paragraphIds()[1]!;
    surface.setSelection({
      anchor: { paragraphId: a2, offset: 1 },
      head: { paragraphId: a2, offset: 1 },
    });
    surface.insertPageBreak();
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml.match(/<w:tbl>/g)).toHaveLength(2);
    expect(xml).toMatch(
      /<\/w:tbl><w:p[ >](?:(?!<\/w:p>).)*<w:br w:type="page"\/>(?:(?!<\/w:p>).)*<\/w:p><w:tbl>/
    );
    expect(surface.state().selection.head).toEqual({ paragraphId: a2, offset: 1 });
    expect(caretPage(surface)).toBe(1);
    surface.undo();
    expect(serializeOoxmlPart(surface.session.part()).match(/<w:tbl>/g)).toHaveLength(1);
  });

  const wrappedRows = (rows: string) => `<w:customXml w:element="Days">${rows}</w:customXml>`;

  for (const target of ['B', 'C']) {
    test(`keeps one copy of the preceding XML row when splitting before ${target}`, () => {
      const surface = mount(
        '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
          wrappedRows(row('A')) +
          row('B') +
          row('C') +
          '</w:tbl>' +
          paragraph('After')
      );
      const saved = () => serializeOoxmlPart(surface.session.part());
      const before = saved();
      putCaret(surface, 0, surface.session.bodyText().split('\n').indexOf(target));
      surface.insertPageBreak();
      const split = saved();
      expect(split.match(/<w:tbl>/g)).toHaveLength(2);
      expect(split.match(/<w:tblGrid>/g)).toHaveLength(2);
      expect(split.match(/<w:customXml /g)).toHaveLength(1);
      expect(split.match(/<w:t>A<\/w:t>/g)).toHaveLength(1);
      const at = split.indexOf('<w:br w:type="page"');
      expect(at).toBeGreaterThan(split.indexOf(target === 'B' ? '>A</w:t>' : '>B</w:t>'));
      expect(at).toBeLessThan(split.indexOf(`>${target}</w:t>`));
      surface.undo();
      expect(saved()).toBe(before);
      surface.redo();
      expect(saved()).toBe(split);
    });
  }

  test('moves a whole row wrapper and restarts its vertical merge only in the first moved row', () => {
    const merged = (text: string, start = false) =>
      '<w:tr><w:tc><w:tcPr>' +
      (start ? '<w:vMerge w:val="restart"/>' : '<w:vMerge/>') +
      '</w:tcPr><w:p/></w:tc><w:tc>' +
      paragraph(text) +
      '</w:tc></w:tr>';
    const surface = mount(
      '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
        merged('A', true) +
        wrappedRows(merged('B') + merged('C')) +
        '</w:tbl>' +
        paragraph('After')
    );
    putCaret(surface, 0, surface.session.bodyText().split('\n').indexOf('B'));
    surface.insertPageBreak();
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml.match(/<w:tbl>/g)).toHaveLength(2);
    expect(xml.match(/<w:vMerge w:val="restart"\/>/g)).toHaveLength(2);
    expect(xml.match(/<w:vMerge\/>/g)).toHaveLength(1);
    expect(xml.indexOf('<w:customXml ')).toBeGreaterThan(xml.indexOf('<w:br '));
  });

  for (const [label, marker] of [
    ['current', '<w:vMerge/>'],
    [
      'previous',
      '<w:tcPrChange w:id="7" w:author="Writer"><w:tcPr><w:vMerge/></w:tcPr></w:tcPrChange>',
    ],
  ] as const) {
    test(`a page break cannot restart a ${label} merge in a locked neighboring cell`, () => {
      const surface = mount(
        '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
          '<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p/></w:tc><w:tc>' +
          paragraph('A') +
          '</w:tc></w:tr>' +
          wrappedRows(
            '<w:tr><w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>' +
              '<w:tc><w:tcPr>' +
              marker +
              '</w:tcPr><w:p/></w:tc></w:sdtContent></w:sdt><w:tc>' +
              paragraph('B') +
              '</w:tc></w:tr>'
          ) +
          '</w:tbl>' +
          paragraph('After')
      );
      putCaret(surface, 0, surface.session.bodyText().split('\n').indexOf('B'));
      const before = serializeOoxmlPart(surface.session.part());
      surface.insertPageBreak();
      expect(serializeOoxmlPart(surface.session.part())).toBe(before);
      expect(surface.state().lastRejection).toBeTruthy();
    });
  }

  test('refuses to split the rows of one content control across two tables', () => {
    const surface = mount(
      '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
        row('A') +
        '<w:sdt><w:sdtPr/><w:sdtContent>' +
        row('B') +
        row('C') +
        '</w:sdtContent></w:sdt></w:tbl>' +
        paragraph('After')
    );
    putCaret(surface, 0, surface.session.bodyText().split('\n').indexOf('C'));
    const before = serializeOoxmlPart(surface.session.part());
    surface.insertPageBreak();
    expect(serializeOoxmlPart(surface.session.part())).toBe(before);
    expect(surface.state().lastRejection).toBeTruthy();
  });

  test('in suggesting mode a split is refused with a reason and writes nothing', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(container, docx(TABLE + paragraph('After')), {
      author: 'Author',
    });
    if (!opened.ok) throw new Error(opened.reason);
    mounted.push({ surface: opened.surface, container });
    const surface = opened.surface;
    surface.setEditingMode('suggest');
    const a2 = surface.session.paragraphIds()[1]!;
    surface.setSelection({
      anchor: { paragraphId: a2, offset: 1 },
      head: { paragraphId: a2, offset: 1 },
    });
    const before = serializeOoxmlPart(surface.session.part());
    surface.insertPageBreak();
    expect(serializeOoxmlPart(surface.session.part())).toBe(before);
    expect(surface.state().lastRejection).toBe(
      'a page break below the first table row splits the table, which cannot be suggested; turn off suggesting to insert it'
    );
  });

  test('the command gate shows the same refusal, and allows a break in the first row', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: docx(TABLE + paragraph('After')),
      author: 'Author',
    });
    try {
      editor.surface!.setEditingMode('suggest');
      const ids = editor.surface!.session.paragraphIds();
      const at = (paragraphId: string) => ({ paragraphId, offset: 0 });
      editor.surface!.setSelection({ anchor: at(ids[1]!), head: at(ids[1]!) });
      expect(editor.can({ type: 'insertBreak', kind: 'page' })).toMatchObject({
        ok: false,
        code: 'unsupported',
      });
      editor.surface!.setSelection({ anchor: at(ids[0]!), head: at(ids[0]!) });
      expect(editor.can({ type: 'insertBreak', kind: 'page' }).ok).toBe(true);
    } finally {
      editor.destroy();
      container.remove();
    }
  });
});
