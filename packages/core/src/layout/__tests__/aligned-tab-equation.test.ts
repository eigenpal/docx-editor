// OMML equations aligned at center, right, and decimal tab stops (`w:tab` in `w:tabs`, Custom Tab
// Stop, `CT_TabStop`, ECMA-376 Part 1, 17.3.1.37; `ST_TabJc`, 17.18.84; `w:ptab`, 17.3.3.23).
//
// `measureFollowingTabSegment` must measure an inline `m:oMath` atom (Office Math, 22.1.2.77) by its laid-out equation
// width rather than its U+FFFC placeholder glyph, so a numbered-equation line
// (`<w:tab/><m:oMath>...</m:oMath><w:tab/>(2.1)`) centers the equation on the center stop and
// right-aligns the equation number on the right stop.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type LineRecord } from '../semantic-records.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const measurer = createFixedMeasurer(6, 12);
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const tab = '<w:r><w:tab/></w:r>';
const stops = (...list: (readonly [string, number])[]) =>
  `<w:tabs>${list.map(([val, pt]) => `<w:tab w:val="${val}" w:pos="${pt * 20}"/>`).join('')}</w:tabs>`;

const mathRun = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const sup = (base: string, exponent: string) =>
  `<m:sSup><m:e>${mathRun(base)}</m:e><m:sup>${mathRun(exponent)}</m:sup></m:sSup>`;
const equation = (inner: string) => `<m:oMath>${inner}</m:oMath>`;

const thesisEquation = equation(
  sup('H', '(l+1)') +
    mathRun('=σ') +
    `<m:d><m:e>${sup('D', '−1/2')}${mathRun('A')}${sup('D', '−1/2')}${sup('H', '(l)')}${sup('W', '(l)')}</m:e></m:d>`
);

function layout(content: string, pPr = '') {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body><w:p><w:pPr>${pPr}</w:pPr>${content}</w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return linesOf(
    layoutSemanticDocument(read.part, 1, {
      measurer,
      styleCascade: elevenPointDefaults(),
      geometry: { width: 460, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    })
  ) as LineRecord[];
}

describe('aligned tab stops with inline OMML equations', () => {
  test('center tab centers an equation and right tab aligns the equation number', () => {
    const lines = layout(
      tab + thesisEquation + tab + run('(2.1)'),
      stops(['center', 230], ['right', 460])
    );
    expect(lines).toHaveLength(1);
    const spans = lines[0]!.spans;
    const eq = spans.find((span) => span.equation)!;
    const number = spans.find((span) => span.text === '(2.1)')!;

    expect(eq.box.width).toBeGreaterThan(80);
    expect(eq.box.x + eq.box.width / 2).toBeCloseTo(230, 5);
    expect(number.box.x + number.box.width).toBeCloseTo(460, 5);
  });

  test('right tab aligns the right edge of an equation on the stop', () => {
    const eqXml = equation(mathRun('E=mc') + sup('', '2'));
    const lines = layout(tab + eqXml, stops(['right', 400]));
    expect(lines).toHaveLength(1);
    const eq = lines[0]!.spans.find((span) => span.equation)!;

    expect(eq.box.width).toBeGreaterThan(20);
    expect(eq.box.x + eq.box.width).toBeCloseTo(400, 5);
  });

  test('center tab centers a mixed text and equation segment together', () => {
    const eqXml = equation(
      `<m:f><m:num>${mathRun('a+b')}</m:num><m:den>${mathRun('c+d')}</m:den></m:f>`
    );
    const lines = layout(tab + run('Eq. ') + eqXml + run(' ok'), stops(['center', 230]));
    expect(lines).toHaveLength(1);
    const spans = lines[0]!.spans;
    const start = spans.find((span) => span.text.startsWith('Eq.'))!;
    const end = spans.find((span) => span.text === 'ok')!;
    const segmentLeft = start.box.x;
    const segmentRight = end.box.x + end.box.width;

    expect((segmentLeft + segmentRight) / 2).toBeCloseTo(230, 5);
  });

  test('trailing spaces after an equation before the next tab do not shift centering', () => {
    const eqXml = equation(mathRun('a+b=c'));
    const lines = layout(
      tab + eqXml + run('    ') + tab + run('(1)'),
      stops(['center', 230], ['right', 460])
    );
    expect(lines).toHaveLength(1);
    const spans = lines[0]!.spans;
    const eq = spans.find((span) => span.equation)!;
    const number = spans.find((span) => span.text === '(1)')!;

    expect(eq.box.x + eq.box.width / 2).toBeCloseTo(230, 5);
    expect(number.box.x + number.box.width).toBeCloseTo(460, 5);
  });

  test('decimal tab accounts for equation width before or without a decimal point', () => {
    const eqXml = equation(mathRun('x+y'));
    const plain = layout(tab + eqXml, stops(['decimal', 300]));
    const eqPlain = plain[0]!.spans.find((span) => span.equation)!;
    expect(eqPlain.box.x + eqPlain.box.width).toBeCloseTo(300, 5);

    const withDot = layout(tab + eqXml + run('.5'), stops(['decimal', 300]));
    const eqDot = withDot[0]!.spans.find((span) => span.equation)!;
    const dotSpan = withDot[0]!.spans.find((span) => span.text === '.5')!;
    expect(eqDot.box.x + eqDot.box.width).toBeCloseTo(300, 5);
    expect(dotSpan.box.x).toBeCloseTo(300, 5);
  });

  test('positional center tab centers an inline equation on the page margin center', () => {
    const eqXml = equation(mathRun('a+b=c'));
    const ptab = '<w:r><w:ptab w:relativeTo="margin" w:alignment="center" w:leader="none"/></w:r>';
    const lines = layout(run('L') + ptab + eqXml);
    expect(lines).toHaveLength(1);
    const eq = lines[0]!.spans.find((span) => span.equation)!;

    expect(eq.box.x + eq.box.width / 2).toBeCloseTo(230, 5);
  });

  test('a right-to-left numbered equation centers the equation on the center stop', () => {
    // `w:bidi` (17.3.1.6): the stops count from the right margin, so a center stop in the
    // middle of the line is still the middle.
    const eqXml = equation(mathRun('a+b=c'));
    const lines = layout(
      tab + eqXml + tab + run('(1)'),
      '<w:bidi/>' + stops(['center', 230], ['right', 460])
    );
    expect(lines).toHaveLength(1);
    const eq = lines[0]!.spans.find((span) => span.equation)!;

    expect(eq.box.width).toBeGreaterThan(20);
    expect(eq.box.x + eq.box.width / 2).toBeCloseTo(230, 5);
  });
});
