// A floating table (`w:tblpPr`, CT_TblPPr, ECMA-376 Part 1, 17.4.57) in a header or a footer
// that states a table indent (`w:tblInd`, CT_TblWidth, 17.4.50) and reaches into the body area.
//
// Before compatibility mode 15 the indent is part of the table's positioning frame
// (`layout/table-float-frame.ts`): a left-aligned table starts the indent later, and body text
// wraps around the frame. From mode 15 on the indent does nothing.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import type { PageRecord } from '../../layout/semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const ML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** A 100pt table, 60pt high, at page y 150pt, 9pt from text on its left and its right. */
function headerTable(xSpec: 'left' | 'right', indent: number): string {
  return (
    '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="page" ' +
    `w:horzAnchor="margin" w:tblpXSpec="${xSpec}" w:tblpY="3001"/>` +
    `<w:tblW w:w="2000" w:type="dxa"/><w:tblInd w:w="${indent}" w:type="dxa"/>` +
    '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/>' +
    '<w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:val="1200" w:hRule="exact"/></w:trPr><w:tc><w:tcPr>' +
    '<w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc>' +
    '</w:tr></w:tbl><w:p><w:r><w:t>Header</w:t></w:r></w:p>'
  );
}

const BODY = Array.from({ length: 200 }, (_, index) => `word${index % 10}`).join(' ');

type Part = 'header' | 'footer';

function docx(story: string, mode: number, part: Part = 'header'): Uint8Array {
  const tag = part === 'header' ? 'hdr' : 'ftr';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${ML}.document.main+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${ML}.settings+xml"/>` +
        `<Override PartName="/word/${part}1.xml" ContentType="${ML}.${part}+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${PKG}"><Relationship Id="rS" Type="${R}/settings" Target="settings.xml"/>` +
        `<Relationship Id="rH" Type="${R}/${part}" Target="${part}1.xml"/></Relationships>`
    ),
    'word/settings.xml': strToU8(
      `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
        `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`
    ),
    [`word/${part}1.xml`]: strToU8(`<w:${tag} xmlns:w="${W}" xmlns:r="${R}">${story}</w:${tag}>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
        `<w:p><w:r><w:t xml:space="preserve">${BODY}</w:t></w:r></w:p>` +
        `<w:sectPr><w:${part}Reference w:type="default" r:id="rH"/>` +
        '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" ' +
        'w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>'
    ),
  });
}

/** The header table's left edge on the sheet, and the text extent of the body lines beside it. */
function measure(xSpec: 'left' | 'right', indent: number, mode: number, part: Part = 'header') {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, docx(headerTable(xSpec, indent), mode, part), {
    scale: 1,
  });
  if (!opened.ok) throw new Error(opened.reason);
  try {
    const page: PageRecord = opened.surface.layout().pages[0]!;
    const header = page[part]!;
    const table = header.fragments.find((fragment) => fragment.kind === 'table')!;
    const tableLeft = header.box.x + table.box.x - page.box.x;
    const beside = page.fragments
      .flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
      .filter((line) => {
        const top = page.contentBox.y + line.box.y - page.box.y;
        return top >= 150 && top + line.box.height <= 210;
      });
    if (beside.length === 0) throw new Error('no body line beside the header table');
    const edges = beside.map((line) => {
      const words = line.spans.filter((span) => span.text.trim() !== '');
      const left = page.contentBox.x - page.box.x + line.box.x;
      return [left + words[0]!.box.x, left + words.at(-1)!.box.x + words.at(-1)!.box.width];
    });
    return {
      tableLeft: Math.round(tableLeft * 100) / 100,
      textLeft: Math.round(Math.min(...edges.map((edge) => edge[0]!)) * 100) / 100,
      textRight: Math.round(Math.max(...edges.map((edge) => edge[1]!)) * 100) / 100,
    };
  } finally {
    opened.surface.destroy();
    container.remove();
  }
}

describe('a floating header or footer table with a table indent before compatibility mode 15', () => {
  test('a left-aligned table and the body text on its right move by the indent', () => {
    const plain = measure('left', 0, 14);
    const indented = measure('left', 400, 14);
    expect(indented.tableLeft).toBeCloseTo(plain.tableLeft + 20, 2);
    expect(indented.textLeft).toBeCloseTo(plain.textLeft + 20, 2);
  });

  test('a right-aligned table stays and the body text on its left ends the indent sooner', () => {
    const plain = measure('right', 0, 14);
    const indented = measure('right', 400, 14);
    expect(indented.tableLeft).toBeCloseTo(plain.tableLeft, 2);
    // The band starts 9pt and 29pt before the table.
    expect(plain.textRight).toBeLessThanOrEqual(plain.tableLeft - 9 + 0.01);
    expect(plain.textRight).toBeGreaterThan(plain.tableLeft - 29);
    expect(indented.textRight).toBeLessThanOrEqual(plain.tableLeft - 29 + 0.01);
  });

  test('a negative indent moves a left-aligned table and the body text left', () => {
    const plain = measure('left', 0, 14);
    const indented = measure('left', -100, 14);
    expect(indented.tableLeft).toBeCloseTo(plain.tableLeft - 5, 2);
    expect(indented.textLeft).toBeCloseTo(plain.textLeft - 5, 2);
  });

  test('a footer table frames the body text the same way', () => {
    const plain = measure('left', 0, 14, 'footer');
    const indented = measure('left', 400, 14, 'footer');
    expect(indented.tableLeft).toBeCloseTo(plain.tableLeft + 20, 2);
    expect(indented.textLeft).toBeCloseTo(plain.textLeft + 20, 2);
    const right = measure('right', 400, 14, 'footer');
    expect(right.tableLeft).toBeCloseTo(measure('right', 0, 14, 'footer').tableLeft, 2);
    expect(right.textRight).toBeLessThanOrEqual(right.tableLeft - 29 + 0.01);
  });

  test('control: mode 15 keeps the table and the body text where they are', () => {
    for (const xSpec of ['left', 'right'] as const)
      expect(measure(xSpec, 400, 15)).toEqual(measure(xSpec, 0, 15));
  });
});
