// AutoFit widths hold the em that a hinted bullet reserves while lines break.
//
// A bullet U+2022 under `w:rFonts` `w:hint="eastAsia"` (CT_Fonts, ECMA-376 Part 1 §17.3.2.26;
// ST_Hint, §17.18.41) counts as one em when a line is filled. An AutoFit column (`w:tblLayout`,
// CT_TblLayoutType, §17.4.52; ST_TblLayoutType, §17.18.87) takes its content widths, so it must
// hold the same em, or a label wraps in its own cell. The standard defines the hint for font
// slots only, so the em is an observed layout rule. The glyphs keep their measured advances.

import { describe, expect, test } from 'bun:test';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord, TextMeasurer } from '../semantic-records.ts';
import { paragraphContentWidthsPt } from '../table-autofit-widths.ts';
import { loadBody } from './float-over-table-harness.ts';

const HINT = '<w:rFonts w:hint="eastAsia"/>';
const size = (points: number) => `<w:sz w:val="${points * 2}"/>`;
const PLAIN = size(12);
const HINTED = HINT + PLAIN;

/** A space is 0.278 em, every other character except the bullet 0.5 em. */
const emMeasurer = (bullet: number): TextMeasurer => ({
  measure: (text, style) =>
    [...text].reduce((sum, char) => sum + (char === '•' ? bullet : char === ' ' ? 0.278 : 0.5), 0) *
    style.fontSizePt,
  lineMetrics: () => ({ height: 14, baseline: 11 }),
});
const narrow = emMeasurer(0.34);

const run = (text: string, props: string) =>
  `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

/** `w:tabs` (CT_Tabs, ECMA-376 Part 1 §17.3.1.38) with stops at positions in twips. */
const tabStops = (...stops: readonly (readonly [alignment: string, twips: number])[]) =>
  `<w:tabs>${stops.map(([val, pos]) => `<w:tab w:val="${val}" w:pos="${pos}"/>`).join('')}</w:tabs>`;

/** `w:ptab` (CT_PTab, ECMA-376 Part 1 §17.3.3.23; ST_PTabAlignment, §17.18.71). */
const positionalTab = (alignment: string, relativeTo = 'margin') =>
  `<w:r><w:ptab w:relativeTo="${relativeTo}" w:alignment="${alignment}" w:leader="none"/></w:r>`;
const PTAB_ALIGNMENTS = ['left', 'center', 'right'];
/** No custom stop, and then one stop of each alignment at 60 pt. */
const STOPS = [
  '',
  ...['left', 'center', 'right', 'decimal'].map((alignment) => tabStops([alignment, 1200])),
];

// At 12 pt: `Item` is 24 pt, the space 3.336 pt, and the bullet 4.08 pt.
const LABEL = 31.416;
/** One em less the measured bullet, at 12 pt. */
const SURPLUS = 7.92;

describe('paragraph content widths', () => {
  const widths = (runs: string, pPr = '', measurer = narrow) => {
    const body = (loadBody(`<w:p><w:pPr>${pPr}</w:pPr>${runs}</w:p>`).root as OoxmlElement)
      .children[0] as OoxmlElement;
    return paragraphContentWidthsPt(body.children[0] as OoxmlElement, {
      context: { measurer },
      view: {
        styleCascade: undefined,
        displayMode: 'all-markup',
        authorFilter: undefined,
        readNested: () => null,
      },
      tableCellStyle: undefined,
    });
  };
  const expectWidths = (actual: ReturnType<typeof widths>, min: number, max: number) => {
    expect(actual.min).toBeCloseTo(min, 6);
    expect(actual.max).toBeCloseTo(max, 6);
  };

  test.each([10, 12, 14])('hold one em for the bullet at %d pt', (points) => {
    const plain = widths(run('• Item', size(points)));
    expectWidths(plain, 2 * points, 2.618 * points);
    // The label is the widest word, so only the unwrapped width grows.
    expectWidths(widths(run('• Item', HINT + size(points))), 2 * points, 3.278 * points);
    expectWidths(widths(run('•', size(points))), 0.34 * points, 0.34 * points);
    expectWidths(widths(run('•', HINT + size(points))), points, points);
  });

  test('hold the em across runs, for the run that holds the bullet', () => {
    expectWidths(widths(run('•', HINTED) + run(' Item', PLAIN)), 24, LABEL + SURPLUS);
    expectWidths(widths(run('•', HINTED) + run(' ', PLAIN) + run('Item', HINTED)), 24, 39.336);
    expectWidths(widths(run('•', PLAIN) + run(' Item', HINTED)), 24, LABEL);
  });

  test('hold an em for each bullet', () => {
    expectWidths(widths(run('• Item •', PLAIN)), 24, 38.832);
    expectWidths(widths(run('• Item •', HINTED)), 24, 38.832 + 2 * SURPLUS);
    expectWidths(widths(run('••', HINTED)), 24, 24);
  });

  test('hold the em in the segment that the bullet stands in', () => {
    // A line can end between a hinted bullet and its Latin label, but not before `)`.
    expectWidths(widths(run('•Item', PLAIN)), 28.08, 28.08);
    expectWidths(widths(run('•Item', HINTED)), 24, 36);
    expectWidths(widths(run('•)', PLAIN)), 10.08, 10.08);
    expectWidths(widths(run('•)', HINTED)), 18, 18);
    expectWidths(widths(run('•', HINTED) + run(')', PLAIN)), 18, 18);
  });

  test('take the em from the scaled and spaced face', () => {
    expectWidths(widths(run('•', `${HINTED}<w:w w:val="200"/>`)), 24, 24);
    expectWidths(widths(run('•', `${HINTED}<w:spacing w:val="20"/>`)), 13, 13);
  });

  test('end the room at a tab and at a line break', () => {
    // `w:tab` (CT_Empty, ECMA-376 Part 1 §17.3.3.32) puts the text after it at 36 pt.
    const tabs = '<w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs>';
    const around = (before: string, element: string, after: string, props: string) =>
      `<w:r><w:rPr>${props}</w:rPr><w:t>${before}</w:t>${element}<w:t>${after}</w:t></w:r>`;
    for (const props of [PLAIN, HINTED])
      expectWidths(widths(around('•', '<w:tab/>', 'Item', props), tabs), 24, 60);
    expectWidths(widths(around('Item', '<w:tab/>', '•', PLAIN), tabs), 24, 40.08);
    expectWidths(widths(around('Item', '<w:tab/>', '•', HINTED), tabs), 24, 48);

    expectWidths(widths(around('•', '<w:br/>', 'Item', HINTED)), 24, 24);
    expectWidths(widths(around('Item', '<w:br/>', '• Item', HINTED)), 24, LABEL + SURPLUS);
  });

  describe('at a custom tab stop', () => {
    const FIFTEEN = '•ABCDEFGHIJKLMNO';
    const tabRun = '<w:r><w:tab/></w:r>';
    /** `M00`, 18 pt wide, and then a tab before each label. */
    const tabbed = (labels: readonly string[], props: string) =>
      run('M00', PLAIN) + labels.map((label) => tabRun + run(label, props)).join('');
    const maxOf = (runs: string, pPr: string) => widths(runs, pPr).max;

    // `w:tab` (CT_TabStop, §17.3.1.37; ST_TabJc, §17.18.84) at 60 pt. The label is 16.08 pt,
    // 40.08 pt, or 94.08 pt wide, and its hinted bullet adds 7.92 pt.
    test.each([
      ['right', '•No', 60, 60],
      ['right', '•Labels', 60, 66],
      ['right', FIFTEEN, 112.08, 120],
      ['right', 'Labels', 60, 60],
      ['center', '•No', 68.04, 72],
      ['center', '•Labels', 80.04, 84],
      ['center', FIFTEEN, 112.08, 120],
      ['center', 'Labels', 78, 78],
      // Left and decimal stops start the label at the stop.
      ['left', '•No', 76.08, 84],
      ['left', '•Labels', 100.08, 108],
      ['decimal', '•No', 76.08, 84],
    ])('%s: "%s" takes %d pt, or %d pt with the hint', (alignment, label, plain, hinted) => {
      const tabs = tabStops([alignment, 1200]);
      for (const [props, expected] of [
        [PLAIN, plain],
        [HINTED, hinted],
      ] as const) {
        const [first, rest] = [label.slice(0, 1), label.slice(1)];
        const whole = widths(tabbed([label], props), tabs);
        const split = widths(tabbed([first], props) + run(rest, props), tabs);
        const oneRun = widths(
          `<w:r><w:rPr>${props}</w:rPr><w:t>M00</w:t><w:tab/><w:t>${label}</w:t></w:r>`,
          tabs
        );
        for (const actual of [whole, split, oneRun]) expect(actual.max).toBeCloseTo(expected, 6);
        // The alignment of the stop never changes the minimum.
        expect(whole.min).toBe(widths(tabbed([label], props), tabStops(['left', 1200])).min);
      }
    });

    test('spaces at the line end hang', () => {
      for (const [alignment, expected] of [
        ['right', 66],
        ['center', 84],
      ] as const) {
        const tabs = tabStops([alignment, 1200]);
        expect(maxOf(tabbed(['•Labels  '], HINTED), tabs)).toBeCloseTo(expected, 6);
        expect(maxOf(tabbed(['•Labels'], HINTED) + run('  ', PLAIN), tabs)).toBeCloseTo(
          expected,
          6
        );
      }
    });

    test('a tab with no text after it reaches the stop', () => {
      for (const alignment of ['right', 'center']) {
        const tabs = tabStops([alignment, 1200]);
        expect(maxOf(tabRun, tabs)).toBeCloseTo(60, 6);
        // The spaces stand before the tab, so they do not hang.
        expect(maxOf(run('M00  ', PLAIN) + tabRun, tabs)).toBeCloseTo(60, 6);
      }
    });

    test('the next tab starts where the aligned label ends', () => {
      for (const props of [PLAIN, HINTED]) {
        const toLeft = tabStops(['right', 1200], ['left', 2000]);
        expect(maxOf(tabbed(['•No', 'End'], props), toLeft)).toBeCloseTo(118, 6);
        // The label ends at 112.08 pt, past both stops. The next default stop is at 144 pt.
        expect(maxOf(tabbed([FIFTEEN, 'End'], props), toLeft)).toBeCloseTo(162, 6);
      }
      const rights = tabStops(['right', 1200], ['right', 2400]);
      const centers = tabStops(['center', 1200], ['center', 2400]);
      for (const [props, long, centered] of [
        [PLAIN, 154.08, 140.04],
        [HINTED, 162, 144],
      ] as const) {
        expect(maxOf(tabbed(['•No', '•Labels'], props), rights)).toBeCloseTo(120, 6);
        expect(maxOf(tabbed(['•No', FIFTEEN], props), rights)).toBeCloseTo(long, 6);
        expect(maxOf(tabbed(['•No', '•Labels'], props), centers)).toBeCloseTo(centered, 6);
      }
    });

    test('a line break ends the label', () => {
      const lineBreak = '<w:r><w:br/></w:r>';
      const label = tabbed(['•Labels'], HINTED);
      for (const [alignment, expected] of [
        ['right', 66],
        ['center', 84],
      ] as const) {
        const tabs = tabStops([alignment, 1200]);
        expect(maxOf(label + lineBreak + run('Item', PLAIN), tabs)).toBeCloseTo(expected, 6);
        expect(maxOf(run('Item', PLAIN) + lineBreak + label, tabs)).toBeCloseTo(expected, 6);
      }
    });

    test('the stop counts from the content origin of an indented paragraph', () => {
      // `w:ind` (CT_Ind, §17.3.1.12): a left indent of 20 pt, and a first line of 10 pt.
      const right = tabStops(['right', 1200]);
      const left = `${right}<w:ind w:left="400"/>`;
      expect(maxOf(tabbed(['•No'], PLAIN), left)).toBeCloseTo(60, 6);
      expect(maxOf(tabbed(['•No'], HINTED), left)).toBeCloseTo(62, 6);
      const firstLine = `${right}<w:ind w:firstLine="200"/>`;
      expect(maxOf(tabbed(['•Labels'], PLAIN), firstLine)).toBeCloseTo(68.08, 6);
      expect(maxOf(tabbed(['•Labels'], HINTED), firstLine)).toBeCloseTo(76, 6);
    });

    test('a right-to-left paragraph measures each stop as a left stop', () => {
      const bidi = '<w:bidi/>';
      const label = tabbed(['•Labels'], HINTED);
      for (const alignment of ['right', 'center'])
        expect(widths(label, tabStops([alignment, 1200]) + bidi)).toEqual(
          widths(label, tabStops(['left', 1200]) + bidi)
        );
    });

    // Custom stops and `w:defaultTabStop` (§17.15.1.25) do not affect a `w:ptab`. The standard
    // does not say what it adds to a column that takes its content width. Measured layouts add
    // nothing, so the width is the text before it, the text after it, and the bullet's room.
    test.each([
      ['', 'Labels', 36, 36],
      ['', '•Label', 34.08, 42],
      ['M00', '•No', 34.08, 42],
      ['M00', '•No.2', 46.08, 54],
      ['M00', 'Plain', 48, 48],
      ['M00', 'Longer title', 87.336, 87.336],
      ['M00', '•One Two', 61.416, 69.336],
    ])('a positional tab between "%s" and "%s" uses no stop', (before, label, plain, hinted) => {
      const start = before && run(before, PLAIN);
      for (const [props, expected] of [
        [PLAIN, plain],
        [HINTED, hinted],
      ] as const) {
        const { min } = widths(start + tabRun + run(label, props));
        for (const alignment of PTAB_ALIGNMENTS)
          for (const relativeTo of ['margin', 'indent'])
            for (const stops of STOPS) {
              const runs = start + positionalTab(alignment, relativeTo) + run(label, props);
              // A line can still end at the positional tab, as it can at an ordinary tab.
              expectWidths(widths(runs, stops), min, expected);
            }
      }
      // An ordinary tab still moves the label to the stop at 60 pt.
      const ordinary = maxOf(start + tabRun + run(label, PLAIN), tabStops(['left', 1200]));
      expect(ordinary).toBeCloseTo(60 + plain - (before ? 18 : 0), 6);
    });

    test('a positional tab ends the label of an earlier stop', () => {
      for (const [alignment, label, plain, hinted] of [
        ['right', '•No', 60, 60],
        ['right', FIFTEEN, 112.08, 120],
        ['center', '•No', 68.04, 72],
        ['left', '•No', 76.08, 84],
      ] as const) {
        const stops = tabStops([alignment, 1200]);
        for (const [props, end] of [
          [PLAIN, plain],
          [HINTED, hinted],
        ] as const) {
          const labeled = tabbed([label], props);
          expect(maxOf(labeled, stops)).toBeCloseTo(end, 6);
          for (const positional of PTAB_ALIGNMENTS.map((value) => positionalTab(value))) {
            expect(maxOf(labeled + positional, stops)).toBeCloseTo(end, 6);
            // `End` is 18 pt wide. It starts where the label and its room end.
            expect(maxOf(labeled + positional + run('End', PLAIN), stops)).toBeCloseTo(end + 18, 6);
          }
        }
      }
    });

    test('an ordinary tab after a positional tab still uses the stops', () => {
      for (const alignment of PTAB_ALIGNMENTS)
        for (const props of [PLAIN, HINTED]) {
          const runs =
            run('M00', PLAIN) +
            positionalTab(alignment) +
            run('•No', props) +
            tabRun +
            run('End', PLAIN);
          // The label ends at 34.08 pt. The next default stop is at 36 pt.
          expect(maxOf(runs, '')).toBeCloseTo(54, 6);
          expect(maxOf(runs, tabStops(['left', 1200]))).toBeCloseTo(78, 6);
          expect(maxOf(runs, tabStops(['right', 1200]))).toBeCloseTo(60, 6);
        }
    });

    test('a positional tab with no text after it adds no width', () => {
      for (const alignment of PTAB_ALIGNMENTS)
        for (const stops of STOPS) {
          const tab = positionalTab(alignment);
          expect(maxOf(tab, stops)).toBe(0);
          // The spaces stand before the tab, so they do not hang. Spaces after it do.
          expect(maxOf(run('M00  ', PLAIN) + tab, stops)).toBeCloseTo(24.672, 6);
          expect(maxOf(run('M00', PLAIN) + tab + run('Item  ', PLAIN), stops)).toBeCloseTo(42, 6);
        }
    });

    test('a positional tab adds no width in a right-to-left paragraph', () => {
      const bidi = '<w:bidi/>';
      const [before, after] = [run('M00', PLAIN), run('Plain', PLAIN)];
      for (const alignment of PTAB_ALIGNMENTS)
        for (const stops of STOPS)
          expect(maxOf(before + positionalTab(alignment) + after, stops + bidi)).toBeCloseTo(48, 6);
    });
  });

  test('add nothing to a full-width bullet', () => {
    const wide = emMeasurer(1);
    for (const props of [PLAIN, HINTED])
      expectWidths(widths(run('• Item', props), '', wide), 24, LABEL + SURPLUS);
  });

  test('add nothing for another mark, ordinary text, or a hint that layout ignores', () => {
    for (const text of ['☐ Item', '■ Item', '· Item', 'Item one'])
      expect(widths(run(text, HINTED))).toEqual(widths(run(text, PLAIN)));
    expect(widths(run('• Item', `<w:rFonts w:hint="default"/>${PLAIN}`))).toEqual(
      widths(run('• Item', PLAIN))
    );
    for (const property of ['<w:cs/>', '<w:rtl/>'])
      expect(widths(run('•', HINTED + property))).toEqual(widths(run('•', PLAIN + property)));
  });
});

describe('AutoFit columns', () => {
  const margins = (twips: number) =>
    `<w:tblCellMar><w:left w:w="${twips}" w:type="dxa"/><w:right w:w="${twips}" w:type="dxa"/></w:tblCellMar>`;
  const cell = (runs: string, tcPr = '', pPr = '') =>
    `<w:tc><w:tcPr>${tcPr}</w:tcPr><w:p>${pPr && `<w:pPr>${pPr}</w:pPr>`}${runs}</w:p></w:tc>`;
  const tableOf = (cells: readonly string[], tblPr: string, grid = 2000) =>
    `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid>` +
    cells.map(() => `<w:gridCol w:w="${grid}"/>`).join('') +
    `</w:tblGrid><w:tr>${cells.join('')}</w:tr></w:tbl>`;
  /** The cells of a one-row table on a page with `width` points of text. */
  const cellsOf = (table: string, width = 468) => {
    const result = layoutSemanticDocument(loadBody(`${table}<w:p/>`), 1, {
      measurer: narrow,
      compatibilityMode: 15,
      geometry: { width, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    });
    const fragment = result.pages[0]!.fragments.find(
      (candidate): candidate is TableFragmentRecord => candidate.kind === 'table'
    )!;
    return fragment.rows[0]!.cells.map(({ box, blocks }) => {
      const lines = blocks.flatMap((block) => (block.kind === 'paragraph' ? block.lines : []));
      return {
        x: box.x,
        width: box.width,
        lines: lines.map((line) => line.spans.map((span) => span.text).join('')),
        glyphs: lines.flatMap((line) =>
          line.spans.map((span) => [span.text, span.box.x, span.box.width])
        ),
      };
    });
  };
  const expectColumnWidths = (cells: ReturnType<typeof cellsOf>, expected: readonly number[]) => {
    expect(cells).toHaveLength(expected.length);
    for (const [index, width] of expected.entries())
      expect(cells[index]!.width).toBeCloseTo(width, 3);
  };

  test('only the column after the label moves, by one em less the measured bullet', () => {
    const columns = (props: string) =>
      cellsOf(tableOf([cell(run('• Item', props)), cell(run('Value00', PLAIN))], margins(108)));
    const [plain, hinted] = [columns(PLAIN), columns(HINTED)];
    expectColumnWidths(plain, [LABEL + 10.8, 52.8]);
    expectColumnWidths(hinted, [LABEL + SURPLUS + 10.8, 52.8]);
    expect(hinted[0]!.x).toBe(plain[0]!.x);
    expect(hinted[0]!.glyphs).toEqual(plain[0]!.glyphs);
    expect(hinted[1]!.x - plain[1]!.x).toBeCloseTo(SURPLUS, 3);
    for (const cells of [plain, hinted])
      expect(cells.map(({ lines }) => lines)).toEqual([['• Item'], ['Value00']]);
  });

  test.each([
    ['right', '•No', 60, 60],
    ['right', '•Labels', 60, 66],
    ['right', '•ABCDEFGHIJKLMNO', 112.08, 120],
    ['center', '•No', 68.04, 72],
    ['center', '•Labels', 80.04, 84],
    ['left', '•No', 76.08, 84],
  ])('a %s stop before "%s" puts the next cell at %d pt, or %d pt', (val, label, plain, hinted) => {
    for (const [props, expected] of [
      [PLAIN, plain],
      [HINTED, hinted],
    ] as const) {
      const runs = `${run('M00', PLAIN)}<w:r><w:tab/></w:r>${run(label, props)}`;
      const [first, next] = cellsOf(
        tableOf([cell(runs, '', tabStops([val, 1200])), cell(run('Value00', PLAIN))], margins(0))
      );
      expect(next!.x - first!.x).toBeCloseTo(expected, 3);
      expect(first!.lines).toHaveLength(1);
    }
  });

  test.each([
    ['', 'Labels', 36, 36],
    ['', '•Label', 34.08, 42],
    ['M00', '•No.2', 46.08, 54],
    ['M00', '•One Two', 61.416, 69.336],
  ])('a positional tab between "%s" and "%s" ignores stops', (before, label, plain, hinted) => {
    for (const [props, expected] of [
      [PLAIN, plain],
      [HINTED, hinted],
    ] as const)
      for (const alignment of PTAB_ALIGNMENTS)
        for (const stops of STOPS) {
          const runs = (before && run(before, PLAIN)) + positionalTab(alignment);
          const [first, next] = cellsOf(
            tableOf(
              [cell(runs + run(label, props), '', stops), cell(run('Value00', PLAIN))],
              margins(0)
            )
          );
          expect(next!.x - first!.x).toBeCloseTo(expected, 3);
        }
  });

  test.each([10, 12, 14])('a single cell keeps its label on one line at %d pt', (points) => {
    for (const twips of [0, 108]) {
      const [only] = cellsOf(tableOf([cell(run('• Item', HINT + size(points)))], margins(twips)));
      expect(only!.lines).toEqual(['• Item']);
      expect(only!.width).toBeCloseTo(3.278 * points + twips / 10, 3);
    }
  });

  test('a bullet split from its label, and two bullets, stay on one line', () => {
    for (const [runs, width] of [
      [run('•', HINTED) + run(' Item', PLAIN), LABEL + SURPLUS],
      [run('• Item • Item', HINTED), 2 * (LABEL + SURPLUS) + 3.336],
    ] as const) {
      const [only] = cellsOf(tableOf([cell(runs)], margins(0)));
      expect(only!.lines).toHaveLength(1);
      expect(only!.width).toBeCloseTo(width, 3);
    }
  });

  test('a table without the room wraps the hinted label only', () => {
    const only = (props: string) =>
      cellsOf(tableOf([cell(run('• Item', props))], margins(0)), 35)[0]!;
    expect(only(PLAIN).lines).toEqual(['• Item']);
    expect(only(PLAIN).width).toBeCloseTo(LABEL, 3);
    expect(only(HINTED).lines).toEqual(['• ', 'Item']);
    expect(only(HINTED).width).toBeCloseTo(35, 3);
  });

  test('a column that holds only the bullet keeps the em when its neighbour wraps', () => {
    const columns = (props: string) =>
      cellsOf(tableOf([cell(run('•', props)), cell(run('aaaa bbbb', PLAIN))], margins(0)), 40);
    expectColumnWidths(columns(PLAIN), [4.08, 35.92]);
    expectColumnWidths(columns(HINTED), [12, 28]);
  });

  test('equal text with and without the hint never shares a width', () => {
    const cells = [HINTED, PLAIN, HINTED, PLAIN].map((props) => cell(run('• Item', props)));
    const expected = [LABEL + SURPLUS, LABEL, LABEL + SURPLUS, LABEL];
    const table = tableOf(cells, margins(0));
    expectColumnWidths(cellsOf(table), expected);
    expectColumnWidths(cellsOf(tableOf([...cells].reverse(), margins(0))), [...expected].reverse());
  });

  test('a fixed table and a stated column width stay unchanged', () => {
    // `w:tcW` (CT_TblWidth, ECMA-376 Part 1 §17.4.71) of 35 pt and 60 pt.
    const columns = (layout: string, twips: number, props: string) => {
      const width = `<w:tcW w:w="${twips}" w:type="dxa"/>`;
      return cellsOf(
        tableOf(
          [cell(run('• Item', props), width), cell(run('Value', PLAIN), width)],
          `<w:tblW w:w="${2 * twips}" w:type="dxa"/>${layout}${margins(0)}`,
          twips
        )
      );
    };
    const fixed = '<w:tblLayout w:type="fixed"/>';
    for (const props of [PLAIN, HINTED]) {
      expectColumnWidths(columns(fixed, 700, props), [35, 35]);
      expectColumnWidths(columns('', 1200, props), [60, 60]);
    }
    // The fixed column does not grow, so the hinted label wraps there.
    expect(columns(fixed, 700, PLAIN)[0]!.lines).toEqual(['• Item']);
    expect(columns(fixed, 700, HINTED)[0]!.lines).toEqual(['• ', 'Item']);
  });
});
