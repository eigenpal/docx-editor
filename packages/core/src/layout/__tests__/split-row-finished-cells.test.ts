// A row that breaks across pages (`w:tr`, 17.4.78; `w:cantSplit` absent, 17.4.6) sizes its
// remainder by the content that is left. A cell that ended on the earlier page keeps its
// padding but holds no line there, so it never makes the remainder taller.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const sized = (text: string, halfPoints: number) =>
  `<w:p><w:pPr><w:rPr><w:sz w:val="${halfPoints}"/></w:rPr></w:pPr><w:r><w:rPr><w:sz w:val="${halfPoints}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const rule = (side: string) => `<w:${side} w:val="single" w:sz="4"/>`;

function remainderHeights(columns: number): number[] {
  const finished = Array.from({ length: columns - 1 }, () => `<w:tc>${sized('Short', 22)}</w:tc>`);
  const lines = Array.from({ length: 5 }, (_, i) => sized(`Line ${i}`, 22)).join('');
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblBorders>` +
      ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(rule).join('') +
      `</w:tblBorders></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(columns)}</w:tblGrid>` +
      `<w:tr>${finished.join('')}<w:tc>${lines}${sized('Tail', 8)}</w:tc></w:tr>` +
      `</w:tbl>${sized('After', 22)}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  const result = layoutSemanticDocument(parsed.part, 0, {
    geometry: { width: 400, height: 51, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    measurer: createFixedMeasurer(4, 10),
    session: createLayoutSession(),
  });
  const heights: number[] = [];
  for (const page of result.pages.slice(1)) {
    for (const fragment of page.fragments) {
      if (fragment.kind !== 'table') continue;
      for (const row of fragment.rows) if (row.isContinuation) heights.push(row.box.height);
    }
  }
  return heights;
}

test('a cell that ended on the earlier page adds no line to the split row remainder', () => {
  const alone = remainderHeights(1);
  expect(alone).toHaveLength(1);
  // The remainder holds the small tail line between its 0.5pt top and bottom rules.
  expect(alone[0]!).toBeCloseTo(1 + (10 * 4) / 11, 6);
  expect(remainderHeights(3)).toEqual(alone);
});
