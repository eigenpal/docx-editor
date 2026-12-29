// A right-aligned positional tab (`w:ptab`, `CT_PTab`, ECMA-376 Part 1, 17.3.3.23) beside a
// floating object ends its text at the end of the passage: the edge of the object less its wrap
// distance (`distL` of `wp:wrapSquare`, `CT_WrapSquare`, 20.4.2.17), or its contour
// (`wp:wrapThrough`, `CT_WrapThrough`, 20.4.2.18). The text stays on its line.

import { describe, expect, test } from 'bun:test';
import { DEFAULT_CJK_TYPOGRAPHY } from '../cjk-typography.ts';
import type { ExclusionZone } from '../drawing-exclusion.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createLineExclusionProbe } from '../line-exclusion-clearance.ts';
import type { PendingLine } from '../paragraph-flow.ts';
import { emptyPendingLine } from '../pending-line.ts';
import { stopInLaterPassage } from '../paragraph-piece-metrics.ts';
import { tabContextFor, tabPlacement } from '../paragraph-tab-flow.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type LineRecord } from '../semantic-records.ts';
import { layoutContext, load, squareAnchorAtLeft } from './anchored-drawing-test-fixtures.ts';
import {
  EMU,
  floatRun,
  layOutTurnedFloat,
  offset,
  polygon,
  type FloatOptions,
} from './turned-float-fixture.ts';

const measurer = createFixedMeasurer(6, 14);
/** 11 pt text: each character is 6 pt wide and each line is 14 pt high. */
const SIZE = '<w:rPr><w:sz w:val="22"/></w:rPr>';
const run = (text: string) => `<w:r>${SIZE}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const ptab = (relativeTo = 'margin', alignment = 'right') =>
  `<w:r>${SIZE}<w:ptab w:relativeTo="${relativeTo}" w:alignment="${alignment}" w:leader="none"/></w:r>`;
const paragraph = (content: string, properties = '') =>
  `<w:p><w:pPr>${properties}</w:pPr>${content}</w:p>`;

const SHORT = 'abcdef';
const LONG = 'Long text for the header';

interface ObjectOptions {
  /** The left edge of the object, from the left edge of the 468 pt column. */
  readonly x?: number;
  readonly height?: number;
  readonly distL?: number;
  readonly wrap?: string;
}

/** The object is anchored in the first paragraph, which starts with `content`. */
function source(content: string, options: ObjectOptions = {}, properties = '', next = '') {
  const { x = 398, height = 72, distL = 9 } = options;
  const wrap =
    options.wrap ?? `<wp:wrapSquare wrapText="bothSides" distL="${distL * EMU}" distR="0"/>`;
  return load(
    squareAnchorAtLeft({ text: 'X' })
      .replaceAll('cx="1828800"', `cx="${65.5 * EMU}"`)
      .replaceAll('cy="914400"', `cy="${height * EMU}"`)
      .replace('<wp:posOffset>0</wp:posOffset>', `<wp:posOffset>${x * EMU}</wp:posOffset>`)
      .replace(/<wp:wrapSquare[^>]*\/>/, wrap)
      .replace('<w:p><w:r><w:drawing>', `<w:p><w:pPr>${properties}</w:pPr><w:r><w:drawing>`)
      .replace('<w:r><w:t>X</w:t></w:r></w:p>', `${content}</w:p>${next}`)
  );
}

function lay(part: ReturnType<typeof source>, compatibilityMode = 15, options = {}) {
  return linesOf(
    layoutSemanticDocument(part, 1, {
      measurer,
      inlineDrawingLayout: layoutContext(part),
      compatibilityMode,
      ...options,
    })
  ) as LineRecord[];
}

const texts = (lines: readonly LineRecord[]) =>
  lines.map((line) => line.spans.map((span) => span.text).join(''));
const visible = (line: LineRecord) => line.spans.filter((span) => span.text.trim());
const startOf = (line: LineRecord) => Math.min(...visible(line).map((span) => span.box.x));
const endOf = (line: LineRecord) =>
  Math.max(
    ...visible(line).map((span) => span.box.x + measurer.measure(span.text.trimEnd(), span.style))
  );

describe('a right positional tab beside a floating object', () => {
  const next = paragraph(run('Next'));

  for (const mode of [14, 15])
    for (const relativeTo of ['margin', 'indent'])
      for (const text of [SHORT, LONG])
        test(`mode ${mode}, ${relativeTo}: "${text}" ends at the wrap distance`, () => {
          const lines = lay(source(ptab(relativeTo) + run(text), {}, '', next), mode);
          expect(texts(lines)).toEqual([`\t${text}`, 'Next']);
          expect(endOf(lines[0]!)).toBeCloseTo(389, 4);
          expect(startOf(lines[0]!)).toBeCloseTo(389 - text.length * 6, 4);
          // The next paragraph follows directly: the tab opened no extra line.
          expect(lines[1]!.box.y).toBeCloseTo(lines[0]!.box.y + 14, 4);
        });

  test.each([
    [0, 398],
    [9, 389],
    [18, 380],
  ])('a wrap distance of %i pt ends the text at %i pt', (distL, end) => {
    const lines = lay(source(ptab() + run(SHORT), { distL }));
    expect(texts(lines)).toEqual([`\t${SHORT}`]);
    expect(endOf(lines[0]!)).toBeCloseTo(end, 4);
  });

  test('a contour inside the object lets the text run up to the contour', () => {
    const inset = (3 / 65.5) * 21_600;
    const contour = polygon([
      [Math.round(inset), 0],
      [Math.round(inset), 21_600],
      [21_600, 21_600],
      [21_600, 0],
    ]);
    const wrap = `<wp:wrapThrough wrapText="bothSides" distL="${9 * EMU}" distR="0">${contour}</wp:wrapThrough>`;
    for (const text of [SHORT, LONG]) {
      const lines = lay(source(ptab() + run(text), { wrap }));
      expect(texts(lines)).toEqual([`\t${text}`]);
      expect(endOf(lines[0]!)).toBeCloseTo(392, 1);
    }
  });

  test('an object in the middle of the line ends the first passage', () => {
    const lines = lay(source(ptab() + run(SHORT), { x: 185 }));
    expect(texts(lines)).toEqual([`\t${SHORT}`]);
    expect(endOf(lines[0]!)).toBeCloseTo(176, 4);
  });

  test('a tab after text and a center tab keeps both tabs on the line', () => {
    const lines = lay(
      source(run('Name') + ptab('margin', 'center') + run('Title') + ptab() + run('12'))
    );
    expect(texts(lines)).toEqual(['Name\tTitle\t12']);
    const title = lines[0]!.spans.find((span) => span.text === 'Title')!;
    expect(title.box.x + title.box.width / 2).toBeCloseTo(234, 4);
    expect(endOf(lines[0]!)).toBeCloseTo(389, 4);
  });

  test('a right indent stops only a tab measured against the indents', () => {
    const indent = '<w:ind w:right="2160"/>';
    const end = (relativeTo: string) => {
      const lines = lay(source(ptab(relativeTo) + run(LONG), {}, indent));
      expect(texts(lines)).toEqual([`\t${LONG}`]);
      return endOf(lines[0]!);
    };
    // The indent leaves 360 pt. `w:relativeTo="margin"` does not use the indents.
    expect(end('indent')).toBeCloseTo(360, 4);
    expect(end('margin')).toBeCloseTo(389, 4);
  });
});

describe('lines that keep the stated position', () => {
  test('an object on the left leaves the right stop at the margin', () => {
    for (const relativeTo of ['margin', 'indent']) {
      const lines = lay(source(ptab(relativeTo) + run(SHORT), { x: 0 }));
      expect(texts(lines)).toEqual([`\t${SHORT}`]);
      expect(endOf(lines[0]!)).toBeCloseTo(468, 4);
    }
  });

  test('a line below the object reaches the margin', () => {
    const lines = lay(
      source(ptab() + run(SHORT), { height: 10 }, '', paragraph(ptab() + run(SHORT)))
    );
    expect(texts(lines)).toEqual([`\t${SHORT}`, `\t${SHORT}`]);
    expect(lines.map((line) => Math.round(endOf(line)))).toEqual([389, 468]);
  });

  test('an ordinary right stop inside the passage keeps its position', () => {
    const lines = lay(
      source(
        `<w:r>${SIZE}<w:tab/></w:r>${run(SHORT)}`,
        {},
        '<w:tabs><w:tab w:val="right" w:pos="6000"/></w:tabs>'
      )
    );
    expect(texts(lines)).toEqual([`\t${SHORT}`]);
    expect(endOf(lines[0]!)).toBeCloseTo(300, 4);
  });

  test('text wider than the passage starts at the tab and wraps inside the passage', () => {
    const words = Array.from({ length: 30 }, () => 'wwwww').join(' ');
    const lines = lay(source(ptab() + run(words)));
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]!.spans.find((span) => span.text === '\t')!.box.width).toBeCloseTo(0, 4);
    for (const line of lines.filter((candidate) => candidate.box.y < 72))
      expect(endOf(line)).toBeLessThanOrEqual(389.001);
  });

  const placed = (alignment: 'center' | 'right', rtl: boolean) =>
    tabPlacement(
      tabContextFor({
        pieces: [],
        pieceIndex: 0,
        boundary: 0,
        measurer,
        breaks: { boundaries: () => [], opensAt: () => false, joinedAt: () => false },
        flow: undefined,
        pageBreaksIgnored: false,
        positionalTab: { alignment, relativeTo: 'margin' },
        tabs: { defaultIntervalPt: 36, stops: [] },
        indentLeft: 0,
        rightEdge: 468,
        stopRight: 468,
        zonesActive: true,
        passageEnd: () => ({ end: 389, room: 389, later: () => [], continues: () => true }),
        rtl,
        equationLayoutOf: () => null,
      }),
      0,
      0,
      0
    ).destination.positionPt;

  test('a center tab and a right-to-left line do not use the end of the passage', () => {
    expect(placed('right', false)).toBe(389);
    expect(placed('center', false)).toBe(234);
    expect(placed('right', true)).toBe(468);
  });
});

/** 222 pt of text, wider than the 176 pt before an object at 185 pt. */
const WIDE = 'B09 Edges of the square and the frame';
const tabOf = (line: LineRecord) => line.spans.find((span) => span.text === '\t')!;
/** The text after the tab before and after `x`, where the object is, and where each part is. */
function partsAround(line: LineRecord, x: number) {
  const after = line.spans.slice(line.spans.indexOf(tabOf(line)) + 1);
  const part = (spans: typeof after) => {
    const shown = { ...line, spans };
    const text = spans.map((span) => span.text).join('');
    return { text: text.trim(), start: startOf(shown), end: endOf(shown) };
  };
  return {
    first: part(after.filter((span) => span.box.x < x)),
    second: part(after.filter((span) => span.box.x >= x)),
  };
}

describe('text wider than the first of two passages', () => {
  const INDENTS = '<w:ind w:left="720" w:right="720"/>';

  for (const mode of [14, 15])
    for (const relativeTo of ['margin', 'indent'])
      test.each([
        // The pen after `A09` is at 18 pt, or at 54 pt with the indents.
        ['', 20, 'B09 Edges of the square', 38, 'and the frame'],
        [INDENTS, 26, 'B09 Edges of the', 80, 'square and the frame'],
      ])(
        `mode ${mode}, ${relativeTo}, "%s": the words that fit end at the object`,
        (properties, width, first, start, second) => {
          const content = run('A09') + ptab(relativeTo) + run(WIDE);
          const lines = lay(source(content, { x: 185 }, properties), mode);
          expect(texts(lines)).toEqual([`A09\t${WIDE}`]);
          expect(tabOf(lines[0]!).box.width).toBeCloseTo(width, 4);
          const parts = partsAround(lines[0]!, 185);
          expect(parts.first.text).toBe(first);
          expect(parts.first.start).toBeCloseTo(start, 4);
          expect(parts.first.end).toBeCloseTo(176, 4);
          expect(parts.second.text).toBe(second);
          expect(parts.second.start).toBeCloseTo(250.5, 4);
        }
      );

  test.each([
    [['B09 Ed', 'ges of the squ', 'are and the fr', 'ame']],
    [['B09 Edges of the square ', 'and the frame']],
    // The space that opens a run hangs at the end of the first passage.
    [['B09 Edges of the square', ' and the frame']],
    [['B09', ' ', 'Edges of the', ' ', 'square', ' ', 'and', ' the', ' frame']],
  ])('split runs %j keep the places of one run', (pieces) => {
    const content = run('A09') + ptab() + pieces.map(run).join('');
    const lines = lay(source(content, { x: 185 }));
    expect(texts(lines)).toEqual([`A09\t${WIDE}`]);
    expect(tabOf(lines[0]!).box.width).toBeCloseTo(20, 4);
    const parts = partsAround(lines[0]!, 185);
    expect(parts.first.text).toBe('B09 Edges of the square');
    expect(parts.first.start).toBeCloseTo(38, 4);
    expect(parts.first.end).toBeCloseTo(176, 4);
    expect(parts.second.text).toBe('and the frame');
    expect(parts.second.start).toBeCloseTo(250.5, 4);
  });

  test('a line below the object aligns the whole text at the margin', () => {
    const content = run('A09') + ptab() + run(WIDE);
    const lines = lay(source(run('X'), { x: 185, height: 10 }, '', paragraph(content)));
    expect(texts(lines)).toEqual(['X', `A09\t${WIDE}`]);
    expect(tabOf(lines[1]!).box.width).toBeCloseTo(468 - 222 - 18, 4);
    expect(endOf(lines[1]!)).toBeCloseTo(468, 4);
  });

  test.each([
    // The right indent is at 243 pt, before the end of the object at 250.5 pt.
    ['a right indent before the second passage', '<w:ind w:right="4500"/>', ptab()],
    ['a justified paragraph', '<w:jc w:val="both"/>', ptab()],
    [
      'an ordinary right stop',
      '<w:tabs><w:tab w:val="right" w:pos="3520"/></w:tabs>',
      `<w:r>${SIZE}<w:tab/></w:r>`,
    ],
  ])('%s keeps the text at the pen', (_name, properties, tab) => {
    const lines = lay(source(run('A09') + tab + run(WIDE), { x: 185 }, properties));
    expect(tabOf(lines[0]!).box.width).toBeCloseTo(0, 4);
    expect(partsAround(lines[0]!, 185).first.start).toBeCloseTo(18, 4);
  });
});

// The space between two contours (`wp:wrapTight`, `CT_WrapTight`, 20.4.2.19, and `wp:wrapThrough`,
// `CT_WrapThrough`, 20.4.2.18) can be too narrow for the text after the tab. The text then goes
// on in the next passage of the line that is wide enough, as beside two square objects.
describe('text after a right positional tab beside two objects', () => {
  const DISTANCES = `wrapText="bothSides" distL="${9 * EMU}" distR="${9 * EMU}"`;
  const RECTANGLE = polygon([
    [0, 0],
    [0, 21_600],
    [21_600, 21_600],
    [21_600, 0],
  ]);
  const WRAPS = {
    tight: `<wp:wrapTight ${DISTANCES}>${RECTANGLE}</wp:wrapTight>`,
    through: `<wp:wrapThrough ${DISTANCES}>${RECTANGLE}</wp:wrapThrough>`,
    square: `<wp:wrapSquare ${DISTANCES}/>`,
  };
  type Wrap = keyof typeof WRAPS;

  /** The first object keeps text out of 176 pt to 259.5 pt. The next passage is `gap` wide. */
  function layBesideTwo(wrap: Wrap, gap: number, content: string, width = 65.5) {
    const second = floatRun({
      kind: 'picture',
      rot: 0,
      size: { width, height: 72 },
      horizontal: offset('H', 'column', 259.5 + gap + 9),
      vertical: offset('V', 'paragraph', 0),
      dist: { t: 0, b: 0, l: 9, r: 9 },
      wrap: WRAPS[wrap],
    });
    return lay(source(second + content, { x: 185, wrap: WRAPS[wrap] }));
  }

  for (const wrap of ['tight', 'through', 'square'] as const) {
    test.each([
      // 10 pt holds no word, so the text goes on after the second object, at 353 pt.
      [10, [['and the frame', 353]]],
      // 30 pt holds one word. The rest goes on after the second object, at 373 pt.
      [
        30,
        [
          ['and', 259.5],
          ['the frame', 373],
        ],
      ],
    ] as const)(`${wrap} wrap: the text uses the passages after a %i pt gap`, (gap, places) => {
      const lines = layBesideTwo(wrap, gap, run('A09') + ptab() + run(WIDE));
      expect(texts(lines)).toEqual([`A09\t${WIDE}`]);
      expect(tabOf(lines[0]!).box.width).toBeCloseTo(20, 4);
      const { first, second } = partsAround(lines[0]!, 185);
      expect(first.text).toBe('B09 Edges of the square');
      expect(first.start).toBeCloseTo(38, 4);
      expect(first.end).toBeCloseTo(176, 4);
      expect(second.text).toBe('and the frame');
      const words = visible(lines[0]!).filter((span) => span.box.x >= 185);
      for (const [text, start] of places) {
        const word = text.split(' ')[0]!;
        expect(words.find((span) => span.text.startsWith(word))!.box.x).toBeCloseTo(start, 4);
      }
    });

    // The second object, with its wrap distance, ends at the margin or 10 pt before it.
    test.each([180.5, 170.5])(
      `${wrap} wrap: without a later passage that holds text, a %f pt object keeps the text at the pen`,
      (width) => {
        const content = run('A09') + ptab() + run(WIDE);
        const lines = layBesideTwo(wrap, 10, content, width);
        expect(texts(lines).map((text) => text.trim())).toEqual([
          'A09\tB09 Edges of the square',
          'and the frame',
        ]);
        expect(tabOf(lines[0]!).box.width).toBeCloseTo(0, 4);
        expect(partsAround(lines[0]!, 185).first.start).toBeCloseTo(18, 4);
        expect(startOf(lines[1]!)).toBeCloseTo(0, 4);
      }
    );
  }

  test.each([
    [['B09 Ed', 'ges of the squ', 'are and the fr', 'ame']],
    [['B09 Edges of the square', ' and the frame']],
  ])('split runs %j pass over the narrow gap', (pieces) => {
    const lines = layBesideTwo('tight', 10, run('A09') + ptab() + pieces.map(run).join(''));
    expect(texts(lines)).toEqual([`A09\t${WIDE}`]);
    const { first, second } = partsAround(lines[0]!, 185);
    expect(first.text).toBe('B09 Edges of the square');
    expect(first.end).toBeCloseTo(176, 4);
    expect(second.text).toBe('and the frame');
    expect(second.start).toBeCloseTo(353, 4);
  });

  test.each([
    ['tight', 259.5],
    ['through', 259.5],
    ['square', 353],
  ] as const)('%s wrap: a short word without the tab goes on at %f pt', (wrap, start) => {
    // The first word is 168 pt wide, so `a` does not fit before the first object.
    const lines = layBesideTwo(wrap, 10, run(`${'w'.repeat(28)} a`));
    expect(lines).toHaveLength(1);
    const word = visible(lines[0]!).find((span) => span.text.startsWith('a'))!;
    expect(word.box.x).toBeCloseTo(start, 4);
  });

  test('a pen outside the passages does not continue in a later one', () => {
    const none = { top: 0, right: 0, bottom: 0, left: 0 };
    const zone = (x: number, width: number): ExclusionZone => {
      const bounds = { x, y: 0, width, height: 72 };
      return {
        drawingNodeId: `object-${x}`,
        anchorParagraphId: 'paragraph',
        anchorModelStart: 0,
        sourceOrder: 0,
        paintLayer: 'inFront',
        relativeHeight: 1,
        allowOverlap: true,
        columnIndex: 0,
        y: 0,
        verticalBand: bounds,
        input: {
          mode: 'through',
          contentBounds: bounds,
          polygon: null,
          clipPolygon: null,
          wrapDistances: none,
          effectInsets: none,
          textSide: 'bothSides',
          contentLeft: 0,
          contentRight: 468,
        },
      };
    };
    const zones = [zone(176, 83.5), zone(269.5, 83.5)];
    const line = emptyPendingLine(0, DEFAULT_CJK_TYPOGRAPHY);
    const probe = createLineExclusionProbe({
      line: () => line,
      top: () => 0,
      left: 0,
      right: 468,
      lineSpacing: { rule: 'auto', value: 240 },
      initialMetrics: { height: 14, baseline: 11 },
    });
    // In the first passage, in the first object, in the narrow gap, and in the last passage.
    expect(
      [18, 200, 262, 400].map((penX) => {
        const passage = probe.passageEnd(zones, penX)!;
        return [passage.end, passage.continues()];
      })
    ).toEqual([
      [176, true],
      [269.5, false],
      [269.5, true],
      [468, false],
    ]);
    // The later passages that hold text, for the same pens. The narrow gap holds none.
    const last = { start: 353, end: 468 };
    expect([18, 200, 262, 400].map((penX) => probe.passageEnd(zones, penX)!.later(468))).toEqual([
      [last],
      [],
      [last],
      [],
    ]);
    expect(probe.passageEnd(zones, 18)!.room).toBeCloseTo(158, 4);
    // A stated position limits them: 7 pt of the last passage holds no text.
    expect(probe.passageEnd(zones, 18)!.later(400)).toEqual([{ start: 353, end: 400 }]);
    expect(probe.passageEnd(zones, 18)!.later(360)).toEqual([]);
  });
});

// The text after a right `w:ptab` (`CT_PTab`, 17.3.3.23) goes whole to a later passage beside a
// `wp:wrapSquare` object (`CT_WrapSquare`, 20.4.2.17) when no word of it fits at the pen. The tab
// then aligns the text in that passage, so the text does not start at the edge of the object.
describe('text that fits only in a later passage', () => {
  /** 198 pt of text. Its first word is 30 pt wide. */
  const FIELD = 'Edges of the square and the frame';
  /** Text that puts the pen at 150 pt, 26 pt before the end of the first passage at 176 pt. */
  const PREFIX = 'a'.repeat(25);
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

  for (const mode of [14, 15])
    test.each([
      ['margin', [FIELD]],
      ['indent', [FIELD]],
      ['margin', ['Ed', 'ges of the squ', 'are and the fr', 'ame']],
      ['margin', ['Edges', ' of the square ', 'and the frame']],
    ])(`mode ${mode}, %s, runs %j: the text ends at the right margin`, (relativeTo, pieces) => {
      const content = run(PREFIX) + ptab(relativeTo) + pieces.map(run).join('');
      const lines = lay(source(content, { x: 185 }), mode);
      expect(texts(lines)).toEqual([`${PREFIX}\t${FIELD}`]);
      expect(tabOf(lines[0]!).box.width).toBeCloseTo(120, 4);
      const { first, second } = partsAround(lines[0]!, 185);
      expect(first.text).toBe('');
      expect(second.text).toBe(FIELD);
      expect(second.start).toBeCloseTo(270, 4);
      expect(second.end).toBeCloseTo(468, 4);
    });

  test('a passage between two objects gives the same place', () => {
    // The line starts at 74.5 pt, so the pen is at 146.5 pt with 29.5 pt before the second object.
    const prefix = '0'.repeat(12);
    const content = object(185) + run(prefix) + ptab() + run(FIELD);
    const lines = lay(source(content, { x: 0, wrap: SQUARE }));
    expect(texts(lines)).toEqual([`${prefix}\t${FIELD}`]);
    expect(startOf(lines[0]!)).toBeCloseTo(74.5, 4);
    expect(tabOf(lines[0]!).box.width).toBeCloseTo(123.5, 4);
    const { second } = partsAround(lines[0]!, 185);
    expect(second.start).toBeCloseTo(270, 4);
    expect(second.end).toBeCloseTo(468, 4);
  });

  test('a justified paragraph aligns text that does not wrap', () => {
    const content = run(PREFIX) + ptab() + run(FIELD);
    const lines = lay(source(content, { x: 185 }, '<w:jc w:val="both"/>'));
    expect(texts(lines)).toEqual([`${PREFIX}\t${FIELD}`]);
    expect(partsAround(lines[0]!, 185).second.start).toBeCloseTo(270, 4);
  });

  test.each([
    ['indent', 396],
    ['margin', 468],
  ])('with a right indent, a tab relative to the %s ends the text at %i pt', (relativeTo, end) => {
    const text = 'Edges of the square';
    const content = run(PREFIX) + ptab(relativeTo) + run(text);
    const lines = lay(source(content, { x: 185 }, '<w:ind w:right="1440"/>'));
    expect(texts(lines)).toEqual([`${PREFIX}\t${text}`]);
    const { second } = partsAround(lines[0]!, 185);
    expect(second.start).toBeCloseTo(end - 114, 4);
    expect(second.end).toBeCloseTo(end, 4);
  });

  test.each([
    // No word fits in 20 pt, so the text goes to the passage after the second object.
    [20, 246, 396],
    // The first word fits in 40 pt, so the text starts there and goes on after the object.
    [40, 0, 259.5],
  ])('a %i pt gap between two objects gives a %f pt tab', (gap, width, start) => {
    const text = 'Edges of the';
    const content = object(259.5 + gap + 9) + run(PREFIX) + ptab() + run(text);
    const lines = lay(source(content, { x: 185, wrap: SQUARE }));
    expect(texts(lines)).toEqual([`${PREFIX}\t${text}`]);
    expect(tabOf(lines[0]!).box.width).toBeCloseTo(width, 4);
    expect(partsAround(lines[0]!, 185).second.start).toBeCloseTo(start, 4);
  });

  test('a first word that fits at the pen still ends at the object', () => {
    const prefix = 'a'.repeat(23);
    const lines = lay(source(run(prefix) + ptab() + run(FIELD), { x: 185 }));
    expect(texts(lines)).toEqual([`${prefix}\t${FIELD}`]);
    expect(tabOf(lines[0]!).box.width).toBeCloseTo(8, 4);
    const { first, second } = partsAround(lines[0]!, 185);
    expect(first.text).toBe('Edges');
    expect(first.end).toBeCloseTo(176, 4);
    expect(second.text).toBe('of the square and the frame');
    expect(second.start).toBeCloseTo(250.5, 4);
  });

  test('text wider than the later passage starts at the edge of the object', () => {
    // 228 pt of text, and a later passage of 217.5 pt.
    const content = run(PREFIX) + ptab() + run('Edges of the square and the long frame');
    const lines = lay(source(content, { x: 185 }));
    expect(lines).toHaveLength(2);
    expect(tabOf(lines[0]!).box.width).toBeCloseTo(0, 4);
    expect(partsAround(lines[0]!, 185).second.start).toBeCloseTo(250.5, 4);
  });

  test('without a later passage the text opens the next line', () => {
    // The passage ends at 389 pt and the object ends 4.5 pt before the margin.
    const prefix = 'a'.repeat(61);
    const lines = lay(source(run(prefix) + ptab() + run(FIELD)));
    expect(texts(lines)).toEqual([`${prefix}\t`, FIELD]);
    expect(tabOf(lines[0]!).box.width).toBeCloseTo(0, 4);
    expect(startOf(lines[1]!)).toBeCloseTo(0, 4);
  });

  test('text that holds a picture moves only when its first word does not fit', () => {
    // `onLine` gives null for each room when the text holds a picture.
    const stop = (wordWidth: number) =>
      stopInLaterPassage(
        468,
        { end: 176, room: 26, later: () => [{ start: 250.5, end: 468 }] },
        {
          segment: { width: 198, inkWidth: 198 },
          onLine: () => null,
          wordAfter: () => ({ width: wordWidth, choppable: true, parts: [] }),
        }
      );
    expect(stop(30)).toBe(468);
    expect(stop(20)).toBeUndefined();
  });
});

test('a warm layout follows the object to a new place', () => {
  // The object is in the first paragraph, so the paragraph with the tab stays the same.
  const at = (x: number) => source(run('Anchor'), { x }, '', paragraph(ptab() + run(LONG)));
  const cache = createParagraphLayoutCache<readonly PendingLine[]>();
  const geometry = (lines: readonly LineRecord[]) =>
    lines.map((line) => [line.box, line.spans.map((span) => [span.text, span.box])]);
  for (const [x, end] of [
    [398, 389],
    [380, 371],
    [0, 468],
    [398, 389],
  ] as const) {
    const warm = lay(at(x), 15, { cache });
    expect(geometry(warm)).toEqual(geometry(lay(at(x))));
    expect(texts(warm)).toEqual(['Anchor', `\t${LONG}`]);
    expect(endOf(warm[1]!)).toBeCloseTo(end, 4);
  }
});

describe('a right positional tab in a header', () => {
  /** The header lines and the left edge of the header on the page. The margins are 50 pt. */
  async function headerLines(mode: number, x: number, text: string, float: FloatOptions = {}) {
    const object = floatRun({
      kind: 'picture',
      rot: 0,
      size: { width: 65.5, height: 60 },
      horizontal: offset('H', 'page', x),
      vertical: offset('V', 'paragraph', 0),
      dist: { t: 0, b: 0, l: 9, r: 0 },
      ...float,
    });
    const { page } = await layOutTurnedFloat({
      mode,
      story: 'header',
      float: {},
      headerBlocks: ['margin', 'indent']
        .map((relativeTo, index) =>
          paragraph((index === 0 ? object : '') + ptab(relativeTo) + run(text))
        )
        .join(''),
    });
    const header = page.header!;
    const lines = header.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph' ? [...fragment.lines] : []
    );
    return { left: header.box.x - page.box.x, lines };
  }

  /** The ends of the header lines, from the left edge of the page. */
  async function headerEnds(...input: Parameters<typeof headerLines>) {
    const { left, lines } = await headerLines(...input);
    return lines.map((line) => left + endOf(line));
  }

  test('text wider than the first passage goes on after an object in mode 15', async () => {
    const { left, lines } = await headerLines(15, 235, WIDE);
    expect(texts(lines)).toEqual([`\t${WIDE}`, `\t${WIDE}`]);
    for (const line of lines) {
      expect(tabOf(line).box.width).toBeCloseTo(14, 4);
      const { first, second } = partsAround(line, 235 - left);
      expect(first.text).toBe('B09 Edges of the square and');
      expect(left + first.start).toBeCloseTo(64, 4);
      expect(left + first.end).toBeCloseTo(226, 4);
      expect(second.text).toBe('the frame');
      expect(left + second.start).toBeCloseTo(300.5, 4);
    }
  });

  test('a header that does not wrap keeps wide text at the right margin', async () => {
    const ends = await headerEnds(14, 235, WIDE);
    expect(ends).toEqual([expect.closeTo(550, 4), expect.closeTo(550, 4)]);
  });

  // Before mode 15, a header paragraph (`w:hdr`, `CT_HdrFtr`, 17.10.4) does not wrap around its
  // floating objects, so the text ends at the right margin for each wrap distance.
  test.each([
    [14, 550, 550],
    [15, 461, 452],
  ])(
    'mode %i ends each line at %i pt for a 9 pt wrap distance and %i pt for 18 pt',
    async (mode, narrow, wide) => {
      for (const text of [SHORT, LONG]) {
        const ends = await headerEnds(mode, 470, text);
        expect(ends).toEqual([expect.closeTo(narrow, 4), expect.closeTo(narrow, 4)]);
      }
      const wider = await headerEnds(mode, 470, SHORT, { dist: { t: 0, b: 0, l: 18, r: 0 } });
      expect(wider).toEqual([expect.closeTo(wide, 4), expect.closeTo(wide, 4)]);
    }
  );

  test('an object at the left margin leaves the stops at the right margin', async () => {
    const ends = await headerEnds(15, 50, SHORT);
    expect(ends).toEqual([expect.closeTo(550, 4), expect.closeTo(550, 4)]);
  });
});
