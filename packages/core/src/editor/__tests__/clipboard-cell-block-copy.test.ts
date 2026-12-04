// A copied cell rectangle travels as a table of its cells: the table, row, and cell
// properties, and the grid columns the cells cover (ECMA-376 Part 1: CT_Tbl 17.4.37,
// CT_Row 17.4.78, CT_Tc 17.4.65). Other stories keep the grid text and a plain HTML table.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { readOoxmlPackage, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { cellAddressAt, cellSelectionBetween } from '../../layout/semantic-cell-selection.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { fragmentFromHtml } from '../clipboard-fragment-codec.ts';
import type { PaginatedSurface } from '../paginated-surface-contract.ts';
import { mount, putCaret } from './paginated-surface-fixtures.ts';

afterEach(() => {
  document.getSelection()?.removeAllRanges();
});

const WIDTHS = [2000, 3000, 4000];

function cell(text: string, width: number, extra = ''): string {
  return (
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${extra}</w:tcPr>` +
    `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:tc>`
  );
}

const SHADED =
  '<w:tcBorders><w:bottom w:val="double" w:sz="12" w:space="0" w:color="0070C0"/></w:tcBorders>' +
  '<w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>';

function gridTable(): string {
  let rows = '';
  for (let r = 1; r <= 3; r += 1) {
    let cells = '';
    for (let c = 0; c < 3; c += 1)
      cells += cell(`${'ABC'[c]}${r}`, WIDTHS[c]!, r === 2 && c === 1 ? SHADED : '');
    rows += `<w:tr><w:trPr><w:trHeight w:val="600"/></w:trPr>${cells}</w:tr>`;
  }
  return (
    '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>' +
    '<w:top w:val="single" w:sz="8" w:space="0" w:color="00B050"/>' +
    '<w:insideV w:val="single" w:sz="8" w:space="0" w:color="00B050"/></w:tblBorders>' +
    '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
    WIDTHS.map((w) => `<w:gridCol w:w="${w}"/>`).join('') +
    `</w:tblGrid>${rows}</w:tbl>`
  );
}

function paragraphWithText(surface: PaginatedSurface, text: string): string {
  for (const id of surface.session.paragraphIds())
    if (paragraphTextFromLayout(surface.layout(), id) === text) return id;
  throw new Error(`no paragraph ${text}`);
}

function selectCells(surface: PaginatedSurface, from: string, to: string): void {
  const layout = surface.layout();
  const anchor = cellAddressAt(layout, paragraphWithText(surface, from))!;
  const head = cellAddressAt(layout, paragraphWithText(surface, to))!;
  surface.setCellSelection(cellSelectionBetween(layout, anchor, head));
  expect(surface.state().cellSelection).not.toBeNull();
}

function fragmentDocument(html: string): string {
  const fragment = fragmentFromHtml(html);
  expect(fragment).not.toBeNull();
  const read = readOoxmlPackage(fragment!.bytes);
  if (!read.ok) throw new Error(read.reason);
  return serializeOoxmlPart(read.package.parts.get(read.package.mainDocumentPart)!);
}

describe('cell rectangle copy', () => {
  test('carries a table of the selected cells with their formatting', () => {
    const { surface } = mount(`<w:p><w:r><w:t>Before</w:t></w:r></w:p>${gridTable()}<w:p/>`);
    selectCells(surface, 'B2', 'C3');
    const flavours = surface.copyFlavours();
    expect(flavours.text).toBe('B2\tC2\nB3\tC3');
    const xml = fragmentDocument(flavours.html!);
    expect(xml.match(/<w:tbl>/g)?.length).toBe(1);
    expect(xml).toContain('<w:tblW w:type="dxa" w:w="9000"/>');
    expect(xml).toContain('w:color="00B050"');
    expect(xml).toContain('<w:gridCol w:w="3000"/><w:gridCol w:w="4000"/></w:tblGrid>');
    expect(xml).not.toContain('<w:gridCol w:w="2000"/>');
    expect(xml).toContain('w:fill="FFFF00"');
    expect(xml).toContain('w:sz="12" w:val="double"');
    expect(xml.match(/<w:trHeight w:val="600"\/>/g)?.length).toBe(2);
    for (const text of ['B2', 'C2', 'B3', 'C3']) expect(xml).toContain(`<w:t>${text}</w:t>`);
    for (const text of ['A1', 'A2', 'B1', 'A3']) expect(xml).not.toContain(`<w:t>${text}</w:t>`);
    // Other applications read the visible HTML: a table with borders and widths.
    expect(flavours.html).toContain('<table');
    expect(flavours.html).toContain('background-color:#ffff00');
    expect(flavours.html).toContain('border-bottom:1.5pt double #0070c0');
    expect(flavours.html).toContain('width:200pt');
    surface.destroy();
  });

  test('pastes back as a table at a caret, in one undo step', () => {
    const { surface } = mount(`<w:p><w:r><w:t>Before</w:t></w:r></w:p>${gridTable()}<w:p/>`);
    selectCells(surface, 'B2', 'C3');
    const flavours = surface.copyFlavours();
    const target = mount('<w:p><w:r><w:t>Start</w:t></w:r></w:p>');
    putCaret(target.surface, 5);
    const before = serializeOoxmlPart(target.surface.session.part());
    expect(target.surface.pasteRich(flavours.text, flavours.html)).toBe(true);
    const after = serializeOoxmlPart(target.surface.session.part());
    expect(after.match(/<w:tbl>/g)?.length).toBe(1);
    expect(after.match(/<w:tc>/g)?.length).toBe(4);
    expect(after).toContain('w:fill="FFFF00"');
    expect(after).toContain('<w:tcW w:type="dxa" w:w="4000"/>');
    target.surface.undo();
    expect(serializeOoxmlPart(target.surface.session.part())).toBe(before);
    surface.destroy();
    target.surface.destroy();
  });

  test('recounts the grid columns a row skips before its cells', () => {
    const table =
      '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid>' +
      '<w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr>${cell('A1', 2000)}${cell('B1', 2000)}${cell('C1', 2000)}</w:tr>` +
      '<w:tr><w:trPr><w:gridBefore w:val="1"/><w:wBefore w:w="2000" w:type="dxa"/></w:trPr>' +
      `${cell('B2', 2000)}${cell('C2', 2000)}</w:tr></w:tbl>`;
    const { surface } = mount(`<w:p/>${table}<w:p/>`);
    selectCells(surface, 'B1', 'C2');
    const xml = fragmentDocument(surface.copyFlavours().html!);
    expect(xml).toContain('<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>');
    expect(xml).not.toContain('gridBefore');
    expect(xml).not.toContain('wBefore');
    expect(xml.match(/<w:tc>/g)?.length).toBe(4);
    surface.destroy();
  });

  test('keeps the continuation cells of a vertical merge in the rectangle', () => {
    const table =
      '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid>' +
      '<w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr>${cell('A1', 2000)}${cell('B1', 2000, '<w:vMerge w:val="restart"/>')}${cell('C1', 2000)}</w:tr>` +
      `<w:tr>${cell('A2', 2000)}${cell('', 2000, '<w:vMerge/>')}${cell('C2', 2000)}</w:tr>` +
      `<w:tr>${cell('A3', 2000)}${cell('B3', 2000)}${cell('C3', 2000)}</w:tr></w:tbl>`;
    const { surface } = mount(`<w:p/>${table}<w:p/>`);
    selectCells(surface, 'A1', 'C2');
    const xml = fragmentDocument(surface.copyFlavours().html!);
    expect(xml.match(/<w:tc>/g)?.length).toBe(6);
    expect(xml).toContain('<w:vMerge w:val="restart"/>');
    expect(xml).toContain('<w:vMerge/>');
    expect(xml).not.toContain('<w:t>A3</w:t>');
    surface.destroy();
  });

  test('a rectangle that starts after column 1 drops the columns before it', () => {
    const { surface } = mount(`<w:p/>${gridTable()}<w:p/>`);
    selectCells(surface, 'C1', 'C3');
    const xml = fragmentDocument(surface.copyFlavours().html!);
    expect(xml).toContain('<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>');
    expect(xml.match(/<w:tc>/g)?.length).toBe(3);
    expect(xml).not.toContain('gridBefore');
    surface.destroy();
  });
});
