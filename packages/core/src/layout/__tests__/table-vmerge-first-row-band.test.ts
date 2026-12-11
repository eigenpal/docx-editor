// A merge headed in a table's first row, under the row's top border band (17.4.84 `w:vMerge`).
//
// A fragment's first row carries ONE top content band: the widest top border of any of its
// cells moves every cell down (`firstRowContentDeps`). A merge head whose own top border is
// `nil` (17.4.66 `w:tcBorders`, 17.4.74 `w:top`) still sits under its neighbors' band. The
// merge plan measures the head alone, so it must take that band from the whole row. Measured
// without it, the head overflows its span by the band, hands back a remainder, and the page
// breaks after the head row although every row of the merge fits the page.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { PageGeometry, SemanticLayout, TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const PAGE: PageGeometry = {
  width: 400,
  height: 600,
  margin: { top: 20, right: 20, bottom: 20, left: 20 },
};

function loadPart(bodyXml: string): OoxmlPart {
  const xml = `<w:document xmlns:w="${W}"><w:body>${bodyXml}</w:body></w:document>`;
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!result.ok) throw new Error(`part read failed: ${result.reason}`);
  return result.part;
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (content: string, tcPr = '') => `<w:tc><w:tcPr>${tcPr}</w:tcPr>${content}</w:tc>`;
const ROW_PR = '<w:trPr><w:cantSplit/><w:trHeight w:val="300"/></w:trPr>';

/** A thick grid, so the first row's top band is several points tall. */
const GRID =
  '<w:tblPr><w:tblBorders>' +
  ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((side) => `<w:${side} w:val="single" w:sz="24" w:color="000000"/>`)
    .join('') +
  '</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="4000"/></w:tblGrid>';

function layoutMerge(headTopBorder: string): SemanticLayout {
  // The merged text is taller than the three rows it covers, so the span takes its surplus.
  const merged = Array.from({ length: 12 }, (_, index) => p(`M${index}`)).join('');
  const head = `<w:vMerge w:val="restart"/>${headTopBorder}`;
  const rows = [
    `<w:tr>${ROW_PR}${tc(merged, head)}${tc(p('R0'))}</w:tr>`,
    `<w:tr>${ROW_PR}${tc(p(''), '<w:vMerge/>')}${tc(p('R1'))}</w:tr>`,
    `<w:tr>${ROW_PR}${tc(p(''), '<w:vMerge/>')}${tc(p('R2'))}</w:tr>`,
  ].join('');
  const part = loadPart(`<w:tbl>${GRID}${rows}</w:tbl>${p('after')}`);
  return layoutSemanticDocument(part, 0, { measurer: createFixedMeasurer(), geometry: PAGE });
}

function tablePages(result: SemanticLayout): number[] {
  return result.pages.flatMap((page, index) =>
    page.fragments.some((fragment): fragment is TableFragmentRecord => fragment.kind === 'table')
      ? [index]
      : []
  );
}

function rowCountOnFirstPage(result: SemanticLayout): number {
  const table = result.pages[0]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  );
  return table?.rows.length ?? 0;
}

describe('a merge head without a top border in the first row', () => {
  test('keeps every merged row on the page that holds them', () => {
    const result = layoutMerge('<w:tcBorders><w:top w:val="nil"/></w:tcBorders>');
    expect(tablePages(result)).toEqual([0]);
    expect(rowCountOnFirstPage(result)).toBe(3);
  });

  test('places as a head that shares its neighbors top border', () => {
    const result = layoutMerge('');
    expect(tablePages(result)).toEqual([0]);
    expect(rowCountOnFirstPage(result)).toBe(3);
  });
});
