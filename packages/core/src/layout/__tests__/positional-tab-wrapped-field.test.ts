// A right positional tab (`w:ptab`, `CT_PTab`, ECMA-376 Part 1, 17.3.3.23) beside
// `wp:wrapSquare` objects (`CT_WrapSquare`, 20.4.2.17): the first words of a long text end at the
// end of the first later passage that holds them, and an empty tab before an ordinary `w:tab`
// (`CT_Empty`, 17.3.3.32) reaches its stated position.

import { describe, expect, test } from 'bun:test';
import { stopInLaterPassage, type TabSegmentOnLine } from '../paragraph-piece-metrics.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type LineRecord } from '../semantic-records.ts';
import { layoutContext, load, squareAnchorAtLeft } from './anchored-drawing-test-fixtures.ts';
import { EMU, floatRun, offset } from './turned-float-fixture.ts';

/** 11 pt text: each character is 6 pt wide and each line is 14 pt high. */
const measurer = createFixedMeasurer(6, 14);
const inRun = (content: string) => `<w:r><w:rPr><w:sz w:val="22"/></w:rPr>${content}</w:r>`;
const run = (text: string) => inRun(`<w:t xml:space="preserve">${text}</w:t>`);
const PTAB = inRun('<w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/>');
const TAB = inRun('<w:tab/>');
const SQUARE = `<wp:wrapSquare wrapText="bothSides" distL="${9 * EMU}" distR="${9 * EMU}"/>`;

/** An object that keeps text out from `x - 9` to `x + 74.5`. */
const object = (x: number) =>
  floatRun({
    kind: 'picture',
    rot: 0,
    size: { width: 65.5, height: 72 },
    horizontal: offset('H', 'column', x),
    vertical: offset('V', 'paragraph', 0),
    dist: { t: 0, b: 0, l: 9, r: 9 },
    wrap: SQUARE,
  });

/** The lines of `content` in a 468 pt column, with an object that takes 176 pt to 259.5 pt. */
function lay(content: string, compatibilityMode = 15, properties = '') {
  const part = load(
    squareAnchorAtLeft({ text: 'X' })
      .replaceAll('cx="1828800"', `cx="${65.5 * EMU}"`)
      .replaceAll('cy="914400"', `cy="${72 * EMU}"`)
      .replace('<wp:posOffset>0</wp:posOffset>', `<wp:posOffset>${185 * EMU}</wp:posOffset>`)
      .replace(/<wp:wrapSquare[^>]*\/>/, SQUARE)
      .replace('<w:p><w:r><w:drawing>', `<w:p><w:pPr>${properties}</w:pPr><w:r><w:drawing>`)
      .replace('<w:r><w:t>X</w:t></w:r></w:p>', `${content}</w:p>`)
  );
  return linesOf(
    layoutSemanticDocument(part, 1, {
      measurer,
      inlineDrawingLayout: layoutContext(part),
      compatibilityMode,
    })
  ) as LineRecord[];
}

const texts = (lines: readonly LineRecord[]) =>
  lines.map((line) => line.spans.map((span) => span.text).join(''));
const tabWidth = (line: LineRecord) => line.spans.find((span) => span.text === '\t')!.box.width;
/** The text of a line from `from` to `to`, and where its visible part starts and ends. */
function wordsBetween(line: LineRecord, from: number, to = Number.POSITIVE_INFINITY) {
  const spans = line.spans.filter((span) => span.box.x >= from - 0.001 && span.box.x < to);
  const visible = spans.filter((span) => span.text.trim());
  const text = spans.map((span) => span.text).join('');
  return {
    text: text.trim(),
    start: Math.min(...visible.map((span) => span.box.x)),
    end: Math.max(
      ...visible.map((span) => span.box.x + measurer.measure(span.text.trimEnd(), span.style))
    ),
  };
}

/** 198 pt of text. Its first word is 30 pt wide. */
const FIELD = 'Edges of the square and the frame';
/** Text that puts the pen at 150 pt, 26 pt before the end of the first passage. */
const PREFIX = 'a'.repeat(25);

describe('text wider than each later passage', () => {
  /** A second object leaves a `gap` before it. The last passage starts 83.5 pt after the gap. */
  const besideGap = (gap: number, text: string) =>
    object(259.5 + gap + 9) + run(PREFIX) + PTAB + text;
  const SPLITS = [
    [FIELD],
    ['Ed', 'ges of the squ', 'are and the fr', 'ame'],
    ['Edges', ' of the square ', 'and the frame'],
  ];

  for (const mode of [14, 15])
    for (const pieces of SPLITS) {
      test.each([18, 27])(
        `mode ${mode}, runs ${JSON.stringify(pieces)}: a %i pt gap is too narrow, so the words end at the margin`,
        (gap) => {
          const lines = lay(besideGap(gap, pieces.map(run).join('')), mode);
          expect(lines).toHaveLength(2);
          expect(texts(lines).join('')).toBe(`${PREFIX}\t${FIELD}`);
          expect(tabWidth(lines[0]!)).toBeCloseTo(246, 4);
          const first = wordsBetween(lines[0]!, 185);
          expect(first.text).toBe('Edges of the');
          expect(first.start).toBeCloseTo(396, 4);
          expect(first.end).toBeCloseTo(468, 4);
          const rest = wordsBetween(lines[1]!, 0);
          expect(rest.text).toBe('square and the frame');
          expect(rest.start).toBeCloseTo(0, 4);
        }
      );

      test(`mode ${mode}, runs ${JSON.stringify(pieces)}: a 40 pt gap holds the first word at its end`, () => {
        const lines = lay(besideGap(40, pieces.map(run).join('')), mode);
        expect(lines).toHaveLength(2);
        expect(texts(lines).join('')).toBe(`${PREFIX}\t${FIELD}`);
        expect(tabWidth(lines[0]!)).toBeCloseTo(119.5, 4);
        const first = wordsBetween(lines[0]!, 185, 320);
        expect(first.text).toBe('Edges');
        expect(first.start).toBeCloseTo(269.5, 4);
        expect(first.end).toBeCloseTo(299.5, 4);
        // The rest starts at the edge of the second object, then on the next line.
        const second = wordsBetween(lines[0]!, 320);
        expect(second.text).toBe('of the square');
        expect(second.start).toBeCloseTo(383, 4);
        const rest = wordsBetween(lines[1]!, 0);
        expect(rest.text).toBe('and the frame');
        expect(rest.start).toBeCloseTo(0, 4);
      });
    }

  test('a first word wider than each passage opens the next line', () => {
    // The word is 120 pt wide. The last passage is 107 pt wide.
    const text = `${'x'.repeat(20)} end`;
    const lines = lay(besideGap(18, run(text)));
    expect(texts(lines)).toEqual([`${PREFIX}\t`, text]);
    expect(tabWidth(lines[0]!)).toBeCloseTo(0, 4);
    expect(wordsBetween(lines[1]!, 0).start).toBeCloseTo(0, 4);
  });

  test('a justified line that ends inside the text gives the tab no width', () => {
    // `w:jc` (`CT_Jc`, 17.3.1.13).
    const lines = lay(besideGap(18, run(FIELD)), 15, '<w:jc w:val="both"/>');
    expect(tabWidth(lines[0]!)).toBeCloseTo(0, 4);
  });

  test('the first passage that holds a word gives the stop, and the passages are read once', () => {
    let reads = 0;
    const later = [
      { start: 259.5, end: 277.5 },
      { start: 361, end: 468 },
      { start: 500, end: 600 },
    ];
    const passages = {
      end: 176,
      room: 26,
      later: () => {
        reads += 1;
        return later;
      },
    };
    const kept = (width: number): TabSegmentOnLine => ({ width, advance: width + 6, wraps: true });
    const stop = stopInLaterPassage(600, passages, {
      segment: { width: 198, inkWidth: 198, endsAtTab: true },
      onLine: (room) => (room < 30 ? null : kept(room < 72 ? 30 : 72)),
      wordAfter: () => ({ width: 30, choppable: true, parts: [] }),
    });
    expect(stop).toEqual({ positionPt: 468, prefixWidth: 72 });
    expect(reads).toBe(1);
  });
});

describe('a right positional tab without text before another tab', () => {
  const DIGITS = '0'.repeat(10);

  test.each([
    ['', '\t'],
    ['End', '\tEnd'],
  ])('an ordinary tab before "%s" opens the next line', (text, second) => {
    const lines = lay(run(DIGITS) + PTAB + TAB + (text && run(text)));
    expect(texts(lines)).toEqual([`${DIGITS}\t`, second]);
    // The pen is at 60 pt, and the positional tab ends at the margin.
    expect(tabWidth(lines[0]!)).toBeCloseTo(408, 4);
    expect(lines[1]!.box.y).toBeCloseTo(lines[0]!.box.y + 14, 4);
    // The ordinary tab goes to the default stop at 36 pt.
    expect(tabWidth(lines[1]!)).toBeCloseTo(36, 4);
    if (text) expect(wordsBetween(lines[1]!, 0).start).toBeCloseTo(36, 4);
  });

  test.each([
    ['one positional tab', PTAB, '\t'],
    ['two positional tabs', PTAB + PTAB, '\t\t'],
    ['two positional tabs and text', PTAB + PTAB + run('End'), '\t\tEnd'],
  ])('%s: the content stays on one line', (_name, content, text) => {
    expect(texts(lay(run(DIGITS) + content))).toEqual([DIGITS + text]);
  });

  test.each([
    ['up to the stated position', 468, true, { positionPt: 468 }],
    ['that ends before it', 400, true, undefined],
    ['before a second positional tab', 468, undefined, undefined],
  ])('a last passage %s', (_name, end, endsAtOrdinaryTab, stop) => {
    const placed = stopInLaterPassage(
      468,
      { end: 176, room: 116, later: () => [{ start: 259.5, end }] },
      {
        segment: { width: 0, inkWidth: 0, endsAtTab: true, endsAtOrdinaryTab },
        onLine: () => ({ width: 0, advance: 0, wraps: false }),
        wordAfter: () => ({ width: 0, choppable: true, parts: [] }),
      }
    );
    expect(placed).toEqual(stop);
  });
});
