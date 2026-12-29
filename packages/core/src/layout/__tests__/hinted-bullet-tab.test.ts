// A narrow bullet with the East Asian font hint, in text that a tab aligns at its stop.
//
// A bullet U+2022 with `w:rFonts` `w:hint="eastAsia"` (CT_Fonts, ECMA-376 Part 1 §17.3.2.26;
// ST_Hint, §17.18.41) reserves one em while a line fills. After a tab character (`w:tab`,
// CT_Empty, §17.3.3.32), a center, right, or decimal stop (`w:tab`, CT_TabStop, §17.3.1.37;
// ST_TabJc, §17.18.84) or a positional tab (`w:ptab`, CT_PTab, §17.3.3.23) places the text by its
// measured advances. That text fits by the same advances and reserves nothing. The standard states
// no reservation, so both are observed layout rules.

import { describe, expect, test } from 'bun:test';
import type { OoxmlProperty } from '@docx-editor.dev/core/store';
import { hintedBulletReserve } from '../hinted-bullet-reserve.ts';
import { resolveRunStyle } from '../run-style.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import {
  linesOf,
  type PageGeometry,
  type StyleSpanRecord,
  type TextMeasurer,
} from '../semantic-records.ts';
import { loadBody, squareWrapZone } from './float-over-table-harness.ts';

// Advances in em; every other character is 0.5 em. At 12 pt `M00` is 18 pt wide and `•No` is
// 19.416 pt. The bullet is 4.08 pt wide, and its reservation is 7.92 pt more.
const EM: Record<string, number> = {
  Y: 0.667,
  e: 0.556,
  N: 0.722,
  o: 0.556,
  a: 0.556,
  ' ': 0.278,
};
const emMeasurer = (bullet: number): TextMeasurer => ({
  measure: (text, style) =>
    [...text].reduce((sum, char) => sum + (char === '•' ? bullet : (EM[char] ?? 0.5)), 0) *
    style.fontSizePt,
  lineMetrics: () => ({ height: 14, baseline: 11 }),
});
const narrow = emMeasurer(0.34);
const fullWidth = emMeasurer(1);

const PLAIN = '<w:sz w:val="24"/>';
const HINTED = `<w:rFonts w:hint="eastAsia"/>${PLAIN}`;
const run = (text: string, props: string) =>
  `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const TAB = `<w:r><w:rPr>${PLAIN}</w:rPr><w:tab/></w:r>`;
const PTAB =
  `<w:r><w:rPr>${PLAIN}</w:rPr>` +
  '<w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/></w:r>';
const stops = (...list: [alignment: string, twips: number][]) =>
  `<w:tabs>${list.map(([val, pos]) => `<w:tab w:val="${val}" w:pos="${pos}"/>`).join('')}</w:tabs>`;
const paragraph = (runs: string, pPr = '') => `<w:p><w:pPr>${pPr}</w:pPr>${runs}</w:p>`;

type Line = ReturnType<typeof linesOf>[number];
interface Page {
  readonly width?: number;
  readonly mode?: number;
  readonly measurer?: TextMeasurer;
  readonly columns?: string;
}

function layOut(body: string, page: Page = {}): Line[] {
  const { width = 100, mode = 15, measurer = narrow, columns = '' } = page;
  const part = loadBody(
    `${body}<w:sectPr><w:pgSz w:w="${Math.round((width + 50) * 20)}" w:h="6000"/>` +
      `<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/>${columns}</w:sectPr>`
  );
  return [...linesOf(layoutSemanticDocument(part, 1, { measurer, compatibilityMode: mode }))];
}

const textOf = (line: Line): string => line.spans.map((span) => span.text).join('');
const texts = (lines: readonly Line[]): string[] => lines.map(textOf);

/** The x of the character at `index`, from the start of the line. */
function xOf(line: Line, index: number): number {
  let at = 0;
  for (const span of line.spans) {
    if (index < at + span.text.length) {
      const before = narrow.measure(span.text.slice(0, index - at), span.style);
      return span.box.x + before - line.spans[0]!.box.x;
    }
    at += span.text.length;
  }
  throw new Error(`no character at ${index}`);
}

/** Where the text after the line's last tab starts, and where its last visible character ends. */
function fieldOf(line: Line): { start: number; end: number } {
  const text = textOf(line);
  const last = text.trimEnd().length - 1;
  const width = narrow.measure(text[last]!, line.spans.at(-1)!.style);
  return { start: xOf(line, text.lastIndexOf('\t') + 1), end: xOf(line, last) + width };
}

/** The hinted text stays on one line, exactly where the same text without the hint stands. */
function expectAligned(text: string, pPr: string, tab = TAB, mode = 15) {
  const [plain, hinted] = [PLAIN, HINTED].map((props) =>
    layOut(paragraph(run('M00', PLAIN) + tab + run(text, props), pPr), { mode })
  ) as [Line[], Line[]];
  expect(texts(plain)).toEqual([`M00\t${text}`]);
  expect(texts(hinted)).toEqual([`M00\t${text}`]);
  const [expected, field] = [fieldOf(plain[0]!), fieldOf(hinted[0]!)];
  expect(field.start).toBeCloseTo(expected.start, 6);
  expect(field.end).toBeCloseTo(expected.end, 6);
  return field;
}

describe('a hinted bullet after an aligned tab', () => {
  test.each([14, 15])('stays at its stop in compatibility mode %d', (mode) => {
    const right = expectAligned('•No', stops(['right', 2000]), TAB, mode);
    expect(right.start).toBeCloseTo(80.584, 3);
    expect(right.end).toBeCloseTo(100, 3);
    // A decimal stop aligns the end of text that holds no number.
    expect(expectAligned('•No', stops(['decimal', 2000]), TAB, mode).end).toBeCloseTo(100, 3);
    const center = expectAligned('•No', stops(['center', 1800]), TAB, mode);
    expect((center.start + center.end) / 2).toBeCloseTo(90, 3);
    expect(expectAligned('•No', '', PTAB, mode).end).toBeCloseTo(100, 3);
  });

  test('stays at its stop with a space, alone, and beside more bullets', () => {
    for (const text of ['• Item', '•', '•No •No', '•No•No'])
      expect(expectAligned(text, stops(['right', 2000])).end).toBeCloseTo(100, 3);
  });

  test('stays at its stop when runs divide the label', () => {
    const body = paragraph(
      run('M00', PLAIN) + TAB + run('•', HINTED) + run('N', PLAIN) + run('o', PLAIN),
      stops(['right', 2000])
    );
    const lines = layOut(body);
    expect(texts(lines)).toEqual(['M00\t•No']);
    expect(fieldOf(lines[0]!).start).toBeCloseTo(80.584, 3);
  });

  test('uses the stop of its own column', () => {
    // Two columns of 100 pt.
    const entry = paragraph(run('M00', PLAIN) + TAB + run('•No', HINTED), stops(['right', 2000]));
    const next = '<w:p><w:r><w:br w:type="column"/></w:r></w:p>';
    const columns = '<w:cols w:num="2" w:space="160"/>';
    const lines = layOut(entry + next + entry, { width: 208, columns }).filter((line) =>
      textOf(line).includes('\t')
    );
    expect(texts(lines)).toEqual(['M00\t•No', 'M00\t•No']);
    for (const line of lines) expect(fieldOf(line).end).toBeCloseTo(100, 3);
  });

  test('reserves its em again on the line after the field wraps', () => {
    // In 84 pt, the field holds `•aaaa aaaa`, 60.8 pt wide. `aaaa aaaa •No` measures 79.5 pt.
    const text = '•aaaa aaaa aaaa aaaa •No';
    const lines = (props: string) =>
      layOut(paragraph(run('M00', PLAIN) + TAB + run(text, props), stops(['right', 1680])), {
        width: 84,
      });
    const [plain, hinted] = [lines(PLAIN), lines(HINTED)];
    expect(texts(plain)).toEqual(['M00\t•aaaa aaaa ', 'aaaa aaaa •No']);
    expect(texts(hinted)).toEqual(['M00\t•aaaa aaaa ', 'aaaa aaaa •', 'No']);
    expect(fieldOf(hinted[0]!).start).toBeCloseTo(fieldOf(plain[0]!).start, 6);
    expect(fieldOf(hinted[0]!).end).toBeCloseTo(84, 3);
  });
});

/**
 * The lines of `M00`, a right positional tab, and `runs`, 400 pt wide beside a square float
 * (`wp:wrapSquare`, CT_WrapSquare, ECMA-376 Part 1 §20.4.2.17) that starts at 150 pt.
 */
function besideFloat(runs: string, floatWidth: number): Line[] {
  const geometry: PageGeometry = {
    width: 420,
    height: 100,
    margin: { top: 10, right: 10, bottom: 10, left: 10 },
  };
  const part = loadBody(paragraph(run('a', PLAIN)) + paragraph(run('M00', PLAIN) + PTAB + runs));
  const options = { measurer: narrow, geometry, compatibilityMode: 15 };
  const first = linesOf(layoutSemanticDocument(part, 0, options))[0]!;
  const zone = squareWrapZone({
    anchorParagraphId: first.spans[0]!.range.paragraphId,
    top: 0,
    height: 80,
    left: 150,
    width: floatWidth,
    contentWidth: 400,
  });
  const layout = layoutSemanticDocument(part, 0, {
    ...options,
    inlineDrawingLayout: {
      ownerPartName: '/word/document.xml',
      project: () => null,
      resourceOf: () => {
        throw new Error('this test projects no drawings');
      },
    },
    drawingExclusionZonesByPage: new Map([[0, [zone]]]),
    drawingExclusionPass: 0,
  });
  return linesOf(layout).slice(1);
}

test('a positional tab beside a float aligns whole labels in its passage', () => {
  // The passages are 0 to 150 pt and 250 to 400 pt. `•Seven` measures 35.424 pt, and three labels
  // with the two spaces between them 112.944 pt. After `M00` the first passage has 132 pt: the
  // fourth bullet alone would fit there (120.36 pt), but its label would not (151.704 pt).
  const labels = '•Seven •Seven •Seven •Seven •Seven •Seven';
  const inOneRun = (props: string) => run(labels, props);
  const divided = (props: string) =>
    (run('•', props) + run('Seven ', PLAIN)).repeat(5) + run('•', props) + run('Seven', PLAIN);
  const starts = [37.056, 75.816, 114.576, 250, 288.76, 327.52];
  for (const runs of [inOneRun, divided])
    for (const props of [PLAIN, HINTED]) {
      const lines = besideFloat(runs(props), 100);
      expect(texts(lines)).toEqual([`M00\t${labels}`]);
      for (const [at, x] of starts.entries())
        expect(xOf(lines[0]!, 'M00\t'.length + at * '•Seven '.length)).toBeCloseTo(x, 3);
    }
});

test('a positional tab beside a float aligns in its passage, and later text reserves again', () => {
  // The passages are 0 to 150 pt and 305 to 400 pt. Five labels fill the first passage to its end.
  // The rest goes on in the second, where `Yes Yes Yes •No` measures 91.5 pt of 95 pt.
  const labels = '•No •No •No •No •No ';
  const lines = (props: string) => besideFloat(run(`${labels}Yes Yes Yes •No`, props), 155);
  const [plain, hinted] = [lines(PLAIN), lines(HINTED)];
  expect(texts(plain)).toEqual([`M00\t${labels}Yes Yes Yes •No`]);
  expect(texts(hinted)).toEqual([`M00\t${labels}Yes Yes Yes •`, 'No']);
  for (const line of [plain[0]!, hinted[0]!]) {
    // Five labels and the four spaces between them measure 110.424 pt.
    expect(xOf(line, 'M00\t'.length)).toBeCloseTo(150 - 110.424, 3);
    expect(xOf(line, textOf(line).indexOf('Yes'))).toBeCloseTo(305, 3);
  }
});

describe('text that no tab aligns keeps the reservation', () => {
  /** The lines without the hint, and with it. */
  const both = (body: (props: string) => string, page: Page = {}) =>
    [PLAIN, HINTED].map((props) => texts(layOut(body(props), page)));

  test('on a line without a tab', () => {
    const body = (props: string) => paragraph(run('Yes   •No', props));
    expect(both(body, { width: 51 })).toEqual([['Yes   •No'], ['Yes   •', 'No']]);
    expect(both(body, { width: 59 })).toEqual([['Yes   •No'], ['Yes   •No']]);
  });

  test('after a left tab', () => {
    const body = (props: string) =>
      paragraph(run('M00', PLAIN) + TAB + run('•No', props), stops(['left', 1600]));
    expect(both(body)).toEqual([['M00\t•No'], ['M00\t•', 'No']]);
  });

  test('after a left tab that follows an aligned field', () => {
    const body = (props: string) =>
      paragraph(
        run('M00', PLAIN) + TAB + run('•No', props) + TAB + run('•No', props),
        stops(['right', 1000], ['left', 1600])
      );
    expect(both(body)).toEqual([['M00\t•No\t•No'], ['M00\t•No\t•', 'No']]);
  });

  test('in the paragraph after an aligned field', () => {
    const body = (props: string) =>
      paragraph(run('M00', PLAIN) + TAB + run('•No', props), stops(['right', 1020])) +
      paragraph(run('Yes   •No', props));
    expect(both(body, { width: 51 })).toEqual([
      ['M00\t•No', 'Yes   •No'],
      ['M00\t•No', 'Yes   •', 'No'],
    ]);
  });

  test('after an aligned tab without width, whose text starts at the pen', () => {
    // A justified field that wraps (`w:jc`, CT_Jc, ECMA-376 Part 1 §17.3.1.13) takes no tab width.
    const body = (props: string) =>
      paragraph(
        run('M00', PLAIN) + TAB + run('•aaaa aaaa aaaa aaaa', props),
        `${stops(['right', 1680])}<w:jc w:val="both"/>`
      );
    const [plain, hinted] = [PLAIN, HINTED].map((props) => layOut(body(props), { width: 84 }));
    for (const lines of [plain!, hinted!])
      expect(lines[0]!.spans.find((span) => span.text === '\t')!.box.width).toBeCloseTo(0, 6);
    expect(textOf(plain![0]!)).toBe('M00\t•aaaa aaaa ');
    expect(textOf(hinted![0]!)).toBe('M00\t•aaaa ');
  });
});

test('a full-width bullet takes its measured em after an aligned tab', () => {
  const body = (props: string) =>
    paragraph(run('M00', PLAIN) + TAB + run('•No', props), stops(['right', 2000]));
  for (const props of [PLAIN, HINTED]) {
    const lines = layOut(body(props), { measurer: fullWidth });
    expect(texts(lines)).toEqual(['M00\t•No']);
    // The bullet is 12 pt wide and `No` is 15.336 pt.
    expect(xOf(lines[0]!, 'M00\t'.length)).toBeCloseTo(100 - 27.336, 3);
  }
});

describe('the reservation of a line', () => {
  const props: OoxmlProperty[] = [
    { localName: 'rFonts', attributes: { hint: 'eastAsia' } },
    { localName: 'sz', attributes: { val: '24' } },
  ];
  const style = resolveRunStyle(props);
  const span = (text: string, x: number, width: number): StyleSpanRecord => ({
    text,
    props,
    style,
    range: { paragraphId: 'p', start: 0, end: text.length },
    box: { x, y: 0, width, height: 14 },
  });
  const bulletAt = (x: number) => span('•', x, 4.08);
  /** A tab from 10 pt, with its text at `10 + width`. */
  const tab = (width: number, tabAlignment?: StyleSpanRecord['tabAlignment']): StyleSpanRecord => ({
    ...span('\t', 10, width),
    ...(tabAlignment ? { tabAlignment } : {}),
  });
  const RESERVED = 100 - 7.92;

  function reserveOn(spans: StyleSpanRecord[], width: number) {
    const line = { spans, width };
    const at: { passage: number | undefined; reads: number } = { passage: undefined, reads: 0 };
    const reserve = hintedBulletReserve(
      [bulletAt(0)],
      () => line,
      narrow,
      () => 0,
      () => {
        at.reads += 1;
        return at.passage;
      }
    )!;
    return { line, at, reserve };
  }

  test('is nothing in an aligned field, for its bullets and for the next word', () => {
    for (const alignment of ['right', 'center', 'decimal'] as const) {
      const { reserve } = reserveOn([bulletAt(0), tab(40, alignment), bulletAt(50)], 54.08);
      expect(reserve.fit(100)).toBe(100);
      reserve.hold(bulletAt(0), '•No', style);
      expect(reserve.fit(100)).toBe(100);
    }
  });

  test('stays after a left tab and after an aligned tab without width', () => {
    for (const opening of [tab(40), tab(0, 'right')]) {
      const { reserve } = reserveOn([opening, bulletAt(50)], 54.08);
      expect(reserve.fit(100)).toBeCloseTo(RESERVED, 6);
    }
  });

  test('returns in a later passage and on the next line', () => {
    const { line, at, reserve } = reserveOn([tab(40, 'right'), bulletAt(50)], 54.08);
    at.passage = 0;
    expect(reserve.fit(100)).toBe(100);
    // A right-to-left line beside a float has no finite passage start.
    at.passage = Infinity;
    expect(reserve.fit(100)).toBe(100);
    at.passage = 60;
    line.spans.push(bulletAt(60));
    line.width = 64.08;
    // Only the bullet in the passage counts.
    expect(reserve.fit(100)).toBeCloseTo(RESERVED, 6);
    at.passage = undefined;
    line.spans = [];
    line.width = 0;
    reserve.hold(bulletAt(0), '•', style);
    expect(reserve.fit(100)).toBeCloseTo(RESERVED, 6);
  });

  test('reads no passage when nothing reserves', () => {
    const { at, reserve } = reserveOn([tab(40, 'right'), span('No', 50, 15.336)], 65.336);
    expect(reserve.fit(100)).toBe(100);
    expect(at.reads).toBe(0);
  });

  test('prices the parts of a cut word by the line they stand on', () => {
    const { line, reserve } = reserveOn([tab(40, 'right')], 50);
    const price = reserve.cut(bulletAt(0), style);
    // The whole word can go on over later lines, so its first price keeps the reservation.
    expect(price('•a•a')).toBeCloseTo(2 * 7.92, 6);
    expect(price('•a')).toBe(0);
    line.spans = [];
    line.width = 0;
    expect(price('•a')).toBeCloseTo(7.92, 6);
  });
});
