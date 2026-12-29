// A line can end between a symbol with the East Asian font hint and its Latin label, and before
// the symbol when it stands between two labels.
//
// ECMA-376 Part 1 defines `w:hint` on `w:rFonts` (CT_Fonts, §17.3.2.26; ST_Hint, §17.18.41)
// for font slots only, and defines no line breaking for run text (`w:t`, CT_Text, §17.3.3.31).
// The break is a layout rule. Every other symbol stays with its label.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement, type OoxmlProperty } from '@docx-editor.dev/core/store';
import { anchorLineStartsByModelOffset } from '../anchor-line-probe.ts';
import { labelMarkMeetsLabel, labelMarkParts } from '../east-asia-symbol-hint.ts';
import type { FieldAwarePiece } from '../field-pieces.ts';
import { hintedBulletReserve } from '../hinted-bullet-reserve.ts';
import { chopOversizedWord } from '../oversized-word-break.ts';
import { resolveRunStyle } from '../run-style.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type StyleSpanRecord, type TextMeasurer } from '../semantic-records.ts';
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
  return texts(records(runs, width, pPr, measurer));
}

function records(runs: string, width: number, pPr: string, widths: TextMeasurer) {
  const part = loadBody(
    `<w:p><w:pPr>${pPr}</w:pPr>${runs}</w:p>` +
      `<w:sectPr><w:pgSz w:w="${Math.round((width + 50) * 20)}" w:h="6000"/>` +
      '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>'
  );
  return linesOf(layoutSemanticDocument(part, 1, { measurer: widths, compatibilityMode: 15 }));
}
const texts = (laidOut: ReturnType<typeof records>): string[] =>
  laidOut.map((line) => line.spans.map((span) => span.text).join(''));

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

describe('a narrow hinted bullet', () => {
  // Advances in em. `Yes` is 1.723 em, `No` 1.278 em, a space 0.278 em, and the bullet 0.34 em.
  const EM: Record<string, number> = {
    Y: 0.667,
    e: 0.556,
    s: 0.5,
    N: 0.722,
    o: 0.556,
    a: 0.556,
    '1': 0.556,
    '2': 0.556,
    ' ': 0.278,
    '•': 0.34,
    '☐': 0.6,
    '■': 0.6,
    '\u0301': 0,
    '\ufe0e': 0,
  };
  const emMeasurer = (bullet: number): TextMeasurer => ({
    measure: (text, style) =>
      [...text].reduce((sum, char) => sum + (char === '•' ? bullet : (EM[char] ?? 0.5)), 0) *
      style.fontSizePt,
    lineMetrics: () => ({ height: 14, baseline: 11 }),
  });
  const narrow = emMeasurer(EM['•']!);
  const size = (points: number) => `<w:sz w:val="${points * 2}"/>`;
  const at = (runs: string, width: number, widths = narrow, pPr = '') =>
    texts(records(runs, width, pPr, widths));
  const boxes = (runs: string, width: number) =>
    records(runs, width, '', narrow).map((line) =>
      line.spans.map((span) => [span.text, span.box.x, span.box.width])
    );
  const HINTED = HINT + size(12);
  const PLAIN = size(12);

  const ALONE = ['Yes   ', '•', 'No'];
  const NEXT = ['Yes   ', '•No'];
  const FIRST = ['Yes   •', 'No'];
  const ALL = ['Yes   •No'];
  // At 12 pt the bullet reserves 12 pt: `•No` needs 27.3 pt, `Yes   •` 42.7 pt, and all 58.0 pt.
  const BANDS: [number, string[]][] = [
    [26, ALONE],
    [28, NEXT],
    [35, NEXT],
    [42.5, NEXT],
    [42.85, FIRST],
    [51, FIRST],
    [58, FIRST],
    [59, ALL],
  ];

  test.each([
    ['one run', run('Yes   •No', HINTED)],
    ['a run per part', run('Yes   ', PLAIN) + run('•', HINTED) + run('No', PLAIN)],
    [
      'an inline content control',
      run('Yes   ', PLAIN) + control(run('•', HINTED)) + run('No', PLAIN),
    ],
  ])('reserves one em on its line in %s', (_name, runs) => {
    expect(BANDS.map(([width]) => [width, at(runs, width)])).toEqual(BANDS);
  });

  test('reserves the em of its own size', () => {
    const bands = (text: string, points: number, bullet: number, all: number) => {
      const runs = run(text, HINT + size(points));
      const [label, spaces] = [text.split('•')[1]!, text.split('•')[0]!];
      expect(at(runs, bullet - 1)).toEqual([spaces, `•${label}`]);
      expect(at(runs, bullet)).toEqual([`${spaces}•`, label]);
      expect(at(runs, all - 2)).toEqual([`${spaces}•`, label]);
      expect(at(runs, all)).toEqual([text]);
    };
    bands('Yes   •No', 10, 36, 50);
    bands('Yes   •No', 14, 50, 69);
    bands('Yes •No', 12, 37, 53);
    bands('Yes   •12', 12, 43, 58);
  });

  test('reserves the em at the end of the paragraph too', () => {
    const runs = run('Yes   •', HINTED);
    expect(at(runs, 42.5)).toEqual(['Yes   ', '•']);
    expect(at(runs, 43)).toEqual(['Yes   •']);
  });

  test('reserves an em for each bullet on the line', () => {
    // `•Yes•` needs 44.7 pt, and all 60.0 pt.
    const runs = run('•Yes•No', HINTED);
    expect(at(runs, 44)).toEqual(['•Yes', '•No']);
    for (const width of [45, 59.5]) expect(at(runs, width)).toEqual(['•Yes•', 'No']);
    expect(at(runs, 61)).toEqual(['•Yes•No']);
  });

  test('breaks as a full-width bullet does', () => {
    const runs = run('Yes   •No', HINTED);
    expect(BANDS.map(([width]) => [width, at(runs, width, emMeasurer(1))])).toEqual(BANDS);
  });

  test('reserves nothing without the hint, and nothing for another mark', () => {
    const plain = run('Yes   •No', PLAIN);
    expect(at(plain, 49.5)).toEqual(NEXT);
    expect(at(plain, 51)).toEqual(ALL);
    // The hint of the neighbours does not count.
    expect(at(run('Yes   ', HINTED) + run('•', PLAIN) + run('No', HINTED), 51)).toEqual(ALL);
    for (const mark of '☐■') {
      const runs = run(`Yes   ${mark}No`, HINTED);
      expect(at(runs, 37.5)).toEqual(['Yes   ', `${mark}No`]);
      for (const width of [38, 53]) expect(at(runs, width)).toEqual([`Yes   ${mark}`, 'No']);
      expect(at(runs, 54)).toEqual([`Yes   ${mark}No`]);
    }
  });

  test('keeps the measured advances in the published boxes', () => {
    const parts = (props: string) => run('Yes   ', PLAIN) + run('•', props) + run('No', PLAIN);
    expect(boxes(parts(HINTED), 59)).toEqual(boxes(parts(PLAIN), 59));
    const line = boxes(parts(HINTED), 59)[0]!;
    const spanOf = (text: string) => line.find((span) => span[0] === text)!;
    const [bullet, label] = [spanOf('•'), spanOf('No')];
    expect(bullet[2]).toBeCloseTo(4.08, 3);
    expect((label[1] as number) - (bullet[1] as number)).toBeCloseTo(4.08, 3);
    // The space after a bullet keeps its advance where only the reservation would cut it.
    expect(at(run('• a', HINTED), 14)).toEqual(['• ', 'a']);
    expect(boxes(run('• a', HINTED), 14)).toEqual(boxes(run('• a', PLAIN), 14));
  });

  test('never splits the bullet from the marks that join it', () => {
    for (const joined of ['•\u0301', '•\ufe0e']) {
      const runs = run(`Yes   ${joined}No`, HINTED);
      expect(at(runs, 57)).toEqual(['Yes   ', `${joined}No`]);
      expect(at(runs, 59)).toEqual([`Yes   ${joined}No`]);
      // A word that is wider than the line is cut after the cluster, never inside it.
      expect(at(run(`${joined}No`, HINTED), 20)).toEqual([joined, 'No']);
      expect(at(run(`${joined}No`, PLAIN), 20)).toEqual([`${joined}No`]);
    }
  });

  test('ends its reservation at a tab', () => {
    // `w:tab` (CT_Empty, ECMA-376 Part 1 §17.3.3.32) puts the label at 36 pt, so it ends at 51.3.
    const tabs = '<w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs>';
    const runs = `<w:r><w:rPr>${HINTED}</w:rPr><w:t>•</w:t><w:tab/><w:t>No</w:t></w:r>`;
    expect(at(runs, 52, narrow, tabs)).toEqual(['•\tNo']);
  });

  test('predicts the line of an anchor with the same reservation', () => {
    // `wp:anchor` (CT_Anchor, ECMA-376 Part 1 §20.4.2.3) after the label, in a 55 pt line.
    const lineStart = (hint: string) => {
      const props: OoxmlProperty[] = [
        { localName: 'rFonts', attributes: { hint } },
        { localName: 'sz', attributes: { val: '24' } },
      ];
      const text = 'Yes   •No';
      const piece = { text, props, style: resolveRunStyle(props), start: 0, end: text.length };
      return anchorLineStartsByModelOffset({
        pieces: [piece],
        measurer: narrow,
        available: 55,
        firstLineOffset: 0,
        anchorStarts: [text.length],
        equationLayoutOf: () => null,
      }).get(text.length);
    };
    expect(lineStart('eastAsia')).toBe('Yes   '.length);
    expect(lineStart('default')).toBe(0);
  });

  const hintedProps: OoxmlProperty[] = [
    { localName: 'rFonts', attributes: { hint: 'eastAsia' } },
    { localName: 'sz', attributes: { val: '24' } },
  ];
  const hintedStyle = resolveRunStyle(hintedProps);

  test('counts the bullets of the current passage after a word moves or the passage changes', () => {
    const bulletAt = (x: number): StyleSpanRecord => ({
      text: '•',
      props: hintedProps,
      style: hintedStyle,
      range: { paragraphId: 'p', start: 0, end: 1 },
      box: { x, y: 0, width: 4.08, height: 14 },
    });
    const line = { spans: [bulletAt(0), bulletAt(50)], width: 60 };
    let passage: number | undefined = 0;
    const reserve = hintedBulletReserve(
      line.spans,
      () => line,
      narrow,
      () => 0,
      () => passage
    )!;
    // Each bullet at 12 pt reserves 7.92 pt past its advance.
    const expectBullets = (count: number) =>
      expect(reserve.fit(100)).toBeCloseTo(100 - count * 7.92, 6);
    expectBullets(2);
    passage = 40;
    expectBullets(1);
    line.spans.push(bulletAt(60));
    expectBullets(2);
    // The last word moves out of the passage.
    line.spans[2] = bulletAt(10);
    expectBullets(1);
    passage = 5;
    expectBullets(2);
    passage = undefined;
    expectBullets(3);
    line.spans = [bulletAt(0)];
    expectBullets(1);
  });

  test('resolves no face for text without a bullet', () => {
    let reads = 0;
    const style = {
      ...hintedStyle,
      get fontFamilyEastAsia() {
        reads += 1;
        return null;
      },
    };
    const reserveOf = (text: string) =>
      hintedBulletReserve(
        [{ text, props: hintedProps, style, fontSlot: 'eastAsia' }],
        () => ({ spans: [], width: 0 }),
        narrow,
        () => 0,
        () => undefined
      );
    expect(reserveOf('Yes ☐No')).toBeUndefined();
    expect(reads).toBe(0);
    expect(reserveOf('•')).toBeDefined();
    expect(reads).toBeGreaterThan(0);
  });

  test('cuts a wide word by its reservation without another read of the rest', () => {
    // Each character is 10 pt wide, and a bullet reserves 5 pt more.
    const cut = (text: string) => {
      const reads: string[] = [];
      const parts: string[] = [];
      const rest = chopOversizedWord(text, 0, text.length * 10, {
        remainingLineWidth: () => 40,
        lineHasText: () => false,
        measureText: (part) => part.length * 10,
        reservedWidth: (part) => {
          reads.push(part);
          return (part.split('•').length - 1) * 5;
        },
        appendPrefix: (prefix) => parts.push(prefix.text),
        closeLine: () => {},
        overflowTolerancePt: 0.001,
      });
      return { lines: [...parts, rest.text], reads };
    };
    const hinted = cut('•a•a•a•a');
    expect(hinted.lines).toEqual(['•a•', 'a•a', '•a']);
    expect(hinted.reads.filter((part) => part === '•a•a•a•a')).toHaveLength(1);
    expect(hinted.reads).not.toContain('a•a•a');
    // A word without a reservation is read once.
    expect(cut('aaaaaaaa')).toEqual({ lines: ['aaaa', 'aaaa'], reads: ['aaaaaaaa'] });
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
