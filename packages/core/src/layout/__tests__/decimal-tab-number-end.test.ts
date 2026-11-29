// Where a decimal stop aligns its text (`w:tab` in `w:tabs`, Custom Tab Stop, `CT_TabStop`,
// ECMA-376 Part 1, 17.3.1.37; `ST_TabJc` value `decimal`, 17.18.84).
//
// The standard aligns the first decimal character, `.`. It does not say where a number without
// one aligns. The layout rule: the stop aligns the first `.` or the end of the first number,
// whichever comes first. A number is the digits 0 to 9 and the commas between and after them.
// Text with neither a `.` nor a digit aligns its whole width.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type LineRecord } from '../semantic-records.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 12);
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const tab = '<w:r><w:tab/></w:r>';
const decimalAt = (pt: number) => `<w:tabs><w:tab w:val="decimal" w:pos="${pt * 20}"/></w:tabs>`;

/** One paragraph 400pt wide, 6pt per character. */
function layout(content: string, pPr = decimalAt(300)) {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:pPr>${pPr}</w:pPr>${content}</w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return linesOf(
    layoutSemanticDocument(read.part, 1, {
      measurer,
      styleCascade: elevenPointDefaults(),
      compatibilityMode: 15,
      geometry: { width: 400, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    })
  ) as LineRecord[];
}

/** Where the text after the tab starts on the first line. */
function textStart(lines: readonly LineRecord[]) {
  const spans = lines[0]!.spans;
  const tabIndex = spans.findIndex((span) => span.text === '\t');
  return spans[tabIndex + 1]!.box.x;
}

const startOf = (text: string) => textStart(layout(run('ab') + tab + run(text)));

describe('a decimal stop aligns the end of the first number', () => {
  test('a number without a decimal character ends on the stop', () => {
    expect(startOf('123 abc')).toBe(282);
    expect(startOf('abc 123 def')).toBe(258);
    expect(startOf('ab12cd')).toBe(276);
  });

  test('a number that ends before the first decimal character ends on the stop', () => {
    expect(startOf('12a.5')).toBe(288);
    expect(startOf('ab12cd 3.5')).toBe(276);
    expect(startOf('12 . 5')).toBe(288);
  });

  test('commas are part of the number, a space or another sign ends it', () => {
    expect(startOf('1,234')).toBe(270);
    expect(startOf('12, abc')).toBe(282);
    expect(startOf('1 234.5')).toBe(294);
    expect(startOf('(12) abc')).toBe(282);
    expect(startOf('12%')).toBe(288);
  });

  test('a number in two runs ends on the stop', () => {
    expect(textStart(layout(run('ab') + tab + run('1') + run('2 abc')))).toBe(288);
    // A formatting change inside the number does not end it: the `.` after it aligns.
    const bold = '<w:r><w:rPr><w:b/></w:rPr><w:t>3.5</w:t></w:r>';
    expect(textStart(layout(run('ab') + tab + run('12') + bold))).toBe(282);
  });

  test('the spaces after a number take no part in its position', () => {
    expect(startOf('123     ')).toBe(282);
  });

  test('text wider than the room ends at the bound, not at the pen', () => {
    // "amber 12" puts the number end 48pt from the start: the text would start at 252 and end
    // past the right edge, so it moves back until it ends at 400.
    const text = `amber 12 ${'w'.repeat(32)}`;
    expect(startOf(text)).toBe(400 - 6 * text.length);
  });

  test('a number that stays on a wrapped line ends on the stop', () => {
    const lines = layout(run('ab') + tab + run(`amber birch 12 ${'w'.repeat(60)}`));
    expect(lines.length).toBeGreaterThan(1);
    expect(textStart(lines)).toBe(300 - 6 * 'amber birch 12'.length);
  });
});

describe('controls', () => {
  test('the first decimal character still aligns when it comes first', () => {
    expect(startOf('12.5')).toBe(288);
    expect(startOf('1,234.5')).toBe(270);
    expect(startOf('abc.def')).toBe(282);
    expect(startOf('abc. 12')).toBe(282);
    expect(startOf('.5')).toBe(300);
  });

  test('text without a digit or a decimal character aligns its end', () => {
    expect(startOf('abc')).toBe(282);
    expect(startOf('omega    ')).toBe(246);
  });

  test('digits outside 0 to 9 are not a number', () => {
    // Superscript two, fullwidth digits, and Arabic-Indic digits: the whole text aligns its end.
    expect(startOf('a²b x')).toBe(270);
    expect(startOf('１２ x')).toBe(276);
    expect(startOf('١٢ x')).toBe(276);
  });
});
