// Delete in SUGGESTING mode strikes the character after the caret and keeps it as deleted text
// (ECMA-376 Part 1, 17.13.5.14 del). The caret has to move past the struck character, or the
// next Delete aims at the same character again and does nothing. Repeated Delete strikes one
// character per press, as repeated Backspace does in the other direction.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { serializeOoxmlPart, paragraphTextOf } from '@docx-editor.dev/core/store';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { caretIn, openStory, PART_OF_STORY, savedParts } from './story-parity-harness.ts';
import { textboxDocx } from './textbox-editing-fixture.ts';
import { createDocxEditor } from '../docx-editor.ts';

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
  document.getSelection()?.removeAllRanges();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (inner: string) => `<w:p>${inner}</w:p>`;
const deletion = (text: string, author = 'Ann') =>
  `<w:del w:id="9" w:author="${author}"><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
const insertion = (text: string, author = 'Bob') =>
  `<w:ins w:id="8" w:author="${author}">${run(text)}</w:ins>`;

function mount(body: string, mode: 'suggest' | 'edit' = 'suggest') {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, docx(body), { author: 'Bob', scale: 1 });
  if (!opened.ok) throw new Error(opened.reason);
  mounted.push({ surface: opened.surface, container });
  const surface = opened.surface;
  surface.setEditingMode(mode);
  const ids = () => surface.session.paragraphIds();
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  return {
    surface,
    xml: () => serializeOoxmlPart(surface.session.part()),
    text: (index = 0) => paragraphTextOf(surface.session.part(), ids()[index]!),
    /** The caret as [paragraph index, offset]. */
    caret: () => {
      const { head } = surface.state().selection;
      return [ids().indexOf(head.paragraphId), head.offset];
    },
    place: (offset: number, index = 0) => {
      const paragraphId = ids()[index]!;
      surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
    },
    press: (key: string, init: KeyboardEventInit = {}) =>
      pages.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
      ),
  };
}

/** The deleted text of each `w:del`, in document order. */
function struck(xml: string): string[] {
  return [...xml.matchAll(/<w:delText[^>]*>([^<]*)<\/w:delText>/g)].map((match) => match[1]!);
}

describe('Delete in suggesting mode', () => {
  test('repeated Delete strikes one character per press and moves past it', () => {
    const host = mount(paragraph(run('Head tail')));
    host.place(1);
    host.press('Delete');
    expect(host.caret()).toEqual([0, 2]);
    host.press('Delete');
    host.press('Delete');
    expect(struck(host.xml())).toEqual(['ead']);
    expect(host.text()).toBe('Head tail');
    expect(host.caret()).toEqual([0, 4]);
  });

  test('one undo takes back the run of Deletes, and redo strikes it again', () => {
    const host = mount(paragraph(run('Head tail')));
    host.place(1);
    for (let i = 0; i < 3; i++) host.surface.deleteForward();
    host.surface.undo();
    expect(struck(host.xml())).toEqual([]);
    host.surface.redo();
    expect(struck(host.xml())).toEqual(['ead']);
  });

  test('Delete before deleted text steps over it, one character per press', () => {
    const host = mount(paragraph(run('Ab') + deletion('XY') + run('cd')));
    host.place(2);
    host.surface.deleteForward();
    host.surface.deleteForward();
    expect(host.caret()).toEqual([0, 4]);
    expect(struck(host.xml())).toEqual(['XY']);
    host.surface.deleteForward();
    expect(struck(host.xml())).toEqual(['XY', 'c']);
    expect(host.caret()).toEqual([0, 5]);
  });

  test('Delete at the end of a deletion strikes the next character', () => {
    const host = mount(paragraph(run('Ab') + deletion('XY', 'Bob') + run('cd')));
    host.place(4);
    host.surface.deleteForward();
    host.surface.deleteForward();
    expect(struck(host.xml()).join('')).toBe('XYcd');
    expect(host.caret()).toEqual([0, 6]);
  });

  test('your own insertion goes away, and the caret does not move', () => {
    const host = mount(paragraph(run('Ab') + insertion('XY') + run('cd')));
    host.place(2);
    host.surface.deleteForward();
    expect(host.text()).toBe('AbYcd');
    expect(host.caret()).toEqual([0, 2]);
    host.surface.deleteForward();
    expect(host.text()).toBe('Abcd');
    expect(host.caret()).toEqual([0, 2]);
    host.surface.deleteForward();
    expect(struck(host.xml())).toEqual(['c']);
    expect(host.caret()).toEqual([0, 3]);
  });

  test('right-to-left text strikes in logical order', () => {
    const host = mount(
      paragraph('<w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr><w:t>שלום עולם</w:t></w:r>')
    );
    host.place(1);
    host.surface.deleteForward();
    host.surface.deleteForward();
    expect(struck(host.xml())).toEqual(['לו']);
    expect(host.caret()).toEqual([0, 3]);
  });

  test('text in an inline content control is struck in turn', () => {
    const control =
      '<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr>' +
      `<w:sdtContent>${run('XY')}</w:sdtContent></w:sdt>`;
    const host = mount(paragraph(run('Ab') + control + run('cd')));
    host.place(2);
    for (let i = 0; i < 3; i++) host.surface.deleteForward();
    expect(struck(host.xml()).join('')).toBe('XYc');
    expect(host.caret()).toEqual([0, 5]);
  });

  test('an inline picture is struck as one character, and the caret moves past it', () => {
    const picture =
      '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
      '<wp:extent cx="228600" cy="114300"/><wp:docPr id="1" name="pic"/>' +
      '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"/>' +
      '</a:graphic></wp:inline></w:drawing></w:r>';
    const host = mount(paragraph(run('Ab') + picture + run('cd')));
    host.place(2);
    host.surface.deleteForward();
    expect(host.xml()).toMatch(/<w:del [^>]*><w:r><w:drawing>/);
    expect(host.caret()).toEqual([0, 3]);
    host.surface.deleteForward();
    expect(struck(host.xml())).toEqual(['c']);
    expect(host.caret()).toEqual([0, 4]);
  });

  test('Ctrl+Delete strikes the next word and moves past it', () => {
    const host = mount(paragraph(run('Head tail end')));
    host.place(0);
    host.surface.deleteWordForward();
    expect(host.caret()).toEqual([0, 4]);
    host.surface.deleteWordForward();
    expect(struck(host.xml())).toEqual(['Head tail']);
    expect(host.caret()).toEqual([0, 9]);
  });

  test('Delete at a paragraph end strikes the mark, and the next Delete reaches the next paragraph', () => {
    const host = mount(paragraph(run('Ab')) + paragraph(run('cd')));
    host.place(2);
    host.surface.deleteForward();
    expect(host.xml()).toContain('<w:rPr><w:del w:author="Bob"');
    expect(host.caret()).toEqual([1, 0]);
    host.surface.deleteForward();
    expect(struck(host.xml())).toEqual(['c']);
    expect(host.caret()).toEqual([1, 1]);
  });

  test('a mark another author deleted keeps its author, and Delete and Backspace step over it', () => {
    const struckMark =
      '<w:pPr><w:rPr><w:del w:id="3" w:author="Ann" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr>';
    const host = mount(paragraph(struckMark + run('Ab')) + paragraph(run('cd')));
    host.place(2);
    host.surface.deleteForward();
    expect(host.caret()).toEqual([1, 0]);
    host.surface.deleteBackward();
    expect(host.caret()).toEqual([0, 2]);
    expect(host.xml()).toContain('<w:del w:author="Ann"');
    expect(host.xml()).not.toContain('w:author="Bob"');
    host.surface.deleteForward();
    host.surface.deleteForward();
    expect(struck(host.xml())).toEqual(['c']);
  });

  test('a mark moved away is stepped over like a deleted one', () => {
    const movedMark =
      '<w:pPr><w:rPr><w:moveFrom w:id="4" w:author="Ann" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr>';
    const host = mount(paragraph(movedMark + run('Ab')) + paragraph(run('cd')));
    host.place(2);
    host.surface.deleteForward();
    expect(host.caret()).toEqual([1, 0]);
    expect(host.xml()).not.toContain('w:author="Bob"');
  });

  test('a deleted mark before a block content control steps into the control', () => {
    const struckMark = '<w:pPr><w:rPr><w:del w:id="3" w:author="Ann"/></w:rPr></w:pPr>';
    const control =
      '<w:sdt><w:sdtPr><w:id w:val="6"/></w:sdtPr>' +
      `<w:sdtContent>${paragraph(run('cd'))}</w:sdtContent></w:sdt>`;
    const host = mount(paragraph(struckMark + run('Ab')) + control);
    host.place(2);
    host.surface.deleteForward();
    expect(host.caret()).toEqual([1, 0]);
    host.surface.deleteForward();
    expect(struck(host.xml())).toEqual(['c']);
    expect(host.surface.state().lastRejection).toBeFalsy();
  });

  test('typing still waiting to land goes first, and Delete strikes the character after it', () => {
    const host = mount(paragraph(run('abcd')));
    host.place(1);
    host.surface.type('X');
    host.surface.deleteForward();
    expect(host.text()).toBe('aXbcd');
    expect(struck(host.xml())).toEqual(['b']);
    expect(host.caret()).toEqual([0, 3]);
  });

  test('in the proposed view, Delete across a struck mark moves into the next paragraph', () => {
    const struckMark = '<w:pPr><w:rPr><w:del w:id="3" w:author="Ann"/></w:rPr></w:pPr>';
    const host = mount(paragraph(struckMark + run('Ab')) + paragraph(run('cd')));
    host.surface.setRevisionDisplayMode('proposed');
    host.place(2);
    host.surface.deleteForward();
    host.surface.deleteForward();
    expect(struck(host.xml())).toEqual(['cd']);
    expect(host.caret()).toEqual([1, 2]);
  });

  test('Delete at the end of a table cell stays in the cell', () => {
    const cell = (inner: string) =>
      `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
    const table =
      '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr>${cell(paragraph(run('Ab')))}${cell(paragraph(run('cd')))}</w:tr></w:tbl>`;
    const host = mount(table + paragraph(run('z')));
    host.place(1);
    for (let i = 0; i < 3; i++) host.surface.deleteForward();
    expect(struck(host.xml())).toEqual(['b']);
    expect(host.caret()).toEqual([0, 2]);
  });

  test('Delete at the end of a table cell whose mark is already deleted stays in the cell', () => {
    const struckMark = '<w:pPr><w:rPr><w:del w:id="3" w:author="Ann"/></w:rPr></w:pPr>';
    const cell = (inner: string) =>
      `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
    const table =
      '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr>${cell(paragraph(struckMark + run('Ab')))}${cell(paragraph(run('cd')))}</w:tr></w:tbl>`;
    const host = mount(table + paragraph(run('z')));
    host.place(2);
    host.surface.deleteForward();
    host.surface.deleteForward();
    expect(host.caret()).toEqual([0, 2]);
    expect(struck(host.xml())).toEqual([]);
    expect(host.surface.state().lastRejection).toBeFalsy();
  });

  test('Ctrl+Backspace strikes the word before the caret and lands before it', () => {
    const host = mount(paragraph(run('Head tail')));
    host.place(9);
    host.surface.deleteWordBackward();
    expect(struck(host.xml())).toEqual(['tail']);
    expect(host.caret()).toEqual([0, 5]);
  });

  test('Backspace still strikes backward and moves before the struck text', () => {
    const host = mount(paragraph(run('Head tail')));
    host.place(4);
    for (let i = 0; i < 3; i++) host.surface.deleteBackward();
    expect(struck(host.xml())).toEqual(['ead']);
    expect(host.caret()).toEqual([0, 1]);
  });
});

describe('Delete in editing mode', () => {
  test('removes the characters and the caret stays', () => {
    const host = mount(paragraph(run('Head tail')), 'edit');
    host.place(1);
    for (let i = 0; i < 3; i++) host.press('Delete');
    expect(host.text()).toBe('H tail');
    expect(host.caret()).toEqual([0, 1]);
    host.surface.deleteWordForward();
    expect(host.text()).toBe('H');
    expect(host.caret()).toEqual([0, 1]);
    host.place(1);
    host.surface.deleteWordBackward();
    expect(host.text()).toBe('');
    expect(host.caret()).toEqual([0, 0]);
  });

  test('joins the next paragraph and the caret stays at the join', () => {
    const host = mount(paragraph(run('Ab')) + paragraph(run('cd')), 'edit');
    host.place(2);
    host.surface.deleteForward();
    expect(host.text()).toBe('Abcd');
    expect(host.caret()).toEqual([0, 2]);
  });
});

describe.each(['body', 'header', 'footer', 'footnote', 'endnote'] as const)(
  'Delete in suggesting mode in the %s',
  (story) => {
    test('strikes the next character on each press', async () => {
      const open = openStory(story);
      try {
        open.surface.setEditingMode('suggest');
        caretIn(open, 0); // After the first letter of "Alpha".
        for (let i = 0; i < 3; i++) open.surface.deleteForward();
        const paragraphId = open.paragraphIds[0]!;
        expect(open.surface.state().selection.head).toEqual({ paragraphId, offset: 4 });
        const parts = await savedParts(open);
        expect(struck(parts.get(PART_OF_STORY[story])!)).toEqual(['lph']);
      } finally {
        open.destroy();
      }
    });
  }
);

test('Delete in suggesting mode in a text box strikes the next character on each press', () => {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: textboxDocx(),
    author: 'Bob',
  });
  try {
    const surface = editor.surface!;
    const match = editor.findMatches('boxed needle')[0]!;
    expect(surface.setActiveScope(match.scope!)).toBe(true);
    surface.setEditingMode('suggest');
    const paragraphId = match.blockId;
    surface.setSelection({ anchor: { paragraphId, offset: 1 }, head: { paragraphId, offset: 1 } });
    for (let i = 0; i < 3; i++) surface.deleteForward();
    expect(surface.state().selection.head).toEqual({ paragraphId, offset: 4 });
    expect(struck(serializeOoxmlPart(surface.session.part()))).toEqual(['oxe']);
  } finally {
    editor.destroy();
  }
});
