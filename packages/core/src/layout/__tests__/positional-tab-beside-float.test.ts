// A right-aligned positional tab (`w:ptab`, `CT_PTab`, ECMA-376 Part 1, 17.3.3.23) beside a
// floating object ends its text at the end of the passage: the edge of the object less its wrap
// distance (`distL` of `wp:wrapSquare`, `CT_WrapSquare`, 20.4.2.17), or its contour
// (`wp:wrapThrough`, `CT_WrapThrough`, 20.4.2.18). The text stays on its line.

import { describe, expect, test } from 'bun:test';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import type { PendingLine } from '../paragraph-flow.ts';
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
        passageEnd: () => 389,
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
  /** The ends of the header lines, from the left edge of the page. The margins are 50 pt. */
  async function headerEnds(mode: number, x: number, text: string, float: FloatOptions = {}) {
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
    return header.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph'
        ? fragment.lines.map((line) => header.box.x - page.box.x + endOf(line))
        : []
    );
  }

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
