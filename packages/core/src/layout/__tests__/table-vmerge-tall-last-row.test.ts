// A vertical merge whose content is taller than a page, in `w:cantSplit` rows.
//
// Before mode 15 a `w:cantSplit` row (ECMA-376 Part 1 §17.4.6) that no page holds stays whole
// on its fresh page and is clipped there. The last row of a `w:vMerge` group (§17.4.84) takes
// the merge's overflow, and it closes the merge, so it keeps whole the same way: the merged
// content does not continue on later pages.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { layoutSemanticDocument } from '../index.ts';
import type { SemanticLayout, TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const lines = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => p(`${prefix}${index}`)).join('');
const cell = (content: string, merge?: 'restart' | 'continue') =>
  `<w:tc><w:tcPr><w:tcW w:w="900" w:type="dxa"/>${
    merge === 'restart' ? '<w:vMerge w:val="restart"/>' : merge ? '<w:vMerge/>' : ''
  }</w:tcPr>${content}</w:tc>`;
const row = (cells: string, cantSplit: boolean) =>
  `<w:tr><w:trPr>${cantSplit ? '<w:cantSplit/>' : ''}</w:trPr>${cells}</w:tr>`;

/** Column 1 merges rows 0–2 around 20 lines; column 2 holds one line per row. */
function document(cantSplit: boolean) {
  const rows = [
    row(cell(lines('m', 20), 'restart') + cell(p('a')), cantSplit),
    row(cell(p(''), 'continue') + cell(p('b')), cantSplit),
    row(cell(p(''), 'continue') + cell(p('c')), cantSplit),
  ].join('');
  const table = `<w:tbl><w:tblPr><w:tblW w:w="1800" w:type="dxa"/><w:tblCellMar>${[
    'top',
    'bottom',
    'left',
    'right',
  ]
    .map((side) => `<w:${side} w:w="0" w:type="dxa"/>`)
    .join(
      ''
    )}</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="900"/><w:gridCol w:w="900"/></w:tblGrid>${rows}</w:tbl>`;
  const xml = `<w:document xmlns:w="${W}"><w:body>${p('before')}${table}${p('after')}</w:body></w:document>`;
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function layOut(cantSplit: boolean, compatibilityMode: number): SemanticLayout {
  return layoutSemanticDocument(document(cantSplit), 0, {
    compatibilityMode,
    geometry: { width: 120, height: 60, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    measurer: {
      measure: (text: string) => text.length * 4,
      lineMetrics: () => ({ height: 10, baseline: 8 }),
    },
  });
}

/** 1-based page of the first painted line with this text. */
function pageOf(layout: SemanticLayout, text: string): number | undefined {
  for (const [index, page] of layout.pages.entries()) {
    const found = (blocks: readonly unknown[]): boolean =>
      (blocks as { kind: string }[]).some((block) =>
        block.kind === 'paragraph'
          ? (block as { lines: { spans: { text: string }[] }[] }).lines.some(
              (line) => line.spans.map((span) => span.text).join('') === text
            )
          : block.kind === 'table' &&
            (block as TableFragmentRecord).rows.some((r) => r.cells.some((c) => found(c.blocks)))
      );
    if (found(page.fragments)) return index + 1;
  }
  return undefined;
}

test('before mode 15, the cantSplit row that closes a tall merge stays whole', () => {
  const layout = layOut(true, 14);
  expect(pageOf(layout, 'c')).toBe(2);
  // The merged overflow is clipped on that page; nothing of the table continues later.
  expect(pageOf(layout, 'after')).toBe(3);
  expect(layout.pages).toHaveLength(3);
});

test('rows that can split still carry the merged content onto later pages', () => {
  const layout = layOut(false, 14);
  expect(pageOf(layout, 'm19')).toBeGreaterThan(2);
  expect(pageOf(layout, 'after')).toBeGreaterThan(3);
});

test('mode 15 still splits the tall last row of the merge', () => {
  const layout = layOut(true, 15);
  expect(pageOf(layout, 'm19')).toBeGreaterThan(2);
  expect(layout.pages.length).toBeGreaterThan(3);
});
