// Row moves and repeating header rows (`w:tblHeader`, `CT_OnOff`, ECMA-376 Part 1 §17.4.49).
// Header rows repeat only as a run that starts at the first row of the table, so a row move
// keeps that run whole: a body row never passes a header row, header rows move only among
// header rows, and rows that leave a table never land above another table's header rows.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { selectCellRectangle } from './paginated-surface-fixtures.ts';
import { paragraphTextOf } from '@docx-editor.dev/core/store';
import {
  serializeOoxmlPart,
  type OoxmlNode,
  type OoxmlPart,
} from '../../store/package/ooxml-tree.ts';
import {
  MOVE_BODY_ROWS_ABOVE_HEADER,
  MOVE_HEADER_ROWS_BELOW_BODY,
  MOVE_ROWS_INTO_HEADER_MERGE,
  planRowDrop,
  SUGGESTING_MOVE_BELOW_HEADER_REFUSAL,
} from '../table-move-plan.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STYLES_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
const GRID =
  '<w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
/** One row per label; an upper-case label is a header row, lower case a body row. */
const rows = (labels: string) =>
  [...labels]
    .map((label) => {
      const header = label === label.toUpperCase() ? '<w:trPr><w:tblHeader/></w:trPr>' : '';
      return `<w:tr>${header}<w:tc>${p(`${label}1`)}</w:tc><w:tc>${p(`${label}2`)}</w:tc></w:tr>`;
    })
    .join('');
const table = (labels: string, tblPr = GRID) => `<w:tbl>${tblPr}${rows(labels)}</w:tbl>`;

function docxOf(body: string, styles?: string): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}${p('after')}</w:body></w:document>`
    ),
  };
  if (styles) {
    files['word/_rels/document.xml.rels'] = strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${STYLES_REL}" Target="styles.xml"/></Relationships>`
    );
    files['word/styles.xml'] = strToU8(`<w:styles xmlns:w="${W}">${styles}</w:styles>`);
  }
  return zipSync(files);
}

function mount(body: string, styles?: string): DocxEditorInstance & Disposable {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docxOf(body, styles),
    author: 'Grace Hopper',
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  return Object.assign(editor, {
    [Symbol.dispose]: () => {
      editor.destroy();
      container.remove();
    },
  });
}

/** The first cell text of each row, table by table: `A b c | D e`. */
function tables(surface: PaginatedSurface): string {
  const xml = serializeOoxmlPart(surface.session.part());
  return [...xml.matchAll(/<w:tbl>([\s\S]*?)<\/w:tbl>/g)]
    .map(([, inner]) =>
      [...inner!.matchAll(/<w:tr\b[\s\S]*?<w:t>(\w+)1<\/w:t>/g)].map(([, label]) => label).join(' ')
    )
    .join(' | ');
}

function tableIdOf(part: OoxmlPart): string {
  const visit = (node: OoxmlNode): string | null => {
    if (node.kind === 'textValue') return null;
    if (node.kind === 'table') return node.id;
    for (const child of node.children) {
      const found = visit(child);
      if (found) return found;
    }
    return null;
  };
  return visit(part.root)!;
}

function rowIdsOf(part: OoxmlPart, tableId: string): string[] {
  const visit = (node: OoxmlNode): OoxmlNode | null => {
    if (node.kind === 'textValue') return null;
    if (node.id === tableId) return node;
    for (const child of node.children) {
      const found = visit(child);
      if (found) return found;
    }
    return null;
  };
  const found = visit(part.root);
  return found && found.kind !== 'textValue'
    ? found.children.filter((child) => child.kind === 'tableRow').map((child) => child.id)
    : [];
}

function caretIn(surface: PaginatedSurface, text: string): void {
  const id = surface.session
    .paragraphIds()
    .find((candidate) => paragraphTextOf(surface.session.part(), candidate) === text)!;
  surface.setSelection({
    anchor: { paragraphId: id, offset: 1 },
    head: { paragraphId: id, offset: 1 },
  });
}

describe('row moves keep header rows at the top of their table', () => {
  test('a body row stops below the header rows', () => {
    using editor = mount(table('ABcd'));
    const surface = editor.surface!;
    caretIn(surface, 'd1');
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(tables(surface)).toBe('A B d c');
    expect(editor.can({ type: 'moveRow', direction: 'up' })).toMatchObject({
      ok: false,
      reason: MOVE_BODY_ROWS_ABOVE_HEADER,
    });
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(false);
    expect(tables(surface)).toBe('A B d c');
  });

  test('header rows move among header rows and stop above the body rows', () => {
    using editor = mount(table('ABcd'));
    const surface = editor.surface!;
    caretIn(surface, 'A1');
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(true);
    expect(tables(surface)).toBe('B A c d');
    expect(editor.can({ type: 'moveRow', direction: 'down' })).toMatchObject({
      ok: false,
      reason: MOVE_HEADER_ROWS_BELOW_BODY,
    });
  });

  test('a header row stays in its table instead of leaving it at the top', () => {
    using editor = mount(p('before') + table('Abc'));
    const surface = editor.surface!;
    caretIn(surface, 'A1');
    expect(editor.can({ type: 'moveRow', direction: 'up' })).toMatchObject({
      ok: false,
      reason: MOVE_HEADER_ROWS_BELOW_BODY,
    });
  });

  test('a table of header rows only moves its rows as before', () => {
    using editor = mount(p('before') + table('AB'));
    const surface = editor.surface!;
    caretIn(surface, 'B1');
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(tables(surface)).toBe('B A');
  });

  test('a table without header rows moves its rows as before', () => {
    using editor = mount(table('abc'));
    const surface = editor.surface!;
    caretIn(surface, 'c1');
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(tables(surface)).toBe('c a b');
  });

  test('a header row from the table style counts as a header row', () => {
    const style =
      '<w:style w:type="table" w:styleId="Grid"><w:name w:val="Grid"/>' +
      '<w:tblStylePr w:type="firstRow"><w:trPr><w:tblHeader/></w:trPr></w:tblStylePr></w:style>';
    const tblPr =
      '<w:tblPr><w:tblStyle w:val="Grid"/><w:tblW w:w="0" w:type="auto"/><w:tblLook w:firstRow="1"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
    using editor = mount(table('abc', tblPr), style);
    const surface = editor.surface!;
    caretIn(surface, 'b1');
    expect(editor.can({ type: 'moveRow', direction: 'up' })).toMatchObject({
      ok: false,
      reason: MOVE_BODY_ROWS_ABOVE_HEADER,
    });
  });
});

describe('rows that leave a table keep clear of the next table header rows', () => {
  test('the last row moving down joins the next table below its header rows', () => {
    using editor = mount(table('Abc') + p('Heading') + table('Def'));
    const surface = editor.surface!;
    caretIn(surface, 'c1');
    expect(editor.exec({ type: 'moveRow', direction: 'down' })).toEqual({
      ok: true,
      changed: true,
    });
    expect(tables(surface)).toBe('A b | D c e f');
    // The caret stays in the moved row, and the next step continues through the body rows.
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(true);
    expect(tables(surface)).toBe('A b | D e c f');
    // Each step is one undo step.
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(tables(surface)).toBe('A b c | D e f');
  });

  test('the first body row moving up leaves past the header rows: the reverse step', () => {
    using editor = mount(table('Abc') + p('Heading') + table('Def'));
    const surface = editor.surface!;
    caretIn(surface, 'c1');
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(true);
    expect(tables(surface)).toBe('A b | D c e f');
    expect(editor.can({ type: 'moveRow', direction: 'up' })).toEqual({ ok: true });
    expect(editor.exec({ type: 'moveRow', direction: 'up' })).toEqual({ ok: true, changed: true });
    expect(tables(surface)).toBe('A b c | D e f');
    // The caret stays in the row, and one undo step takes back the whole reverse step.
    expect(
      paragraphTextOf(surface.session.part(), surface.state().selection.head.paragraphId)
    ).toBe('c1');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(tables(surface)).toBe('A b | D c e f');
  });

  test('a suggested reverse step proposes the row back above, past the header rows', () => {
    using editor = mount(table('Ab') + p('Heading') + table('Def'));
    const surface = editor.surface!;
    surface.setEditingMode('suggest');
    caretIn(surface, 'e1');
    const revision = surface.session.packageRevision();
    expect(editor.can({ type: 'moveRow', direction: 'up' })).toEqual({ ok: true });
    expect(editor.exec({ type: 'moveRow', direction: 'up' })).toEqual({ ok: true, changed: true });
    expect(surface.session.packageRevision()).not.toBe(revision);
    // The proposal lands after the last row of the table above; a moved-from copy stays.
    expect(tables(surface)).toBe('A b e | D e f');
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).toContain('<w:moveFrom');
    expect(xml).toContain('<w:moveTo');
  });

  test('a suggested reverse step of a row with its own pending insertion agrees with can()', () => {
    const inserted =
      '<w:tr><w:trPr><w:ins w:id="7" w:author="Grace Hopper" w:date="2026-01-01T00:00:00Z"/></w:trPr>' +
      `<w:tc>${p('e1')}</w:tc><w:tc>${p('e2')}</w:tc></w:tr>`;
    const headed = `<w:tbl>${GRID}${rows('D')}${inserted}${rows('f')}</w:tbl>`;
    using editor = mount(table('Ab') + p('Heading') + headed);
    const surface = editor.surface!;
    surface.setEditingMode('suggest');
    caretIn(surface, 'e1');
    expect(editor.can({ type: 'moveRow', direction: 'up' })).toEqual({ ok: true });
    expect(editor.exec({ type: 'moveRow', direction: 'up' })).toEqual({ ok: true, changed: true });
    // The author's own inserted row moves as it is, with no copy left behind.
    expect(tables(surface)).toBe('A b e | D f');
  });

  test('the first body row moving up forms a table above when no table is there', () => {
    using editor = mount(p('before') + table('ABcd'));
    const surface = editor.surface!;
    caretIn(surface, 'c1');
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(tables(surface)).toBe('c | A B d');
  });

  test('the last row still joins a following table without header rows at its top', () => {
    using editor = mount(table('Abc') + p('Heading') + table('def'));
    const surface = editor.surface!;
    caretIn(surface, 'c1');
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(true);
    expect(tables(surface)).toBe('A b | c d e f');
  });

  test('a marked row after a body row is a body row, so it lands below the next header rows', () => {
    // Row B is marked, but it follows body row a, so it does not repeat (17.4.49).
    using editor = mount(table('aBc') + p('Heading') + table('Def'));
    const surface = editor.surface!;
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 2, column: 1 });
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(true);
    expect(tables(surface)).toBe('a | D B c e f');
  });

  test('header rows of a header-only table join another header-only table at its top', () => {
    using editor = mount(table('AB') + p('Heading') + table('CD'));
    const surface = editor.surface!;
    caretIn(surface, 'B1');
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(true);
    expect(tables(surface)).toBe('A | B C D');
  });

  test('header rows moving up do not land after the body rows of the table above', () => {
    using editor = mount(table('ab') + p('Heading') + table('CD'));
    const surface = editor.surface!;
    caretIn(surface, 'C1');
    expect(editor.can({ type: 'moveRow', direction: 'up' })).toMatchObject({
      ok: false,
      reason: MOVE_HEADER_ROWS_BELOW_BODY,
    });
  });

  test('a body row moving up joins the table above after its last row', () => {
    using editor = mount(table('Ab') + p('Heading') + table('cd'));
    const surface = editor.surface!;
    caretIn(surface, 'c1');
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(tables(surface)).toBe('A b c | d');
  });

  test('suggesting mode keeps the same limits and proposes the move below the header rows', () => {
    using editor = mount(table('ABcd') + p('Heading') + table('Ef'));
    const surface = editor.surface!;
    surface.setEditingMode('suggest');
    caretIn(surface, 'c1');
    expect(editor.can({ type: 'moveRow', direction: 'up' })).toMatchObject({
      ok: false,
      reason: MOVE_BODY_ROWS_ABOVE_HEADER,
    });
    caretIn(surface, 'd1');
    expect(editor.exec({ type: 'moveRow', direction: 'down' })).toEqual({
      ok: true,
      changed: true,
    });
    // The proposal lands below the header row there, and the source keeps a moved-from copy.
    // Up again takes the proposal back past the header row, as one more step.
    expect(tables(surface)).toBe('A B c d | E d f');
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).toContain('<w:moveFrom');
    expect(xml).toContain('<w:moveTo');
    expect(editor.can({ type: 'moveRow', direction: 'up' })).toEqual({ ok: true });
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(tables(surface)).not.toContain('E d');
  });
});

describe('a row grip drop keeps the line between header and body rows', () => {
  function plan(labels: string, rowLabel: string, boundary: number) {
    using editor = mount(table(labels));
    const part = editor.surface!.session.part();
    const tableId = tableIdOf(part);
    const ids = rowIdsOf(part, tableId);
    const headers = new Set(ids.filter((_, index) => /[A-Z]/.test(labels[index]!)));
    return planRowDrop(
      { part, visualRtl: false, headerRowIds: () => headers },
      tableId,
      ids[labels.indexOf(rowLabel)]!,
      boundary
    );
  }

  test('a body row dropped among the header rows is refused', () => {
    expect(plan('ABcd', 'd', 1)).toMatchObject({ ok: false, reason: MOVE_BODY_ROWS_ABOVE_HEADER });
    expect(plan('ABcd', 'd', 2)).toMatchObject({ ok: true });
  });

  test('a header row dropped among the body rows is refused', () => {
    expect(plan('ABcd', 'A', 3)).toMatchObject({ ok: false, reason: MOVE_HEADER_ROWS_BELOW_BODY });
    expect(plan('ABcd', 'A', 2)).toMatchObject({ ok: true });
  });
});

describe('a move below the next table header rows is offered only when it can run', () => {
  const head = '<w:trPr><w:tblHeader/></w:trPr>';
  const cell = (content: string, tcPr = '') =>
    `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}${content}</w:tc>`;
  const tbl = (body: string) => `<w:tbl>${GRID}${body}</w:tbl>`;

  test('a suggested move of a row with a locked content control is refused', () => {
    const locked =
      '<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr>' +
      `<w:sdtContent>${p('L')}</w:sdtContent></w:sdt>`;
    using editor = mount(
      tbl(
        `<w:tr>${cell(p('a1'))}${cell(p('a2'))}</w:tr><w:tr>${cell(p('b1'))}${cell(locked)}</w:tr>`
      ) +
        p('Heading') +
        table('Ef')
    );
    const surface = editor.surface!;
    surface.setEditingMode('suggest');
    caretIn(surface, 'b1');
    const revision = surface.session.packageRevision();
    expect(editor.can({ type: 'moveRow', direction: 'down' })).toMatchObject({
      ok: false,
      reason: SUGGESTING_MOVE_BELOW_HEADER_REFUSAL,
    });
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(false);
    expect(surface.session.packageRevision()).toBe(revision);
  });

  test('a suggested row that left upward past the header rows can come back down', () => {
    using editor = mount(table('Ab') + p('Heading') + table('Def'));
    const surface = editor.surface!;
    surface.setEditingMode('suggest');
    caretIn(surface, 'e1');
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    const down = editor.can({ type: 'moveRow', direction: 'down' });
    expect(down).toEqual({ ok: true });
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(true);
    // The proposal is back below the header row of its own table.
    expect(tables(surface)).toMatch(/^A b \| D e/);
  });

  test('a header row that continues a merge refuses a row landing below it', () => {
    const source = tbl(
      `<w:tr>${cell(p('a1'))}${cell(p('a2'))}</w:tr><w:tr>${cell(p('b1'))}${cell(p('b2'))}</w:tr>`
    );
    const headed = tbl(
      `<w:tr>${head}${cell(p('H1'), '<w:vMerge/>')}${cell(p('H2'))}</w:tr>` +
        `<w:tr>${cell(p('y1'))}${cell(p('y2'))}</w:tr>`
    );
    using editor = mount(source + p('Heading') + headed);
    const surface = editor.surface!;
    caretIn(surface, 'b2');
    expect(editor.can({ type: 'moveRow', direction: 'down' })).toMatchObject({
      ok: false,
      reason: MOVE_ROWS_INTO_HEADER_MERGE,
    });
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(false);
  });

  test('a row whose merge the next table header row continues is refused', () => {
    const source = tbl(
      `<w:tr>${cell(p('a1'))}${cell(p('a2'))}</w:tr>` +
        `<w:tr>${cell(p('b1'), '<w:vMerge w:val="restart"/>')}${cell(p('b2'))}</w:tr>`
    );
    const headed = tbl(
      `<w:tr>${head}${cell(p('H1'), '<w:vMerge/>')}${cell(p('H2'))}</w:tr>` +
        `<w:tr>${cell(p('y1'))}${cell(p('y2'))}</w:tr>`
    );
    using editor = mount(source + p('Heading') + headed);
    const surface = editor.surface!;
    caretIn(surface, 'b2');
    expect(editor.can({ type: 'moveRow', direction: 'down' })).toMatchObject({
      ok: false,
      reason: MOVE_ROWS_INTO_HEADER_MERGE,
    });
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(false);
  });
});
