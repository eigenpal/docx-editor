/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// A suggested table column marks one cell in each row, and one card decides them all. The card
// must not read as if it decides one cell.

import { describe, expect, test } from 'bun:test';
import { createT, en } from '@docx-editor.dev/i18n';
import { readOoxmlPart, revisionItemsOf } from '@docx-editor.dev/core/store';
import { revisionItemLabel } from '../react/review-labels.ts';
import { revisionItemLabel as vueRevisionItemLabel } from '../vue/review-labels.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const SIGNED = 'w:id="7" w:author="Ada" w:date="2026-01-01T00:00:00Z"';
const PARAGRAPH = '<w:p><w:r><w:t>text</w:t></w:r></w:p>';

const cell = (mark = '', content = PARAGRAPH): string =>
  `<w:tc><w:tcPr>${mark}</w:tcPr>${content}</w:tc>`;
const row = (cells: string, mark = ''): string =>
  `<w:tr>${mark ? `<w:trPr>${mark}</w:trPr>` : ''}${cells}</w:tr>`;

function labelsOf(rows: string): string[] {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/>` +
      `<w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>${PARAGRAPH}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return revisionItemsOf(result.part).flatMap((item) => {
    if (item.kind !== 'revision') return [];
    const label = revisionItemLabel(item, createT(en));
    expect(vueRevisionItemLabel(item, createT(en))).toBe(label);
    return [label];
  });
}

describe('a card names one table cell or several', () => {
  for (const [element, one, several] of [
    ['cellIns', 'Inserted table cell', 'Inserted table cells'],
    ['cellDel', 'Deleted table cell', 'Deleted table cells'],
  ] as const) {
    const mark = `<w:${element} ${SIGNED}/>`;

    test(`${element} in each row of a column reads as several cells`, () => {
      expect(labelsOf(row(cell() + cell(mark)).repeat(3))).toEqual([several]);
    });

    test(`${element} on one cell with two paragraphs reads as one cell`, () => {
      expect(labelsOf(row(cell() + cell(mark, PARAGRAPH.repeat(2))))).toEqual([one]);
    });
  }

  test('a row change that marks its cells keeps the label of the row', () => {
    const marked = cell(`<w:cellIns ${SIGNED}/>`).repeat(2);
    expect(labelsOf(row(cell() + cell()) + row(marked, `<w:ins ${SIGNED}/>`))).toEqual([
      'Inserted table row, Inserted table cell',
    ]);
  });
});
