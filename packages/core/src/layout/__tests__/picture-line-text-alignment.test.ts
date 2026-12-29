// Text beside a taller inline picture under `w:textAlignment` (CT_TextAlignment, ECMA-376 Part 1,
// 17.3.1.39; ST_TextAlignment, 17.18.91).
//
// Under `center`, the middle of each run's ascent and descent meets the middle of the picture
// (`wp:inline`, CT_Inline, 20.4.2.8). The picture's height (`wp:extent`, CT_PositiveSize2D,
// 20.4.2.7) is the line's natural height, and `w:spacing` (CT_Spacing, 17.3.1.33) then applies
// as on any picture line. Every other value keeps the text on the picture's bottom.
//
// From compatibility mode 15 (`w:compatSetting`, CT_CompatSetting, 17.15.3.4), a single-spaced
// line is also at least as high as the font (`w:sz`, CT_HpsMeasure, 17.3.2.38) of the run that
// holds the picture, and a picture shorter than the text centers on the text.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import {
  createFixedMeasurer,
  createFontResourceSnapshot,
  createLayoutSession,
  createShapedMeasurer,
  FontResolutionError,
  HARFBUZZ_SHAPING_LIBRARY,
  harfBuzzFontValidator,
  initializeHarfBuzz,
  sha256FontBytes,
  type FontRequest,
  type ResolvedFont,
} from '../index.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import { DEFAULT_RUN_STYLE, type ResolvedRunStyle } from '../run-style.ts';
import { caretBoxOnLine, hitTestPage } from '../semantic-hit-test.ts';
import { layoutSemanticDocument, type SemanticLayoutOptions } from '../semantic-layout.ts';
import { linesOf, type LineRecord, type TextMeasurer } from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

await initializeHarfBuzz();

const NAMESPACES =
  `xmlns:w="${WML_NAMESPACE_URI}" ` +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** Ascent and descent of each family. Their middles are 2pt, 4pt, and 8pt above the baseline. */
const BANDS: Record<string, readonly [number, number]> = {
  Small: [6, 2],
  Text: [11, 3],
  Big: [22, 6],
};
const measurer: TextMeasurer = {
  measure: (text) => text.length * 6,
  lineMetrics: (style: ResolvedRunStyle) => {
    const [ascent, descent] = BANDS[style.fontFamily ?? ''] ?? BANDS.Text!;
    return { height: ascent + descent, baseline: ascent };
  },
};

const face = (family: string) =>
  `<w:rFonts w:ascii="${family}" w:hAnsi="${family}" w:eastAsia="${family}"/>`;
const run = (text: string, family = 'Text', rPr = '') =>
  `<w:r><w:rPr>${face(family)}${rPr}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

/** An inline picture 40pt wide. */
function picture(heightPt = 40, rPr = ''): string {
  const size = `cx="508000" cy="${heightPt * 12_700}"`;
  return (
    `<w:r><w:rPr>${rPr}</w:rPr><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent ${size}/><wp:docPr id="1" name="p1"/>` +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
  );
}

/** A paragraph; `before` holds the properties that come before `w:textAlignment`. */
const paragraph = (alignment: string | null, content: string, before = '') =>
  `<w:p><w:pPr>${before}${alignment ? `<w:textAlignment w:val="${alignment}"/>` : ''}</w:pPr>${content}</w:p>`;

function layoutOf(body: string, options: Partial<SemanticLayoutOptions> = {}, revision = 1) {
  const part = load(`<w:document ${NAMESPACES}><w:body>${body}</w:body></w:document>`);
  return layoutSemanticDocument(part, revision, {
    measurer,
    inlineDrawingLayout: layoutContext(part),
    ...options,
  });
}

/** Everything the alignment can move. A picture's `y` is from the top of its line. */
const geometryOf = (line: LineRecord) => ({
  height: line.box.height,
  baseline: line.baseline,
  spans: line.spans.map((span) => ({
    text: span.text,
    range: [span.range.start, span.range.end],
    x: span.box.x,
    rise: span.style.baselineShiftPt,
  })),
  pictures: (line.drawings ?? []).map((drawing) => ({
    x: drawing.x,
    y: drawing.y,
    height: drawing.height,
  })),
});
type LineGeometry = ReturnType<typeof geometryOf>;
const lines = (
  alignment: string | null,
  content: string,
  before = '',
  options: Partial<SemanticLayoutOptions> = {}
) => linesOf(layoutOf(paragraph(alignment, content, before), options)).map(geometryOf);
/** The distinct rises of a line's runs. */
const risesOf = (line: LineGeometry) => [...new Set(line.spans.map(({ rise }) => rise))];

/** Any valid face. The shaper in the line gap test supplies the metrics. */
function resolvedFace(): ResolvedFont {
  const request: FontRequest = { family: 'DejaVu Sans', weight: 400, style: 'normal' };
  const bytes = new Uint8Array(
    readFileSync(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url))
  );
  const face = createFontResourceSnapshot({
    epoch: 1,
    maxFontBytes: 2_000_000,
    resources: [{ request, id: 'dejavu', bytes, hash: sha256FontBytes(bytes), faceIndex: 0 }],
    validateFont: harfBuzzFontValidator,
  }).resolve(request);
  if (face instanceof FontResolutionError) throw face;
  return face;
}

/** A shaped measurer whose face has these metrics, in thousandths of a point. */
function shapedMeasurer(metrics: { ascent: number; descent: number; lineGap: number }) {
  const face = resolvedFace();
  return createShapedMeasurer({
    shaper: {
      shape: (input) => ({
        text: input.text,
        direction: 'ltr',
        bidiLevel: 0,
        glyphs: [],
        clusters: [],
        fontSpans: [],
        metrics,
      }),
    },
    resolveFont: () => face,
    fallback: createFixedMeasurer(6, 14),
    shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
    unicodeDataVersion: '15.1',
    fixedPointScale: 1_000,
  });
}

const ORDERS = {
  'text before': (text: string, image: string) => text + image,
  'text after': (text: string, image: string) => image + text,
  'text on both sides': (text: string, image: string) => text + image + text,
};

describe('text beside a taller picture under center', () => {
  for (const [order, place] of Object.entries(ORDERS))
    for (const [family, middle] of [
      ['Small', 2],
      ['Text', 4],
      ['Big', 8],
    ] as const)
      for (const height of [40, 72])
        test(`${order}: ${family} centers on a ${height}pt picture`, () => {
          const content = place(run('ab', family), picture(height));
          const [line, ...rest] = lines('center', content);
          expect(rest).toEqual([]);
          expect(risesOf(line!)).toEqual([height / 2 - middle]);
          // The picture alone sets the line, and stays at its top.
          expect(line!.height).toBe(height);
          expect(line!.baseline).toBe(height);
          expect(line!.pictures).toEqual([expect.objectContaining({ y: 0, height })]);
          // Only the line's descent and the rises differ from the default placement.
          const [plain] = lines(null, content);
          expect(line!.spans.map((span) => ({ ...span, rise: 0 }))).toEqual(plain!.spans);
          expect(line!.pictures).toEqual(plain!.pictures);
        });

  test('runs of different sizes each center on the picture', () => {
    const [line] = lines('center', run('ab', 'Small') + picture() + run('CD', 'Big') + run('ef'));
    expect(line!.spans.map(({ text, rise }) => [text, rise])).toEqual([
      ['ab', 18],
      ['CD', 12],
      ['ef', 16],
    ]);
    expect(line!.height).toBe(40);
  });

  test('the line gap of a face is not part of the band that centers', () => {
    // A 9pt ascent, a 2pt descent, and a 0.5pt gap above: the middle is 3.5pt up.
    const shaped = shapedMeasurer({ ascent: 9_000, descent: 2_000, lineGap: 500 });
    const withGap: TextMeasurer = {
      measure: measurer.measure,
      lineMetrics: (style, text) => shaped.lineMetrics(style, text),
    };
    expect(withGap.lineMetrics(DEFAULT_RUN_STYLE)).toEqual({ height: 11.5, baseline: 9.5 });
    const [line] = lines('center', run('ab') + picture(), '', { measurer: withGap });
    expect(line!.height).toBe(40);
    expect(risesOf(line!)).toEqual([16.5]);
  });

  test('an East Asian clause still merges into one span', () => {
    const content = picture() + run('漢字漢字');
    const [centered] = lines('center', content);
    const [plain] = lines('baseline', content);
    expect(centered!.spans.map(({ text }) => text)).toEqual(plain!.spans.map(({ text }) => text));
    expect(risesOf(centered!)).toEqual([16]);
  });
});

describe('line spacing on a centered picture line', () => {
  const content = run('ab') + picture() + run('cd');

  test('a multiple adds its share of the text band below the picture', () => {
    const [line] = lines('center', content, '<w:spacing w:line="360" w:lineRule="auto"/>');
    // Half of the 14pt text band, which the rise does not make taller.
    expect(line!.height).toBeCloseTo(47, 6);
    expect(line!.baseline).toBeCloseTo(40, 6);
    expect(line!.pictures[0]!.y).toBeCloseTo(0, 6);
    expect(risesOf(line!)).toEqual([16]);
  });

  test('a minimum height adds its room above the picture and the text', () => {
    const [line] = lines('center', content, '<w:spacing w:line="1200" w:lineRule="atLeast"/>');
    expect(line!.height).toBeCloseTo(60, 6);
    expect(line!.baseline).toBeCloseTo(60, 6);
    expect(line!.pictures[0]!.y).toBeCloseTo(20, 6);
    expect(risesOf(line!)).toEqual([16]);
  });
});

describe('lines that keep the text on the baseline', () => {
  const content = run('ab') + picture() + run('cd');

  test('absent, auto, and baseline keep the descent below the picture', () => {
    for (const alignment of [null, 'auto', 'baseline']) {
      const [line] = lines(alignment, content);
      expect(risesOf(line!)).toEqual([0]);
      expect(line!.height).toBe(43);
      expect(line!.baseline).toBe(40);
      expect(line!.pictures[0]!.y).toBe(0);
    }
  });

  const single = '<w:spacing w:line="240" w:lineRule="auto"/>';
  for (const [name, runs, before] of [
    ['a picture alone', picture(), single],
    ['a picture with only spaces', run('  ') + picture() + run(' '), single],
    ['a picture shorter than the ascent', run('ab') + picture(10), single],
    ['a picture shorter than the text box', run('ab') + picture(12), single],
    ['two pictures', run('ab') + picture() + picture(), single],
    ['a raised run', run('ab', 'Text', '<w:position w:val="8"/>') + picture(), single],
    [
      'a superscript run',
      run('ab') + picture() + run('2', 'Text', '<w:vertAlign w:val="superscript"/>'),
      single,
    ],
    ['a lowered picture', run('ab') + picture(40, '<w:position w:val="-12"/>'), single],
    [
      'a bordered run',
      run('ab', 'Text', '<w:bdr w:val="single" w:sz="4" w:space="0"/>') + picture(),
      single,
    ],
    ['exact spacing', content, '<w:spacing w:line="1000" w:lineRule="exact"/>'],
    ['spacing below single', content, '<w:spacing w:line="192" w:lineRule="auto"/>'],
  ] as const)
    test(`${name} has the default geometry under center`, () => {
      expect(lines('center', runs, before)).toEqual(lines('baseline', runs, before));
    });

  test('a line that holds a list marker has the default geometry under center', () => {
    const numbering = load(
      `<w:numbering ${NAMESPACES}><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0">` +
        '<w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="o"/><w:lvlJc w:val="left"/>' +
        '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
        '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
      '/word/numbering.xml'
    );
    const options = { numberingIndex: buildNumberingIndex(numbering.root) };
    const list = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
    expect(lines('center', content, list, options)).toEqual(
      lines('baseline', content, list, options)
    );
    const short = run('ab') + picture(10);
    const modern = { ...options, compatibilityMode: 15 };
    expect(lines('center', short, list, modern)).toEqual(lines('baseline', short, list, modern));
  });
});

describe('the font of the run that holds the picture, in compatibility mode 15', () => {
  const modern = { compatibilityMode: 15 };
  const single = '<w:spacing w:line="240" w:lineRule="auto"/>';

  // 8pt text beside a picture in the 14pt box of the `Text` face.
  for (const [order, place] of Object.entries(ORDERS))
    for (const [pictureHeight, height, top, rise] of [
      [2, 14, 9, -1],
      [4, 14, 8, 0],
      [6, 14, 7, 1],
      [10, 14, 4, 3],
      [20, 20, 0, 8],
    ] as const)
      test(`${order}: a ${pictureHeight}pt picture gives a ${height}pt line`, () => {
        const content = place(run('ab', 'Small'), picture(pictureHeight, face('Text')));
        const [line, ...rest] = lines('center', content, single, modern);
        expect(rest).toEqual([]);
        expect(line!.height).toBeCloseTo(height, 6);
        expect(line!.pictures).toHaveLength(1);
        expect(line!.pictures[0]!.y).toBeCloseTo(top, 6);
        expect(line!.baseline).toBeCloseTo(top + pictureHeight, 6);
        for (const span of line!.spans) expect(span.rise).toBeCloseTo(rise, 6);
      });

  for (const [family, height, top] of [
    ['Small', 14, 2],
    ['Big', 28, 16],
  ] as const)
    test(`14pt text and a 10pt picture in the ${family} face give a ${height}pt line`, () => {
      const [line] = lines('center', run('ab') + picture(10, face(family)), single, modern);
      expect(line!.height).toBeCloseTo(height, 6);
      expect(line!.pictures[0]!.y).toBeCloseTo(top, 6);
      expect(risesOf(line!)).toEqual([1]);
    });

  // An 8pt run has a 9.2pt box: a 7.24pt ascent, a 1.696pt descent, and a 0.264pt line gap.
  const faces = new Map<number, TextMeasurer>();
  const sized: TextMeasurer = {
    measure: measurer.measure,
    lineMetrics: (style, text) => {
      const size = style.fontSizePt;
      const shaped =
        faces.get(size) ??
        shapedMeasurer({ ascent: 905 * size, descent: 212 * size, lineGap: 33 * size });
      faces.set(size, shaped);
      return shaped.lineMetrics(style, text);
    },
  };
  for (const [runSize, pictureHeight, height, bottom, textBaseline] of [
    [12, 5, 13.8, 11.832, 12.104],
    [12, 9, 13.8, 13.8, 12.072],
    [12, 10, 13.8, 13.8, 11.572],
    [12, 11, 13.8, 13.8, 11.072],
    [12, 12, 13.8, 13.8, 10.572],
    [12, 13, 13.8, 13.8, 10.072],
    [12, 14, 14, 14, 9.772],
    [12, 16, 16, 16, 10.772],
    [16, 9, 18.4, 18.4, 16.672],
    [20, 9, 23, 23, 21.272],
    [6, 5, 9.2, 7.232, 7.504],
  ] as const)
    test(`a ${pictureHeight}pt picture in a ${runSize}pt run beside 8pt text`, () => {
      const image = picture(pictureHeight, `<w:sz w:val="${runSize * 2}"/>`);
      const small = run('ab', 'Text', '<w:sz w:val="16"/>');
      const [line] = lines('center', small + image + small, single, {
        ...modern,
        measurer: sized,
      });
      expect(line!.height).toBeCloseTo(height, 3);
      expect(line!.pictures[0]!.y + pictureHeight).toBeCloseTo(bottom, 3);
      for (const span of line!.spans)
        expect(line!.baseline - span.rise).toBeCloseTo(textBaseline, 3);
    });

  test('a line break in a taller run does not move the picture or the text', () => {
    const lineBreak = `<w:r><w:rPr>${face('Text')}</w:rPr><w:br/></w:r>`;
    const content = run('ab', 'Small') + picture(4, face('Text')) + lineBreak + run('cd');
    const [line] = lines('center', content, single, modern);
    expect(line!.height).toBeCloseTo(14, 6);
    expect(line!.pictures[0]!.y).toBeCloseTo(8, 6);
    expect(line!.spans[0]!.rise).toBeCloseTo(0, 6);
  });

  test('earlier modes leave the font of the run out', () => {
    // The 12pt picture is taller than the 8pt text and shorter than its own 14pt run.
    const middle = run('ab', 'Small') + picture(12, face('Text'));
    const short = run('ab', 'Small') + picture(10, face('Text'));
    for (const options of [{}, { compatibilityMode: 14 }]) {
      const [line] = lines('center', middle, single, options);
      expect(line!.height).toBeCloseTo(12, 6);
      expect(risesOf(line!)).toEqual([4]);
      expect(lines('center', short, single, options)).toEqual(
        lines('baseline', short, single, options)
      );
    }
    const [line] = lines('center', middle, single, modern);
    expect(line!.height).toBeCloseTo(14, 6);
    expect(risesOf(line!)).toEqual([4]);
  });

  const content = run('ab') + picture(10);
  const underlined = picture(10, '<w:u w:val="single"/>');
  for (const [name, runs, before] of [
    ['a picture alone', picture(10), single],
    ['a picture with only spaces', run('  ') + picture(10) + run(' '), single],
    ['two pictures', content + picture(10), single],
    ['an underlined picture run', run('ab') + underlined, single],
    ['a raised run', run('ab', 'Text', '<w:position w:val="8"/>') + picture(10), single],
    ['a lowered picture', run('ab') + picture(10, '<w:position w:val="-12"/>'), single],
    ['a superscript run', content + run('2', 'Text', '<w:vertAlign w:val="superscript"/>'), single],
    [
      'a bordered run',
      run('ab', 'Text', '<w:bdr w:val="single" w:sz="4" w:space="0"/>') + picture(10),
      single,
    ],
    ['a multiple', content, '<w:spacing w:line="360" w:lineRule="auto"/>'],
    ['spacing below single', content, '<w:spacing w:line="192" w:lineRule="auto"/>'],
    ['a minimum height', content, '<w:spacing w:line="600" w:lineRule="atLeast"/>'],
    ['exact spacing', content, '<w:spacing w:line="600" w:lineRule="exact"/>'],
  ] as const)
    test(`${name} has the default geometry under center`, () => {
      expect(lines('center', runs, before, modern)).toEqual(
        lines('baseline', runs, before, modern)
      );
    });

  test('the caret and the hit test follow the text', () => {
    const body = paragraph('center', run('abcd', 'Small') + picture(10, face('Text')), single);
    const layout = layoutOf(body, modern);
    const line = linesOf(layout)[0]!;
    // The 8pt caret is centered on the 10pt picture, which ends the 14pt line.
    const caret = caretBoxOnLine(line, 2, measurer);
    expect(caret.y - line.box.y).toBeCloseTo(5, 6);
    expect(caret.height).toBeCloseTo(8, 6);
    for (const y of [1, 7, 13])
      expect(hitTestPage(layout, 0, { x: caret.x + 1, y: line.box.y + y })?.position).toMatchObject(
        { paragraphId: line.range.paragraphId, offset: 2 }
      );
  });

  test('an incremental pass gives the geometry of a clean one', () => {
    const session = createLayoutSession();
    const bodyOf = (alignment: string, text: string, height: number, family: string) =>
      paragraph(null, run('before')) +
      paragraph(alignment, run(text, 'Small') + picture(height, face(family)), single) +
      paragraph(null, run('after'));
    const place = (line: LineRecord) => ({ y: line.box.y, ...geometryOf(line) });
    const heights: number[] = [];
    for (const [index, body] of [
      bodyOf('baseline', 'ab', 10, 'Text'),
      bodyOf('center', 'ab', 10, 'Text'),
      bodyOf('center', 'abc', 10, 'Text'),
      bodyOf('center', 'abc', 10, 'Big'),
      bodyOf('center', 'abc', 40, 'Big'),
      bodyOf('center', 'abc', 2, 'Small'),
      bodyOf('baseline', 'abc', 2, 'Small'),
    ].entries()) {
      const incremental = linesOf(layoutOf(body, { ...modern, session }, index + 1)).map(place);
      expect(incremental).toEqual(linesOf(layoutOf(body, modern)).map(place));
      heights.push(incremental[1]!.height);
    }
    expect(heights.slice(1, 6)).toEqual([14, 14, 28, 40, 8]);
  });
});

describe('wrapped lines', () => {
  // A 100pt measure: a 40pt picture and nine 6pt characters fit.
  const narrow = {
    geometry: { width: 120, height: 400, margin: { top: 10, right: 10, bottom: 10, left: 10 } },
  };

  test('only the line that holds the picture takes its height', () => {
    const all = lines('center', picture() + run('aaaa bbbb cccc dddd eeee ffff'), '', narrow);
    expect(all.length).toBeGreaterThan(1);
    expect(all[0]!.height).toBe(40);
    expect(risesOf(all[0]!)).toEqual([16]);
    for (const line of all.slice(1)) {
      expect(line.pictures).toEqual([]);
      expect(line.height).toBe(14);
      expect(risesOf(line)).toEqual([0]);
    }
  });

  test('a picture that wraps centers the text on its own line', () => {
    const all = lines('center', run('aaaa bbbb cccc ') + picture() + run('dd'), '', narrow);
    expect(all).toHaveLength(2);
    expect(all[0]!.height).toBe(14);
    expect(risesOf(all[0]!)).toEqual([0]);
    expect(all[1]!.height).toBe(40);
    expect(risesOf(all[1]!)).toEqual([16]);
  });
});

test('the caret and the hit test follow the centered text', () => {
  const layout = layoutOf(paragraph('center', run('abcd') + picture()));
  const line = linesOf(layout)[0]!;
  // The 14pt caret is centered on the 40pt picture.
  const caret = caretBoxOnLine(line, 2, measurer);
  expect(caret.y - line.box.y).toBe(13);
  expect(caret.height).toBe(14);
  for (const y of [1, 20, 39])
    expect(hitTestPage(layout, 0, { x: caret.x + 1, y: line.box.y + y })?.position).toMatchObject({
      paragraphId: line.range.paragraphId,
      offset: 2,
    });
});

test('an incremental pass gives the geometry of a clean one', () => {
  const session = createLayoutSession();
  const bodyOf = (alignment: string, text: string, height: number) =>
    paragraph(null, run('before')) +
    paragraph(alignment, run(text) + picture(height) + run('cd')) +
    paragraph(null, run('after'));
  for (const [index, body] of [
    bodyOf('baseline', 'ab', 40),
    bodyOf('center', 'ab', 40),
    bodyOf('center', 'abc', 40),
    bodyOf('center', 'abc', 72),
    bodyOf('center', 'abc', 10),
    bodyOf('baseline', 'abc', 40),
  ].entries()) {
    const place = (line: LineRecord) => ({ y: line.box.y, ...geometryOf(line) });
    const incremental = linesOf(layoutOf(body, { session }, index + 1)).map(place);
    expect(incremental).toEqual(linesOf(layoutOf(body)).map(place));
  }
});
