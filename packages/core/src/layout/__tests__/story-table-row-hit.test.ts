// A hit in a header or footer table (`w:tbl`, ECMA-376 Part 1, 17.4.37) names the row that the
// point is on (`w:tr`, 17.4.78). A drag across the rows of such a table then selects the cell
// rectangle under the pointer.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { hitTestFragments } from '../semantic-hit-test.ts';
import { cellSelectionBetween } from '../semantic-cell-selection.ts';
import type { BlockFragmentRecord } from '../semantic-records.ts';
import { mountPaginatedSurface } from '../../editor/paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const HDR = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';
const FTR = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer';
const HDR_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
const FTR_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
const table = (prefix: string) =>
  '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr>${tc(`${prefix}1`)}${tc(`${prefix}2`)}</w:tr>` +
  `<w:tr>${tc(`${prefix}3`)}${tc(`${prefix}4`)}</w:tr></w:tbl>`;

function docx(): Uint8Array {
  const story = (tag: string, prefix: string) =>
    `<w:${tag} xmlns:w="${W}">${p('Story')}${table(prefix)}${p('End')}</w:${tag}>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        `<Override PartName="/word/header1.xml" ContentType="${HDR_TYPE}"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${FTR_TYPE}"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdH" Type="${HDR}" Target="header1.xml"/>` +
        `<Relationship Id="rIdF" Type="${FTR}" Target="footer1.xml"/></Relationships>`
    ),
    'word/header1.xml': strToU8(story('hdr', 'H')),
    'word/footer1.xml': strToU8(story('ftr', 'F')),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${p('Body')}${table('B')}${p('After')}` +
        '<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/>' +
        '<w:footerReference w:type="default" r:id="rIdF"/></w:sectPr></w:body></w:document>'
    ),
  });
}

/** The center of each cell of the first table in `fragments`, in the fragments' own space. */
function cellCenters(fragments: readonly BlockFragmentRecord[]) {
  const tableFragment = fragments.find((fragment) => fragment.kind === 'table');
  if (!tableFragment || tableFragment.kind !== 'table') throw new Error('no table');
  return tableFragment.rows.map((row) =>
    row.cells.map((cell) => ({
      x: cell.box.x + cell.box.width / 2,
      y: cell.box.y + cell.box.height / 2,
    }))
  );
}

describe('a hit in a header or footer table', () => {
  for (const story of ['header', 'footer'] as const) {
    test(`names the ${story} table row under the point`, () => {
      const result = mountPaginatedSurface(document.createElement('div'), docx(), { scale: 1 });
      if (!result.ok) throw new Error(result.reason);
      const layout = result.surface.layout();
      const fragments = layout.pages[0]![story]!.fragments;
      const centers = cellCenters(fragments);
      const at = (row: number, column: number) =>
        hitTestFragments(layout, 0, fragments, centers[row]![column]!)?.cell ?? null;
      expect(at(0, 0)?.rowIndex).toBe(0);
      expect(at(1, 0)?.rowIndex).toBe(1);
      expect(at(1, 1)?.rowIndex).toBe(1);
      // A drag from the second row's first cell to its last cell selects that row.
      const selection = cellSelectionBetween(layout, at(1, 0)!, at(1, 1)!);
      expect(selection?.rows).toEqual({ from: 1, to: 1 });
      expect(selection?.cellIds).toEqual([at(1, 0)!.cellId, at(1, 1)!.cellId]);
      // A drag from the first cell to the last cell selects all four cells.
      expect(cellSelectionBetween(layout, at(0, 0)!, at(1, 1)!)?.cellIds).toHaveLength(4);
    });
  }
});
