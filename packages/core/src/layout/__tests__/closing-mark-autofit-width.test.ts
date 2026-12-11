// A space before a closing mark, `…` or `·` is no break opportunity (UAX #14 LB13), so the
// word, the space and the mark wrap as one unit. Table autofit (`w:tblLayout` autofit,
// ECMA-376 Part 1, 17.4.52) must measure that unit as one minimum width, or a column holds the
// word and wraps the mark alone onto a line of its own.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement, type OoxmlNode } from '@docx-editor.dev/core/store';
import { breakParagraph } from '../paragraph-flow.ts';
import { createFixedMeasurer } from '../semantic-layout.ts';
import { paragraphMinimumWidthPt } from '../table-autofit-widths.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);

function paragraph(text: string): OoxmlNode {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t xml:space="preserve">${text}</w:t>` +
      '</w:r></w:p></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return read.part.root.children[0]!.children.find((child) => child.kind === 'paragraph')!;
}

const minimum = (text: string) =>
  paragraphMinimumWidthPt(paragraph(text) as OoxmlElement, {
    context: { measurer },
    view: {
      styleCascade: undefined,
      displayMode: 'all-markup',
      authorFilter: undefined,
      readNested: () => null,
    },
    tableCellStyle: undefined,
  });

const linesAt = (text: string, width: number) =>
  breakParagraph(paragraph(text), 'p', 0, width, measurer, undefined, null).map((line) =>
    line.spans.map((span) => span.text).join('')
  );

test('the minimum width holds a word, its space and the mark after it', () => {
  for (const text of ['Total :', 'word !', 'Total …', 'Total ·']) {
    expect(linesAt(text, minimum(text))).toEqual([text]);
  }
});

test('a tab before the mark and a plain word after a space still break', () => {
  expect(minimum('Total\t:')).toBeLessThan(minimum('Total :'));
  expect(minimum('Total next')).toBe(minimum('Total'));
});
