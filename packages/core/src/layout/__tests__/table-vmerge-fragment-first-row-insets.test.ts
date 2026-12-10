// A vertical merge (17.4.84 `w:vMerge`) whose head row opens a continuation page. The cell
// beside the merge head draws a 3pt top rule, so the row moves every cell down by that rule
// when it opens the fragment. The merge plan probes the head alone, so it must take those
// opening insets from the whole authored row, or the row comes out shorter than the cells it
// lays out and the merge splits away from the page that opens with it.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const cell = (text: string, tcPr = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="2500" w:type="dxa"/>${tcPr}</w:tcPr>` +
  (text
    ? text
        .split('|')
        .map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`)
        .join('')
    : '<w:p/>') +
  '</w:tc>';

/** A 620pt exact row fills page 1; the merge below it cannot fit and opens page 2. */
const BODY =
  '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="2500"/><w:gridCol w:w="2500"/></w:tblGrid>' +
  `<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="12400"/></w:trPr>${cell('Filler')}${cell('')}</w:tr>` +
  '<w:tr><w:trPr><w:cantSplit/></w:trPr>' +
  cell('Merged1|Merged2|Merged3', '<w:vMerge w:val="restart"/>') +
  cell(
    'Beside',
    '<w:tcBorders><w:top w:val="single" w:sz="24" w:space="0" w:color="000000"/></w:tcBorders>'
  ) +
  '</w:tr>' +
  `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cell('', '<w:vMerge/>')}${cell('Below')}</w:tr>` +
  `<w:tr>${cell('After')}${cell('')}</w:tr>` +
  '</w:tbl><w:p/>' +
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';

function layout(): SemanticLayout {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${BODY}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return layoutSemanticDocument(result.part, 0, { measurer: createFixedMeasurer() });
}

/** The page each text lands on, by its first appearance. */
function pagesOf(layout: SemanticLayout, texts: readonly string[]): Record<string, number> {
  const found: Record<string, number> = {};
  layout.pages.forEach((page, index) => {
    const json = JSON.stringify(page);
    for (const text of texts)
      if (found[text] === undefined && json.includes(`"${text}"`)) found[text] = index + 1;
  });
  return found;
}

describe('a merge whose head row opens a continuation page', () => {
  test('keeps every merged cell, its neighbours and the rows below on that page', () => {
    expect(pagesOf(layout(), ['Merged1', 'Merged3', 'Beside', 'Below', 'After'])).toEqual({
      Merged1: 2,
      Merged3: 2,
      Beside: 2,
      Below: 2,
      After: 2,
    });
  });
});
