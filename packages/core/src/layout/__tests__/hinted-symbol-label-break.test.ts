// A line can end between a symbol with the East Asian font hint and its Latin label, and before
// the symbol when it stands between two labels.
//
// ECMA-376 Part 1 defines `w:hint` on `w:rFonts` (CT_Fonts, §17.3.2.26; ST_Hint, §17.18.41)
// for font slots only, and defines no line breaking for run text (`w:t`, CT_Text, §17.3.3.31).
// The break is a layout rule. Every other symbol stays with its label.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { labelMarkMeetsLabel, labelMarkParts } from '../east-asia-symbol-hint.ts';
import type { FieldAwarePiece } from '../field-pieces.ts';
import { resolveRunStyle } from '../run-style.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type TextMeasurer } from '../semantic-records.ts';
import { spaceShrinkWordTail } from '../space-shrink-word-tail.ts';
import { paragraphMinimumWidthPt } from '../table-autofit-widths.ts';
import { loadBody } from './float-over-table-harness.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const HINT = '<w:rFonts w:hint="eastAsia"/>';
const CHINESE = '<w:lang w:eastAsia="zh-CN"/>';
// Every character is 10 pt wide.
const measurer: TextMeasurer = {
  measure: (text) => [...text].length * 10,
  lineMetrics: () => ({ height: 14, baseline: 11 }),
};
const run = (text: string, props = '') =>
  `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (content: string) => `<w:sdt><w:sdtContent>${content}</w:sdtContent></w:sdt>`;

/** The lines of one paragraph. In 75 pt, `Yes   ☐` fits and `Yes   ☐No` does not. */
function lines(runs: string, width = 75, pPr = ''): string[] {
  const part = loadBody(
    `<w:p><w:pPr>${pPr}</w:pPr>${runs}</w:p>` +
      `<w:sectPr><w:pgSz w:w="${(width + 50) * 20}" w:h="6000"/>` +
      '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>'
  );
  const layout = layoutSemanticDocument(part, 1, { measurer, compatibilityMode: 15 });
  return linesOf(layout).map((line) => line.spans.map((span) => span.text).join(''));
}

const BROKEN = ['Yes   ☐', 'No'];
const WHOLE = ['Yes   ', '☐No'];

describe('a hinted symbol before a Latin label', () => {
  test('ends its line in one run, and only when the label does not fit', () => {
    expect(lines(run('Yes   ☐No', HINT))).toEqual(BROKEN);
    expect(lines(run('Yes   ☐No', HINT), 90)).toEqual(['Yes   ☐No']);
    expect(lines(run('Yes   ☐No', HINT), 50)).toEqual(WHOLE);
    expect(lines(run('Yes ☐No', HINT), 55)).toEqual(['Yes ☐', 'No']);
  });

  test('ends its line across runs and inline content controls', () => {
    const box = run('☐', HINT);
    expect(lines(run('Yes   ') + box + run('No'))).toEqual(BROKEN);
    expect(lines(run('Yes   ') + control(box) + run('No', '<w:b/>'))).toEqual(BROKEN);
    // A second box stays on the first line too.
    expect(lines(control(box) + run('Yes   ') + control(box) + run('No'), 85)).toEqual([
      '☐Yes   ☐',
      'No',
    ]);
  });

  test('takes the same break with an East Asian run language', () => {
    expect(lines(run('Yes   ☐No', HINT + CHINESE))).toEqual(BROKEN);
    expect(lines(run('Yes   ', CHINESE) + run('☐', HINT + CHINESE) + run('No', CHINESE))).toEqual(
      BROKEN
    );
    expect(lines(run('Yes   ☐No', CHINESE))).toEqual(WHOLE);
  });

  test('covers the marks that stand before labels, and digits', () => {
    for (const mark of '☐☑☒■□▲△○●◯☀★☆♢⚠✓✔•※')
      expect(lines(run(`Yes   ${mark}No`, HINT))).toEqual([`Yes   ${mark}`, 'No']);
    expect(lines(run('Yes   ☐002', HINT))).toEqual(['Yes   ☐', '002']);
  });
});

describe('a hinted symbol between two Latin labels', () => {
  const box = run('☐', HINT);
  const forms = (props = HINT): [string, string][] => [
    ['one run', run('☐Yes☐No', props)],
    ['a run per word', run('☐', props) + run('Yes') + run('☐', props) + run('No')],
    ['a run per box and label', run('☐Yes', props) + run('☐No', props)],
    [
      'inline content controls',
      control(run('☐', props)) + run('Yes') + control(run('☐', props)) + run('No'),
    ],
  ];

  // The boxes and letters are 10 pt wide: `☐Yes` needs 40 pt, `☐Yes☐` 50 pt, and all 70 pt.
  test.each(forms())('keeps each box beside its label in %s', (_name, runs) => {
    for (const width of [40, 45]) expect(lines(runs, width)).toEqual(['☐Yes', '☐No']);
    for (const width of [50, 65]) expect(lines(runs, width)).toEqual(['☐Yes☐', 'No']);
    expect(lines(runs, 70)).toEqual(['☐Yes☐No']);
  });

  test('takes the same breaks with an East Asian run language', () => {
    for (const [, runs] of forms(HINT + CHINESE)) {
      expect(lines(runs, 40)).toEqual(['☐Yes', '☐No']);
      expect(lines(runs, 50)).toEqual(['☐Yes☐', 'No']);
    }
  });

  test('stands alone when it fits beside neither label', () => {
    for (const runs of [run('ACME☐Other', HINT), run('ACME') + box + run('Other')]) {
      expect(lines(runs, 50)).toEqual(['ACME☐', 'Other']);
      expect(lines(runs, 100)).toEqual(['ACME☐Other']);
    }
    expect(lines(run('ACME☐Four', HINT), 45)).toEqual(['ACME', '☐', 'Four']);
    expect(lines(run('ACME☐No', HINT), 45)).toEqual(['ACME', '☐No']);
    expect(lines(run('2024☐25', HINT), 45)).toEqual(['2024', '☐25']);
  });

  test('needs the hint on the run that holds the symbol', () => {
    for (const [, runs] of forms('')) expect(lines(runs, 40)).toEqual(['☐Yes', '☐No']);
    // Without the hint a word that is too wide breaks at the last character that fits.
    expect(lines(run('ACME☐No'), 50)).toEqual(['ACME☐', 'No']);
    expect(lines(run('Go ACME☐No'), 75)).toEqual(['Go ', 'ACME☐No']);
    expect(lines(run('Go ACME', HINT) + run('☐') + run('No', HINT), 75)).toEqual([
      'Go ',
      'ACME☐No',
    ]);
    expect(lines(run('Go ACME☐No', HINT), 75)).toEqual(['Go ACME', '☐No']);
  });

  test('keeps a no-break space, another symbol, and joined text before the symbol', () => {
    for (const word of ['ACME\u00a0☐No', 'ACME\u2060☐No', 'ACME→☐No'])
      expect(lines(run(`Go ${word}`, HINT), 85)).toEqual(['Go ', word]);
  });
});

describe('text that keeps its label', () => {
  test('a symbol without the hint, in one run and across runs', () => {
    expect(lines(run('Yes   ☐No'))).toEqual(WHOLE);
    expect(lines(run('Yes   ') + run('☐') + run('No'))).toEqual(WHOLE);
    // The hint of the label does not count.
    expect(lines(run('Yes   ☐') + run('No', HINT))).toEqual(WHOLE);
    expect(lines(run('Yes   ☐No', '<w:rFonts w:hint="default"/>'))).toEqual(WHOLE);
  });

  test('a hint that layout ignores', () => {
    for (const property of ['<w:cs/>', '<w:rtl/>'])
      expect(lines(run('Yes   ') + run('☐', HINT + property) + run('No'))).toEqual(WHOLE);
    const timesNewRoman =
      '<w:rFonts w:ascii="Liberation Sans" w:hAnsi="Liberation Sans" w:eastAsia="Times New Roman" w:hint="eastAsia"/>';
    expect(lines(run('Yes   ☐No', timesNewRoman))).toEqual(WHOLE);
  });

  test('hinted ASCII, a no-break space, and marks that join the symbol', () => {
    for (const word of ['ONo', '+No', '*No', '(No', '☐\u00a0No', '☑\ufe0fNo', '☐\u0301No'])
      expect(lines(run(`Yes   ${word}`, HINT))).toEqual(['Yes   ', word]);
    // The sequence fits on the first line without its label.
    const sequence = '👩\u200d⚕';
    expect(lines(run(`Yes   ${sequence}No`, HINT), 95)).toEqual(['Yes   ', `${sequence}No`]);
  });

  test('character wrapping breaks the same with and without the hint', () => {
    const wrap = '<w:wordWrap w:val="0"/>';
    expect(lines(run('Yes   ☐No', HINT), 75, wrap)).toEqual(lines(run('Yes   ☐No'), 75, wrap));
  });
});

test('the seam needs a label mark directly before a Latin letter or a digit', () => {
  expect(labelMarkMeetsLabel('☐É', 1)).toBe(true);
  for (const text of ['☐ ', '☐(', '☐☐', '☐Ａ', '☐×', '❝A', '❨A', '→A', '☐'])
    expect(labelMarkMeetsLabel(text, 1)).toBe(false);
  expect(labelMarkMeetsLabel('No', 0)).toBe(false);
});

test('the seam before a mark needs a Latin letter or a digit on both sides', () => {
  for (const text of ['s☐N', '2☐5', 'é☐É']) expect(labelMarkParts(text, 1)).toBe(true);
  for (const text of [
    '☐☐N',
    '\u00a0☐N',
    ' ☐N',
    '.☐N',
    'ب☐N',
    's☐ب',
    's☐\u00a0N',
    's☐\ufe0fN',
    's☐',
  ])
    expect(labelMarkParts(text, 1)).toBe(false);
  expect(labelMarkParts('☐N', 0)).toBe(false);
});

test('the AutoFit minimum reads the same break in one run and across runs', () => {
  const minimum = (runs: string) => {
    const read = readOoxmlPart(
      `<w:document xmlns:w="${W}"><w:body><w:p>${runs}</w:p></w:body></w:document>`,
      { name: '/word/document.xml', contentType: 'application/xml' }
    );
    if (!read.ok) throw Error(read.reason);
    const body = (read.part.root as OoxmlElement).children[0] as OoxmlElement;
    return paragraphMinimumWidthPt(body.children[0] as OoxmlElement, {
      context: { measurer },
      view: { styleCascade: undefined, displayMode: 'all-markup', readNested: () => null },
      tableCellStyle: undefined,
    });
  };
  expect(minimum(run('☐None', HINT))).toBe(40);
  expect(minimum(run('☐', HINT) + run('None'))).toBe(40);
  expect(minimum(run('☐None'))).toBe(50);
  expect(minimum(run('☐') + run('None'))).toBe(50);
  // `ACME`, the box, and `None` each stand on their own line.
  expect(minimum(run('ACME☐None', HINT))).toBe(40);
  expect(minimum(run('ACME') + run('☐', HINT) + run('None'))).toBe(40);
  expect(minimum(run('ACME') + run('☐None', HINT))).toBe(40);
  expect(minimum(run('ACME☐None', HINT + CHINESE))).toBe(40);
  expect(minimum(run('ACME☐None'))).toBe(90);
  expect(minimum(run('ACME\u00a0☐None', HINT))).toBe(60);
});

test('a justified line does not fit the label with its hinted bullet', () => {
  const piece = (text: string, hint: string): FieldAwarePiece => {
    const props = [{ localName: 'rFonts', attributes: { hint } }];
    return { text, props, style: resolveRunStyle(props), start: 0, end: text.length };
  };
  const tail = (hint: string) =>
    spaceShrinkWordTail([piece('•', hint), piece('No', 'default')], measurer)(0, 1);
  expect(tail('eastAsia')).toBeUndefined();
  expect(tail('default')).toBe(20);
  // Nor the word before a bullet between two labels with that bullet.
  const between = (hint: string) =>
    spaceShrinkWordTail([piece('Yes', 'default'), piece('•No', hint)], measurer)(0, 3);
  expect(between('eastAsia')).toBeUndefined();
  expect(between('default')).toBe(30);
});
