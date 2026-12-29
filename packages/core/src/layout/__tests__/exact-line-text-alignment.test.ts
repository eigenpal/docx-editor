// Centered characters on a line of exact height: `w:textAlignment` (CT_TextAlignment, ECMA-376
// Part 1, 17.3.1.39; ST_TextAlignment, 17.18.91) with `w:spacing` (CT_Spacing, 17.3.1.33) and
// `w:lineRule` `exact` (ST_LineSpacingRule, 17.18.48).
//
// The middle of each run's single-spaced box, with its line gap, meets the middle of the line.
// The line keeps its height and its published baseline.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  createFixedMeasurer,
  createFontResourceSnapshot,
  createHarfBuzzTextShaper,
  createLayoutSession,
  createShapedMeasurer,
  FontResolutionError,
  HARFBUZZ_SHAPING_LIBRARY,
  harfBuzzFontValidator,
  initializeHarfBuzz,
  sha256FontBytes,
} from '../index.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import type { ResolvedRunStyle } from '../run-style.ts';
import { caretBoxOnLine, hitTestPage } from '../semantic-hit-test.ts';
import { layoutSemanticDocument, type SemanticLayoutOptions } from '../semantic-layout.ts';
import { linesOf, type LineRecord, type TextMeasurer } from '../semantic-records.ts';
import { load } from './anchored-drawing-test-fixtures.ts';

await initializeHarfBuzz();

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** Height and baseline of each family's single-spaced box. */
const BOXES: Record<string, readonly [number, number]> = {
  Text: [14, 11],
  Big: [28, 22],
  // A 16pt East Asian run, and the face that draws its Latin text.
  Han: [23.168, 18.56],
};
const measurer: TextMeasurer = {
  measure: (text) => text.length * 6,
  lineMetrics: (style: ResolvedRunStyle) => {
    const [height, baseline] = BOXES[style.fontFamily ?? ''] ?? BOXES.Text!;
    return { height, baseline };
  },
};

const run = (text: string, family = 'Text', rPr = '') =>
  `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}" w:eastAsia="${family}"/>${rPr}</w:rPr>` +
  `<w:t xml:space="preserve">${text}</w:t></w:r>`;
const exact = (points: number) => `<w:spacing w:line="${points * 20}" w:lineRule="exact"/>`;
/** A paragraph; `before` holds the properties that come before `w:textAlignment`. */
const paragraph = (alignment: string | null, content: string, before = exact(30), mark = '') =>
  `<w:p><w:pPr>${before}${alignment ? `<w:textAlignment w:val="${alignment}"/>` : ''}${mark}</w:pPr>${content}</w:p>`;

function layoutOf(body: string, options: Partial<SemanticLayoutOptions> = {}, revision = 1) {
  const part = load(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);
  return layoutSemanticDocument(part, revision, { measurer, ...options });
}
const lines = (body: string, options?: Partial<SemanticLayoutOptions>) =>
  linesOf(layoutOf(body, options));

/** Where each run's baseline sits below the top of its line. */
const baselinesOf = (line: LineRecord) =>
  line.spans.map(({ text, style }) => [text, line.baseline - style.baselineShiftPt] as const);
/** The box and flow position of a line, without its runs. */
const frameOf = ({ box, baseline, leading, trailingSpacing }: LineRecord) => ({
  box,
  baseline,
  leading,
  trailingSpacing,
});

function sansMeasurer(): TextMeasurer {
  const bytes = new Uint8Array(
    readFileSync(new URL('../../../../fonts/assets/LiberationSans-Regular.ttf', import.meta.url))
  );
  const request = { family: 'Liberation Sans', weight: 400, style: 'normal' as const };
  const face = createFontResourceSnapshot({
    epoch: 1,
    maxFontBytes: 2_000_000,
    resources: [{ request, id: 'sans', bytes, hash: sha256FontBytes(bytes), faceIndex: 0 }],
    validateFont: harfBuzzFontValidator,
  }).resolve(request);
  if (face instanceof FontResolutionError) throw face;
  return createShapedMeasurer({
    shaper: createHarfBuzzTextShaper(),
    resolveFont: () => face,
    fallback: createFixedMeasurer(6, 14),
    shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
    unicodeDataVersion: '15.1',
  });
}

describe('text in a line of exact height under center', () => {
  const sans = sansMeasurer();
  const sized = run('Text', 'Liberation Sans', '<w:sz w:val="32"/>');

  for (const height of [16, 18, 20, 24, 26, 28, 30, 32, 36])
    test(`16pt text centers its single-spaced box in ${height}pt`, () => {
      const [line] = lines(paragraph('center', sized, exact(height)), { measurer: sans });
      const [plain] = lines(paragraph(null, sized, exact(height)), { measurer: sans });
      // The box is 18.39844pt high, with its baseline 15.00782pt down, line gap included.
      expect(baselinesOf(line!)[0]![1]).toBeCloseTo(height / 2 + 15.00782 - 18.39844 / 2, 3);
      expect(frameOf(line!)).toEqual(frameOf(plain!));
    });

  test('a table cell gives the same placement', () => {
    const cell = (alignment: string | null) =>
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr>' +
      '<w:trPr><w:trHeight w:val="720" w:hRule="exact"/></w:trPr>' +
      `<w:tc><w:tcPr><w:vAlign w:val="center"/></w:tcPr>${paragraph(alignment, run('ab'))}</w:tc>` +
      '</w:tr></w:tbl>';
    const [line] = lines(cell('center'));
    expect(baselinesOf(line!)).toEqual([['ab', 19]]);
    expect(frameOf(line!)).toEqual(frameOf(lines(cell(null))[0]!));
  });

  test('runs of different sizes each center on the line', () => {
    const [line] = lines(paragraph('center', run('ab') + run('CD', 'Big') + run('漢字', 'Han')));
    const baselines = baselinesOf(line!);
    expect(baselines.map(([text]) => text)).toEqual(['ab', 'CD', '漢字']);
    expect(baselines[0]![1]).toBeCloseTo(19, 6);
    expect(baselines[1]![1]).toBeCloseTo(23, 6);
    expect(baselines[2]![1]).toBeCloseTo(15 + 18.56 - 23.168 / 2, 6);
  });

  test('the size of the paragraph mark does not move the text', () => {
    const mark = '<w:rPr><w:rFonts w:ascii="Big" w:hAnsi="Big"/><w:sz w:val="72"/></w:rPr>';
    const [line] = lines(paragraph('center', run('ab'), exact(30), mark));
    expect(baselinesOf(line!)).toEqual([['ab', 19]]);
  });

  test('every wrapped line centers and keeps the exact pitch', () => {
    const geometry = {
      width: 120,
      height: 400,
      margin: { top: 10, right: 10, bottom: 10, left: 10 },
    };
    const wrapped = lines(paragraph('center', run('aaaa bbbb cccc dddd eeee ffff')), { geometry });
    expect(wrapped.length).toBeGreaterThan(1);
    for (const [index, line] of wrapped.entries()) {
      expect(line.box.y - wrapped[0]!.box.y).toBe(30 * index);
      expect(new Set(baselinesOf(line).map(([, baseline]) => baseline))).toEqual(new Set([19]));
    }
  });
});

describe('lines that keep their placement', () => {
  const runsOf = (body: string, options?: Partial<SemanticLayoutOptions>) =>
    lines(body, options).map((line) => ({ ...frameOf(line), baselines: baselinesOf(line) }));

  for (const alignment of ['auto', 'baseline', 'top', 'bottom'])
    test(`${alignment} keeps the text on the line's baseline`, () => {
      expect(runsOf(paragraph(alignment, run('ab')))).toEqual(runsOf(paragraph(null, run('ab'))));
    });

  for (const [name, spacing] of [
    ['a multiple', '<w:spacing w:line="360" w:lineRule="auto"/>'],
    ['a minimum height', '<w:spacing w:line="600" w:lineRule="atLeast"/>'],
  ] as const)
    test(`${name} keeps text of one size on the line's baseline`, () => {
      expect(runsOf(paragraph('center', run('ab'), spacing))).toEqual(
        runsOf(paragraph(null, run('ab'), spacing))
      );
    });

  for (const [name, rPr] of [
    ['a raised run', '<w:position w:val="8"/>'],
    ['a superscript run', '<w:vertAlign w:val="superscript"/>'],
    // The authored offset cancels nothing: it stays in the style.
    ['a raised subscript run', '<w:position w:val="4"/><w:vertAlign w:val="subscript"/>'],
  ] as const)
    test(`${name} keeps its line in place`, () => {
      const content = run('ab') + run('2', 'Text', rPr);
      expect(runsOf(paragraph('center', content))).toEqual(runsOf(paragraph(null, content)));
    });

  test('a paragraph with a list marker keeps the marker and every line in place', () => {
    const numbering = load(
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0">` +
        '<w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="o"/><w:lvlJc w:val="left"/>' +
        '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
        '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
      '/word/numbering.xml'
    );
    const options = {
      numberingIndex: buildNumberingIndex(numbering.root),
      geometry: { width: 156, height: 400, margin: { top: 10, right: 10, bottom: 10, left: 10 } },
    };
    const list = `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>${exact(30)}`;
    const content = run('aaaa bbbb cccc dddd eeee');
    const centered = layoutOf(paragraph('center', content, list), options);
    const plain = layoutOf(paragraph(null, content, list), options);
    expect(linesOf(centered).length).toBeGreaterThan(1);
    expect(linesOf(centered).map(baselinesOf)).toEqual(linesOf(plain).map(baselinesOf));
    const markerOf = (layout: typeof plain) => {
      const block = layout.pages[0]!.fragments[0]!;
      return block.kind === 'paragraph' ? block.marker : undefined;
    };
    expect(markerOf(centered)).toBeDefined();
    expect(markerOf(centered)?.box).toEqual(markerOf(plain)?.box);
    expect(markerOf(centered)?.style.baselineShiftPt).toBe(0);
  });
});

test('the caret and the hit test follow the centered text', () => {
  const layout = layoutOf(paragraph('center', run('abcd')));
  const line = linesOf(layout)[0]!;
  // The 14pt caret is centered on the 30pt line.
  const caret = caretBoxOnLine(line, 2, measurer);
  expect(caret.y - line.box.y).toBe(8);
  expect(caret.height).toBe(14);
  expect(hitTestPage(layout, 0, { x: caret.x + 1, y: line.box.y + 15 })?.position).toMatchObject({
    paragraphId: line.range.paragraphId,
    offset: 2,
  });
});

test('an incremental pass gives the geometry of a clean one', () => {
  const session = createLayoutSession();
  const bodyOf = (alignment: string, text: string, spacing: string) =>
    paragraph(null, run('before')) +
    paragraph(alignment, run(text), spacing) +
    paragraph(null, run('after'));
  const place = (line: LineRecord) => ({ ...frameOf(line), baselines: baselinesOf(line) });
  for (const [index, body] of [
    bodyOf('baseline', 'ab', exact(30)),
    bodyOf('center', 'ab', exact(30)),
    bodyOf('center', 'abc', exact(30)),
    bodyOf('center', 'abc', exact(18)),
    bodyOf('center', 'abc', ''),
    bodyOf('baseline', 'abc', exact(18)),
  ].entries())
    expect(linesOf(layoutOf(body, { session }, index + 1)).map(place)).toEqual(
      lines(body).map(place)
    );
});
