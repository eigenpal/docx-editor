// A hanging paragraph has an implied tab stop at its left indent (`w:ind`, ECMA-376 Part 1
// 17.3.1.12), also when that indent is negative and lies left of the margin. A tab from the
// first line start reaches that stop before any custom stop (`w:tab`, 17.3.1.37) or automatic
// stop (`w:defaultTabStop`, 17.15.1.25). Positions are from the margin.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
// Left indent -21.3pt, hanging 14.15pt: the first line starts at -35.45pt.
const INDENT = '<w:ind w:left="-426" w:hanging="283"/>';

/** Where text after `count` leading tabs starts, for each count from 1 to 4. */
function markerStarts(tabs: string, indent = INDENT): number[] {
  const body = [1, 2, 3, 4]
    .map(
      (count) =>
        `<w:p><w:pPr>${tabs}${indent}</w:pPr>${'<w:r><w:tab/></w:r>'.repeat(count)}<w:r><w:t>X${count}</w:t></w:r></w:p>`
    )
    .join('');
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 1, {
    measurer: createFixedMeasurer(6, 12),
    styleCascade: elevenPointDefaults(),
    compatibilityMode: 15,
    geometry: { width: 500, height: 400, margin: { top: 0, bottom: 0, left: 72, right: 72 } },
  });
  return linesOf(layout).map((line) => line.spans.find((span) => span.text.startsWith('X'))!.box.x);
}

const rounded = (values: readonly number[]) => values.map((value) => Math.round(value * 100) / 100);

test('the first tab reaches a negative hanging indent, then automatic stops follow', () => {
  expect(rounded(markerStarts(''))).toEqual([-21.3, 0, 36, 72]);
});

test('the hanging indent stop comes before a custom stop', () => {
  const custom = '<w:tabs><w:tab w:val="left" w:pos="240"/></w:tabs>';
  expect(rounded(markerStarts(custom))).toEqual([-21.3, 12, 36, 72]);
  const later = '<w:tabs><w:tab w:val="left" w:pos="1000"/></w:tabs>';
  expect(rounded(markerStarts(later))).toEqual([-21.3, 50, 72, 108]);
});

test('a paragraph without a hanging indent has no implied stop', () => {
  const firstLineOnly = '<w:ind w:left="-426"/>';
  expect(rounded(markerStarts('', firstLineOnly))).toEqual([0, 36, 72, 108]);
});
