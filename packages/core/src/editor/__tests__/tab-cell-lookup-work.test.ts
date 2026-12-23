// Tab first asks whether the caret is in a table cell. Only a w:tc (CT_Tc, ECMA-376 Part 1
// §17.4.65) that holds the w:p (CT_P, §17.3.1.22) puts it there, so the answer outside a table
// must not read the pages of the layout. The same holds in a w:hdr (CT_HdrFtr, §17.10.4) and in
// a w:footnote (CT_FtnEdn, §17.11.10). Inside a cell the layout keeps the final word.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { tableColumnDividerResizeTargetFrom } from '../../layout/table-interaction-targets.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { createKeyDownHandler } from '../surface-input.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const p = (text: string, pPr = '') =>
  `<w:p>${pPr && `<w:pPr>${pPr}</w:pPr>`}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const table = (name: string) =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  [1, 2]
    .map(
      (row) => `<w:tr><w:tc>${p(`${name}a${row}`)}</w:tc><w:tc>${p(`${name}b${row}`)}</w:tc></w:tr>`
    )
    .join('') +
  '</w:tbl>';

/** Each page holds one table and one body paragraph. The header and the note hold both too. */
function documentWith(pages: number): Uint8Array {
  const story = (name: string) => p(name) + table(name) + p(`${name} end`);
  const body = Array.from({ length: pages }, (_, i) => {
    const pageBreak = i ? '<w:pageBreakBefore/>' : '';
    return p(`page${i}`, pageBreak) + table(`t${i}`);
  }).join('');
  const parts = ['header', 'footnotes'];
  const files: Record<string, string> = {
    '[Content_Types].xml':
      `<Types xmlns="${PKG}/content-types"><Default Extension="rels" ` +
      'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
      parts
        .map((n) => `<Override PartName="/word/${n}.xml" ContentType="${TYPE}.${n}+xml"/>`)
        .join('') +
      '</Types>',
    '_rels/.rels':
      `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" ` +
      `Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels':
      `<Relationships xmlns="${PKG}/relationships">` +
      parts.map((n) => `<Relationship Id="${n}" Type="${R}/${n}" Target="${n}.xml"/>`).join('') +
      '</Relationships>',
    'word/document.xml':
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}` +
      '<w:p><w:r><w:t>last</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>' +
      '<w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr>' +
      '</w:body></w:document>',
    'word/header.xml': `<w:hdr xmlns:w="${W}">${story('head')}</w:hdr>`,
    'word/footnotes.xml':
      `<w:footnotes xmlns:w="${W}"><w:footnote w:id="2">${story('note')}</w:footnote>` +
      '</w:footnotes>',
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

const open: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor, container } of open.splice(0)) {
    editor.destroy();
    container.remove();
  }
});

/** Count reads of the layout's pages by the cell lookups while `run` runs. */
function cellLookupPageReads(pages: readonly unknown[], run: () => void): number {
  let reads = 0;
  const slots = pages.map((_, i) => Object.getOwnPropertyDescriptor(pages, i)!);
  slots.forEach((slot, i) =>
    Object.defineProperty(pages, i, {
      configurable: true,
      enumerable: slot.enumerable,
      get() {
        if (/semantic-cell-selection|table-caret-context/.test(new Error().stack ?? '')) reads += 1;
        return slot.value;
      },
    })
  );
  try {
    run();
  } finally {
    slots.forEach((slot, i) => Object.defineProperty(pages, i, slot));
  }
  return reads;
}

function mount(pages: number) {
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: documentWith(pages), fonts: [] });
  open.push({ editor, container });
  const surface = editor.surface!;
  expect(surface.layout().pages.length).toBeGreaterThanOrEqual(pages);
  const parts = () => [...surface.session.currentPackage().parts.values()];
  /** The paragraph id of `text`, in any story. */
  const idOf = (text: string): string => {
    for (const part of parts()) {
      const stack = [part.root as { kind: string; id: string; children?: unknown; value?: string }];
      while (stack.length > 0) {
        const node = stack.pop()!;
        const children = (node.children ?? []) as typeof stack;
        const read = (at: (typeof stack)[number]): string =>
          at.value ?? ((at.children ?? []) as typeof stack).map(read).join('');
        if (node.kind === 'paragraph' && read(node) === text) return node.id;
        stack.push(...children);
      }
    }
    throw new Error(`no paragraph reads ${text}`);
  };
  const caret = (text: string, offset = text.length) => {
    const position = { paragraphId: idOf(text), offset };
    surface.setSelection({ anchor: position, head: position });
  };
  const key = (name: string, keys: Partial<KeyboardEvent> = {}) =>
    cellLookupPageReads(surface.layout().pages, () =>
      createKeyDownHandler(surface)({
        key: name,
        preventDefault: () => {},
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        ...keys,
      } as KeyboardEvent)
    );
  const xmlOf = (name: string) =>
    serializeOoxmlPart(surface.session.currentPackage().parts.get(`/word/${name}.xml`)!);
  return { editor, surface, idOf, caret, key, xmlOf };
}

for (const pages of [2, 8]) {
  test(`Tab outside a table reads no page to look for a cell, on ${pages} pages`, () => {
    const { editor, surface, idOf, caret, key, xmlOf } = mount(pages);
    const tabs = () => xmlOf('document').match(/<w:tab\/>/g)?.length ?? 0;
    const target = `page${pages - 1}`;
    const id = idOf(target);
    const caretOffset = () => {
      expect(surface.state().selection.head.paragraphId).toBe(id);
      return surface.state().selection.head.offset;
    };

    // The first Tab, a repeated Tab, and a Tab on the layout that typing publishes.
    caret(target);
    expect(key('Tab')).toBe(0);
    expect([tabs(), caretOffset()]).toEqual([1, target.length + 1]);
    expect(key('Tab')).toBe(0);
    surface.type('x');
    expect(key('Tab')).toBe(0);
    expect([tabs(), caretOffset()]).toEqual([3, target.length + 4]);
    // The other keys that ask the same question.
    expect(key('Tab', { ctrlKey: true })).toBe(0);
    expect(tabs()).toBe(4);
    expect(key('Tab', { shiftKey: true })).toBe(0);
    expect(caretOffset()).toBe(target.length + 5);

    // Undo gives the text back, and a selected paragraph takes an indent instead of a tab.
    while (tabs() > 0) expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    surface.setSelection({
      anchor: { paragraphId: id, offset: 0 },
      head: { paragraphId: id, offset: target.length },
    });
    expect(key('Tab')).toBe(0);
    expect(tabs()).toBe(0);
    expect(xmlOf('document')).toContain('w:firstLine="720"');
  });

  test(`Tab in a cell still reaches the next cell, on ${pages} pages`, () => {
    const { editor, surface, idOf, caret, key } = mount(pages);
    const selected = (text: string) => ({
      anchor: { paragraphId: idOf(text), offset: 0 },
      head: { paragraphId: idOf(text), offset: text.length },
    });
    // The control for the counter: this lookup does read the pages.
    caret('t0a1');
    expect(key('Tab')).toBeGreaterThanOrEqual(pages);
    expect(surface.state().selection).toEqual(selected('t0b1'));

    // A new layout with other column widths, after a Tab outside the table.
    caret('last', 2);
    key('Tab');
    const fragment = surface
      .layout()
      .pages.flatMap((page) => page.fragments)
      .find((block) => block.kind === 'table')!;
    if (fragment.kind !== 'table') throw new Error('no table');
    const row = fragment.rows[0]!;
    const target = tableColumnDividerResizeTargetFrom(
      surface.layout().revision,
      { table: fragment, row, rowIndex: 0 },
      row.cells[0]!.gridColumnId!,
      row.cells[1]!.gridColumnId!
    )!;
    const before = surface.layout();
    expect(
      editor.exec({
        type: 'commitTableColumnDividerResize',
        target,
        leftWidthTwips: 1200,
        rightWidthTwips: 2800,
      }).ok
    ).toBe(true);
    expect(surface.layout()).not.toBe(before);
    caret('t0b1');
    key('Tab');
    expect(surface.state().selection).toEqual(selected('t0a2'));
    key('Tab', { shiftKey: true });
    expect(surface.state().selection).toEqual(selected('t0b1'));
  });
}

test('Tab in a header and in a note answers from the part that holds the caret', () => {
  const { surface, idOf, caret, key, xmlOf } = mount(4);
  for (const [name, part] of [
    ['head', 'header'],
    ['note', 'footnotes'],
  ] as const) {
    const entered =
      part === 'header'
        ? surface.enterHeaderFooter({ rId: 'header' })
        : surface.enterNote('footnote:2');
    expect(entered).toBe(true);
    caret(name);
    surface.type('x');
    expect(key('Tab')).toBe(0);
    expect(xmlOf(part)).toContain('<w:tab/>');
    caret(`${name}a1`);
    expect(key('Tab')).toBeGreaterThan(0);
    expect(surface.state().selection.head).toEqual({
      paragraphId: idOf(`${name}b1`),
      offset: `${name}b1`.length,
    });
  }
});
