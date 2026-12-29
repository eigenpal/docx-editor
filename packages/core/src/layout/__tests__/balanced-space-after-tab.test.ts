// With `w:balanceSingleByteDoubleByteWidth` (CT_OnOff, ECMA-376 Part 1 §17.15.3.3), one U+0020
// in `w:t` (CT_Text, §17.3.3.31) directly before or after `w:tab` (CT_Empty, §17.3.3.32), or
// after a line break `w:br` (CT_Br, §17.3.3.1), takes the balanced width, as a leading space
// does. A wider space before the tab can move it past a custom stop (CT_TabStop, §17.3.1.37).
import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { COMPAT_SETTING_URI } from '../compatibility/compatibility-profile.ts';
import { NO_THEME_FONTS } from '../run-style.ts';
import { caretAt } from '../semantic-interaction.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type TextMeasurer } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { loadBody, W } from './float-over-table-harness.ts';

/** A natural space of 569/2048 em. Every other character is 0.66 em wide. */
const SPACE_EM = 569 / 2048;
const LETTER_EM = 0.66;
const measurer: TextMeasurer = {
  measure: (text, style) =>
    [...text].reduce(
      (sum, char) =>
        sum + (char === ' ' ? SPACE_EM : LETTER_EM) * style.fontSizePt + style.characterSpacingPt,
      0
    ),
  lineMetrics: () => ({ height: 14, baseline: 11 }),
  faceCovers: (text, style) => !/\p{Script=Han}/u.test(text) || style.fontFamily === 'Test CJK',
};

/** The advances of a common Latin sans serif face, for the capital A and digits. */
const sansMeasurer: TextMeasurer = {
  ...measurer,
  measure: (text, style) =>
    [...text].reduce((sum, char) => {
      const units = char === ' ' ? 569 : /[0-9]/.test(char) ? 1139 : 1366;
      return sum + (units / 2048) * style.fontSizePt + style.characterSpacingPt;
    }, 0),
};

const t = (text: string) => `<w:t xml:space="preserve">${text}</w:t>`;
const TAB = '<w:tab/>';
const BR = '<w:br/>';

/** The content of one `w:r`, alone or with run properties of its own. */
type Run = string | { readonly content: string; readonly rPr: string };

interface Options {
  readonly face?: TextMeasurer;
  readonly balanced?: boolean;
  readonly mode?: number;
  readonly size?: number;
  readonly stop?: string;
  readonly defaults?: string;
  readonly autofitCell?: boolean;
}

/** Lay out one paragraph; each item of `runs` is one `w:r`. */
function layout(
  runs: readonly Run[],
  {
    face = measurer,
    balanced = true,
    mode = 15,
    size = 11,
    stop = '<w:tab w:val="left" w:pos="4320"/>',
    defaults = '<w:rFonts w:ascii="Test Latin" w:hAnsi="Test Latin" w:eastAsia="Test CJK"/>',
    autofitCell = false,
  }: Options = {}
) {
  const part = (name: string, xml: string) => {
    const read = readOoxmlPart(xml, { name, contentType: 'application/xml' });
    if (!read.ok) throw Error(read.reason);
    return read.part.root;
  };
  const run = (item: Run) => {
    const { content, rPr } = typeof item === 'string' ? { content: item, rPr: '' } : item;
    return `<w:r><w:rPr><w:sz w:val="${size * 2}"/>${rPr}</w:rPr>${content}</w:r>`;
  };
  const paragraph =
    `<w:p><w:pPr><w:tabs>${stop}</w:tabs></w:pPr>` + `${runs.map(run).join('')}</w:p>`;
  const table =
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblLayout w:type="autofit"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="400"/></w:tblGrid><w:tr><w:tc>' +
    `<w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${paragraph}</w:tc></w:tr></w:tbl><w:p/>`;
  return layoutSemanticDocument(
    loadBody(
      (autofitCell ? table : paragraph) +
        '<w:sectPr><w:pgSz w:w="12240" w:h="7200"/>' +
        '<w:pgMar w:left="1440" w:right="1440" w:top="720" w:bottom="720"/></w:sectPr>'
    ),
    1,
    {
      measurer: face,
      compatibilityMode: mode,
      styleCascade: buildStyleCascadeTable(
        part(
          '/word/styles.xml',
          `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>${defaults}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
        ),
        { ...NO_THEME_FONTS, eastAsianFontTableFaces: ['test cjk'] },
        part(
          '/word/settings.xml',
          `<w:settings xmlns:w="${W}"><w:compat>` +
            (balanced ? '<w:balanceSingleByteDoubleByteWidth/>' : '') +
            `<w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="${mode}"/>` +
            '</w:compat></w:settings>'
        )
      ),
    }
  );
}
const lines = (result: ReturnType<typeof layout>) => linesOf(result);
const texts = (result: ReturnType<typeof layout>) =>
  lines(result).map((line) => line.spans.map((span) => span.text).join(''));
/** Where the caret stands before `B`, from the left edge of the text area. */
function xOfB(runs: readonly Run[], options: Options = {}): number {
  const result = layout(runs, options);
  for (const line of lines(result)) {
    const span = line.spans.find((item) => item.text.includes('B'));
    if (!span) continue;
    const offset = span.range.start + span.text.indexOf('B');
    const { paragraphId } = span.range;
    return caretAt(result, { paragraphId, offset }, options.face ?? measurer)!.x - line.contentX;
  }
  throw Error('no B');
}
/** Where the first span that holds `mark` starts, from the left edge of the text area. */
function xOfMark(runs: readonly Run[], mark: string, options: Options = {}): number {
  for (const line of lines(layout(runs, options))) {
    const span = line.spans.find((item) => item.text.includes(mark));
    if (span) return span.box.x - line.contentX;
  }
  throw Error('no mark');
}
const NATURAL = SPACE_EM * 11;

describe('one space after a tab', () => {
  test.each([11, 14, 15])('takes the balanced width in mode %d', (mode) => {
    const runs = [t('A01') + TAB + t(' B01')];
    expect(xOfB(runs, { mode })).toBeCloseTo(221.5, 6);
    expect(xOfB(runs, { mode, balanced: false })).toBeCloseTo(216 + NATURAL, 6);
  });

  test.each([
    ['a run boundary after the tab', [t('A01') + TAB, t(' B01')]],
    ['a run for each item', [t('A01'), TAB, t(' '), t('B01')]],
    ['no text before the tab', [TAB + t(' B01')]],
  ])('widens with %s', (_name, runs) => {
    expect(xOfB(runs)).toBeCloseTo(221.5, 6);
  });

  test('scales with the font size', () => {
    expect(xOfB([t('A01') + TAB + t(' B01')], { size: 14 })).toBeCloseTo(223, 6);
  });

  test('moves centered text by half the added width', () => {
    const stop = '<w:tab w:val="center" w:pos="4320"/>';
    const runs = [t('A01') + TAB + t(' B01')];
    const added = xOfB(runs, { stop }) - xOfB(runs, { stop, balanced: false });
    expect(added).toBeCloseTo((5.5 - NATURAL) / 2, 6);
  });

  test('several spaces keep one balanced width each', () => {
    expect(xOfB([t('A01') + TAB + t('  B01')])).toBeCloseTo(227, 6);
    expect(xOfB([t('A01') + TAB + t('    B01')])).toBeCloseTo(238, 6);
  });

  test('wraps a label that fits only beside a natural space', () => {
    // The stop leaves 63 pt. The label is 58.08 pt, and the space is 5.5 pt or 3.06 pt.
    const stop = '<w:tab w:val="left" w:pos="8100"/>';
    const runs = [t('A01') + TAB + t(' LABEL001')];
    expect(texts(layout(runs, { stop, balanced: false }))).toEqual(['A01\t LABEL001']);
    const wrapped = layout(runs, { stop });
    expect(texts(wrapped)).toEqual(['A01\t ', 'LABEL001']);
    const second = lines(wrapped)[1]!;
    expect(second.spans[0]!.box.x - second.contentX).toBeCloseTo(0, 6);
  });
});

describe('one space before a tab', () => {
  const LETTERS = 3 * LETTER_EM * 11;
  /** A near custom stop, in points, and a far one at 204 pt. */
  const stops = (near: number) =>
    `<w:tab w:val="left" w:pos="${near * 20}"/><w:tab w:val="left" w:pos="4080"/>`;
  const oneRun = (spaces: number) => [t('A12' + ' '.repeat(spaces)) + TAB + t('B12')];

  test.each([11, 14, 15])('selects the far stop past the near one in mode %d', (mode) => {
    const options = { face: sansMeasurer, mode, stop: stops(23) };
    expect(xOfB(oneRun(1), options)).toBeCloseTo(204, 6);
    expect(xOfB(oneRun(1), { ...options, balanced: false })).toBeCloseTo(23, 6);
    // Without the space, the text ends before the near stop either way.
    expect(xOfB(oneRun(0), options)).toBeCloseTo(23, 6);
  });

  // The first stop that each number of spaces reaches, of the swept positions in points.
  test.each<[boolean, number, number | undefined]>([
    [true, 0, 21],
    [true, 1, 26],
    [true, 2, 31],
    [true, 3, undefined],
    [false, 0, 21],
    [false, 1, 23],
    [false, 2, 26],
    [false, 3, 29],
  ])('balanced %p: %d spaces first reach the stop at %p pt', (balanced, spaces, first) => {
    const reached = [21, 22, 23, 24, 25, 26, 27, 29, 31, 34].filter(
      (near) =>
        Math.abs(xOfB(oneRun(spaces), { face: sansMeasurer, balanced, stop: stops(near) }) - near) <
        0.001
    );
    expect(reached[0]).toBe(first);
  });

  test('scales with the font size', () => {
    // At 14 pt the text is 24.91 pt, a natural space 3.89 pt, and a balanced one 7 pt.
    const at = (near: number, balanced = true) =>
      xOfB(oneRun(1), { face: sansMeasurer, size: 14, balanced, stop: stops(near) });
    expect(at(31)).toBeCloseTo(204, 6);
    expect(at(32)).toBeCloseTo(32, 6);
    expect(at(29, false)).toBeCloseTo(29, 6);
  });

  const underline = '<w:u w:val="single"/>';
  test.each<[string, Run[]]>([
    ['the tab in the same run', [t('A01 ') + TAB + t('B01')]],
    ['the tab in its own run', [t('A01 '), TAB, t('B01')]],
    ['the space in its own run', [t('A01'), t(' '), TAB, t('B01')]],
    ['an underlined space', [t('A01'), { content: t(' '), rPr: underline }, TAB, t('B01')]],
    [
      'an underlined space and tab',
      [t('A01'), { content: t(' ') + TAB, rPr: underline }, t('B01')],
    ],
  ])('takes the balanced width with %s', (_name, runs) => {
    expect(xOfMark(runs, '\t')).toBeCloseTo(LETTERS + 5.5, 6);
    expect(xOfMark(runs, '\t', { balanced: false })).toBeCloseTo(LETTERS + NATURAL, 6);
  });

  test('widens on both sides of text between tabs', () => {
    const runs = [TAB + t(' A82 ') + TAB + t('B01')];
    const stop = '<w:tab w:val="left" w:pos="400"/><w:tab w:val="left" w:pos="4080"/>';
    const second = (balanced: boolean) =>
      lines(layout(runs, { stop, balanced }))[0]!.spans.filter((span) => span.text === '\t')[1]!;
    const start = lines(layout(runs, { stop }))[0]!.contentX;
    expect(second(true).box.x - start).toBeCloseTo(20 + LETTERS + 11, 6);
    expect(second(false).box.x - start).toBeCloseTo(20 + LETTERS + 2 * NATURAL, 6);
  });

  test('leaves the spaces between the words before it natural', () => {
    const runs = [t('A01 A02 ') + TAB + t('B01')];
    expect(xOfMark(runs, '\t')).toBeCloseTo(2 * LETTERS + NATURAL + 5.5, 6);
  });

  test('keeps source offsets, with the caret after the wider space', () => {
    const result = layout([t('A01 ') + TAB + t('B01')]);
    const line = lines(result)[0]!;
    expect(line.spans.map(({ text, range }) => [text, range.start, range.end])).toEqual([
      ['A01', 0, 3],
      [' ', 3, 4],
      ['\t', 4, 5],
      ['B01', 5, 8],
    ]);
    const { paragraphId } = line.range;
    const caret = (offset: number) =>
      caretAt(result, { paragraphId, offset }, measurer)!.x - line.contentX;
    expect(caret(3)).toBeCloseTo(LETTERS, 6);
    expect(caret(4)).toBeCloseTo(LETTERS + 5.5, 6);
    expect(caret(5)).toBeCloseTo(216, 6);
  });
});

describe('one space after a line break', () => {
  test.each([
    ['w:br', BR],
    ['w:br with the textWrapping type', '<w:br w:type="textWrapping"/>'],
    ['w:cr', '<w:cr/>'],
  ])('takes the balanced width after %s', (_name, mark) => {
    for (const runs of [[t('A01') + mark + t(' B01')], [t('A01'), mark, t(' '), t('B01')]]) {
      expect(xOfB(runs)).toBeCloseTo(5.5, 6);
      expect(xOfB(runs, { size: 14, mode: 11 })).toBeCloseTo(7, 6);
      expect(xOfB(runs, { balanced: false })).toBeCloseTo(NATURAL, 6);
    }
  });
});

describe('spaces that keep their own advance', () => {
  test('a space between Latin letters, also after a balanced one', () => {
    const letters = 3 * LETTER_EM * 11;
    expect(xOfB([t('A01 B01')])).toBeCloseTo(letters + NATURAL, 6);
    expect(xOfB([t('A01'), t(' '), t('B01')])).toBeCloseTo(letters + NATURAL, 6);
    expect(xOfB([TAB + t(' A01 B01')])).toBeCloseTo(221.5 + letters + NATURAL, 6);
  });

  test.each([
    ['w:br', BR, '\n'],
    ['w:cr', '<w:cr/>', '\n'],
    ['w:ptab', '<w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/>', '\t'],
  ])('a space before %s', (_name, mark, character) => {
    for (const runs of [[t('A01 ') + mark + t('B01')], [t('A01'), t(' '), mark, t('B01')]])
      expect(xOfMark(runs, character)).toBeCloseTo(3 * LETTER_EM * 11 + NATURAL, 6);
  });

  test('a no-break space before a tab', () => {
    const runs = [t('A01\u00a0') + TAB + t('B01')];
    expect(xOfMark(runs, '\t')).toBeCloseTo(xOfMark(runs, '\t', { balanced: false }), 6);
  });

  test('a no-break space after a tab', () => {
    const runs = [t('A01') + TAB + t('\u00a0B01')];
    expect(xOfB(runs)).toBeCloseTo(xOfB(runs, { balanced: false }), 6);
  });

  test.each([
    ['a page break', '<w:br w:type="page"/>'],
    ['a column break', '<w:br w:type="column"/>'],
    [
      'an absolute position tab',
      '<w:ptab w:relativeTo="margin" w:alignment="left" w:leader="none"/>',
    ],
  ])('a space after %s', (_name, mark) => {
    const runs = [t('A01') + mark + t(' B01')];
    expect(xOfB(runs)).toBeCloseTo(xOfB(runs, { balanced: false }), 6);
  });

  test.each([
    ['name a face without East Asian glyphs', '<w:rFonts w:eastAsia="Test Latin"/>'],
    ['name no East Asian face', '<w:sz w:val="22"/>'],
  ])('a space when the document defaults %s', (_name, defaults) => {
    expect(xOfB([t('A01') + TAB + t(' B01')], { defaults })).toBeCloseTo(216 + NATURAL, 6);
    expect(xOfB([t('A01') + BR + t(' B01')], { defaults })).toBeCloseTo(NATURAL, 6);
    expect(xOfMark([t('A01 ') + TAB + t('B01')], '\t', { defaults })).toBeCloseTo(
      3 * LETTER_EM * 11 + NATURAL,
      6
    );
  });
});

test('an AutoFit cell fits a line that opens with a balanced space after a break', () => {
  // The page leaves room for the text at its balanced width, so the label keeps one line.
  const result = layout([t('A') + BR + t(' LABEL001')], { autofitCell: true });
  const cell = lines(result).filter((line) => line.spans.length > 0);
  expect(cell.map((line) => line.spans.map((span) => span.text).join(''))).toEqual([
    'A\n',
    ' LABEL001',
  ]);
  const last = cell[1]!.spans.at(-1)!;
  expect(last.box.x + last.box.width - cell[1]!.contentX).toBeCloseTo(5.5 + 58.08, 6);
});
