// `w:noLeading` (CT_OnOff, ECMA-376 Part 4 §14.8.3.29; Part 1 §17.17.4) never outputs the
// additional leading that a font specifies between lines.

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_RUN_STYLE,
  FontResolutionError,
  HARFBUZZ_SHAPING_LIBRARY,
  createFixedMeasurer,
  createFontResourceSnapshot,
  createHarfBuzzTextShaper,
  createShapedMeasurer,
  harfBuzzFontValidator,
  initializeHarfBuzz,
  sha256FontBytes,
  type LineRecord,
  type ResolvedRunStyle,
  type TextMeasurer,
} from '../index.ts';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { authoredLineBox } from '../authored-line-boxes.ts';
import { tryCreateCanvasMeasurer, type CanvasTextContext } from '../canvas-measurer.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { resolveRunStyle, runStylesEqual } from '../run-style.ts';
import { createLayoutSession, layoutSemanticDocument } from '../semantic-layout.ts';
import { buildStyleCascadeTable, type StyleCascadeTable } from '../style-cascade.ts';

await initializeHarfBuzz();

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const EM = 2048;
/** `hhea` values of the two faces, in units of a 2048 em. */
const GAP_FACE = { ascent: 1854, descent: 434, gap: 67 };
const GAPLESS_FACE = { ascent: 1950, descent: 550, gap: 0 };

const FILES: Record<string, string> = {
  'Gap Sans': 'LiberationSans-Regular.ttf',
  'Gapless Sans': 'Carlito-Regular.ttf',
};
const request = (family: string) => ({ family, weight: 400, style: 'normal' as const });
const fonts = createFontResourceSnapshot({
  epoch: 1,
  maxFontBytes: 2_000_000,
  resources: Object.entries(FILES).map(([family, file]) => {
    const bytes = new Uint8Array(
      readFileSync(new URL(`../../../../fonts/assets/${file}`, import.meta.url))
    );
    return {
      request: request(family),
      id: family,
      bytes,
      hash: sha256FontBytes(bytes),
      faceIndex: 0,
    };
  }),
  validateFont: harfBuzzFontValidator,
});
const shapedMeasurer = () =>
  createShapedMeasurer({
    shaper: createHarfBuzzTextShaper(),
    resolveFont: (style) => {
      const font = fonts.resolve(request(style.fontFamily ?? 'Gap Sans'));
      if (font instanceof FontResolutionError) throw font;
      return font;
    },
    fallback: createFixedMeasurer(6, 14),
    shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
    unicodeDataVersion: '15.1',
  });

function part(xml: string, name: string) {
  const parsed = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

const cascade = (mode: number | undefined, option: string): StyleCascadeTable =>
  buildStyleCascadeTable(
    null,
    undefined,
    part(
      `<w:settings xmlns:w="${W}"><w:compat>${option}${
        mode === undefined
          ? ''
          : `<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/>`
      }</w:compat></w:settings>`,
      '/word/settings.xml'
    ).root
  );

const ON = '<w:noLeading/>';
const SINGLE = ' w:line="240" w:lineRule="auto"';

const paragraph = (sizePt: number, family = 'Gap Sans', spacing = SINGLE, text = 'Text') =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0"${spacing}/><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${sizePt * 2}"/></w:rPr></w:pPr>${
    text &&
    `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${sizePt * 2}"/></w:rPr><w:t>${text}</w:t></w:r>`
  }</w:p>`;
const table = (content: string) =>
  `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr></w:tbl>`;
const documentOf = (body: string) =>
  part(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, '/word/document.xml');

type Layout = ReturnType<typeof layoutSemanticDocument>;
type Block = Layout['pages'][number]['fragments'][number];
const linesOf = (block: Block): LineRecord[] =>
  block.kind === 'paragraph'
    ? [...block.lines]
    : block.rows.flatMap((row) => row.cells.flatMap((cell) => cell.blocks.flatMap(linesOf)));
const bodyLines = (layout: Layout) =>
  layout.pages.flatMap((page) => page.fragments.flatMap(linesOf));
const lay = (body: string, styleCascade: StyleCascadeTable, measurer: TextMeasurer) =>
  bodyLines(layoutSemanticDocument(documentOf(body), 1, { measurer, styleCascade }));
const box = (line: LineRecord) => ({ height: line.box.height, baseline: line.baseline });

const natural = (face: typeof GAP_FACE, sizePt: number, gap: boolean) => ({
  height: ((face.ascent + face.descent + (gap ? face.gap : 0)) / EM) * sizePt,
  baseline: ((face.ascent + (gap ? face.gap : 0)) / EM) * sizePt,
});
function expectBox(line: LineRecord, expected: { height: number; baseline: number }) {
  // Measured heights are quantized to 0.01pt.
  expect(line.box.height).toBeCloseTo(expected.height, 1);
  expect(line.baseline).toBeCloseTo(expected.baseline, 1);
}

test('an enabled option takes the font leading out of body, cell, and empty lines', () => {
  const measurer = shapedMeasurer();
  for (const sizePt of [8, 10, 12, 15]) {
    const body =
      paragraph(sizePt) +
      paragraph(sizePt, 'Gap Sans', SINGLE, '') +
      table(paragraph(sizePt)) +
      paragraph(sizePt);
    for (const mode of [undefined, 11, 12, 14]) {
      for (const option of [ON, '<w:noLeading w:val="1"/>', '<w:noLeading w:val="true"/>']) {
        const lines = lay(body, cascade(mode, option), measurer);
        expect(lines).toHaveLength(4);
        for (const line of lines) expectBox(line, natural(GAP_FACE, sizePt, false));
      }
    }
  }
});

test('a missing option, a false option, and mode 15 keep the font leading', () => {
  const measurer = shapedMeasurer();
  const body = paragraph(12) + table(paragraph(12)) + paragraph(12);
  const missing = lay(body, cascade(14, ''), measurer);
  for (const line of missing) expectBox(line, natural(GAP_FACE, 12, true));
  for (const [mode, option] of [
    [undefined, '<w:noLeading w:val="0"/>'],
    [11, '<w:noLeading w:val="false"/>'],
    [14, '<w:noLeading w:val="off"/>'],
    [15, ON],
    [15, ''],
  ] as const) {
    expect(lay(body, cascade(mode, option), measurer).map(box)).toEqual(missing.map(box));
  }
});

test('the difference adds up over the lines of a page', () => {
  const measurer = shapedMeasurer();
  const body = paragraph(12).repeat(30);
  const last = (option: string) => lay(body, cascade(14, option), measurer).at(-1)!.box.y;
  expect(last('') - last(ON)).toBeCloseTo(29 * (GAP_FACE.gap / EM) * 12, 0);
});

test('a font without leading and a measurer without leading keep their lines', () => {
  const gapless = paragraph(12, 'Gapless Sans');
  for (const measurer of [shapedMeasurer(), createFixedMeasurer(6, 14)]) {
    const off = lay(gapless, cascade(14, ''), measurer);
    expect(lay(gapless, cascade(14, ON), measurer).map(box)).toEqual(off.map(box));
  }
  expectBox(lay(gapless, cascade(14, ON), shapedMeasurer())[0]!, natural(GAPLESS_FACE, 12, false));
});

test('header lines leave out the font leading', () => {
  const header = part(
    `<w:hdr xmlns:w="${W}">${paragraph(12)}${table(paragraph(12))}${paragraph(12)}</w:hdr>`,
    '/word/header1.xml'
  );
  const measurer = shapedMeasurer();
  for (const option of [ON, '']) {
    const story = layoutHeaderFooterStory(
      header,
      468,
      measurer,
      'test',
      undefined,
      cascade(14, option)
    );
    const lines = story.fragments.flatMap(linesOf);
    expect(lines).toHaveLength(3);
    for (const line of lines) expectBox(line, natural(GAP_FACE, 12, option === ''));
  }
});

test('exact and minimum heights stay, and a multiple scales the line without leading', () => {
  const measurer = shapedMeasurer();
  const line = (spacing: string, option: string) =>
    lay(paragraph(12, 'Gap Sans', spacing), cascade(14, option), measurer)[0]!;
  const exact = ' w:line="400" w:lineRule="exact"';
  expect(box(line(exact, ON))).toEqual(box(line(exact, '')));
  expect(line(' w:line="400" w:lineRule="atLeast"', ON).box.height).toBeCloseTo(20, 5);
  // The text is taller than this minimum, so the natural height shows.
  expect(line(' w:line="40" w:lineRule="atLeast"', ON).box.height).toBeCloseTo(
    natural(GAP_FACE, 12, false).height,
    1
  );
  expect(line(' w:line="480" w:lineRule="auto"', ON).box.height).toBeCloseTo(
    natural(GAP_FACE, 12, false).height * 2,
    1
  );
});

test('two documents that share a measurer, a session, and a cache keep their own lines', () => {
  const measurer = shapedMeasurer();
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const document = documentOf(paragraph(12) + table(paragraph(12)) + paragraph(12));
  const on = cascade(14, ON);
  const off = cascade(14, '');
  expect(on.cacheToken).not.toBe(off.cacheToken);
  for (const styleCascade of [off, on, off, on]) {
    const warm = layoutSemanticDocument(document, 1, { measurer, styleCascade, session, cache });
    const cold = layoutSemanticDocument(document, 1, {
      measurer: shapedMeasurer(),
      styleCascade,
    });
    expect(warm.pages).toEqual(cold.pages);
    for (const line of bodyLines(warm))
      expectBox(line, natural(GAP_FACE, 12, styleCascade === off));
  }
});

test('the resolved style carries the option without a change to its formatting', () => {
  const on = resolveRunStyle([], cascade(14, ON).themeFonts);
  const off = resolveRunStyle([], cascade(14, '').themeFonts);
  expect(on.noLeading).toBe(true);
  expect('noLeading' in off).toBe(false);
  expect(runStylesEqual(on, off)).toBe(false);
  expect({ ...on, noLeading: undefined }).toEqual({ ...off, noLeading: undefined });
});

const style = (overrides: Partial<ResolvedRunStyle>): ResolvedRunStyle => ({
  ...DEFAULT_RUN_STYLE,
  fontSizePt: 20,
  ...overrides,
});

test('the browser measurer uses the reported face box, and does not mix the two lines', () => {
  const context: CanvasTextContext = {
    font: '',
    measureText(text) {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(this.font)?.[1]);
      return {
        width: text.length * size * 0.5,
        fontBoundingBoxAscent: size * 0.9,
        fontBoundingBoxDescent: size * 0.2,
      };
    },
  };
  const measurer = tryCreateCanvasMeasurer({ context, scale: 1 })!;
  const plain = style({ fontFamily: 'Gap Sans' });
  for (let pass = 0; pass < 2; pass += 1) {
    expect(measurer.lineMetrics(plain).height).toBeCloseTo(23, 5);
    expect(measurer.lineMetrics({ ...plain, noLeading: true }).height).toBeCloseTo(22, 5);
  }
});

test('a recorded line box leaves out its leading too', () => {
  const whole = authoredLineBox(style({ fontFamily: 'Helvetica' }))!;
  const tight = authoredLineBox(style({ fontFamily: 'Helvetica', noLeading: true }))!;
  expect(tight.height).toBeLessThan(whole.height);
  // The leading is above the baseline, so the descent does not move.
  expect(tight.height - tight.baseline).toBeCloseTo(whole.height - whole.baseline, 6);
});

// `w:suppressSpacingAtTopOfPage` (CT_OnOff, ECMA-376 Part 4 §14.8.3.41) ignores the at-least
// minimum of the first line on a page; `w:noLeading` still sets what that line measures.
test('the first line on a page keeps its natural box with or without font leading', () => {
  const measurer = shapedMeasurer();
  const minimum = ' w:line="480" w:lineRule="atLeast"';
  for (const mode of [11, 14])
    for (const option of ['', ON]) {
      const styleCascade = cascade(mode, `${option}<w:suppressSpacingAtTopOfPage/>`);
      const [first, second] = lay(
        paragraph(12, 'Gap Sans', minimum) + paragraph(12, 'Gap Sans', minimum),
        styleCascade,
        measurer
      );
      expectBox(first!, natural(GAP_FACE, 12, option === ''));
      expect(second!.box.height).toBe(24);
    }
});
