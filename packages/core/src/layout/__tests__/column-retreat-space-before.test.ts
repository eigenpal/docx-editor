// `w:widowControl` and `w:keepLines` (CT_OnOff, ECMA-376 Part 1, 17.3.1.44 and 17.3.1.14) can move
// a whole paragraph to the next column (`w:cols`, CT_Columns, 17.6.4) after its first line fits.
// Below a continuous section break (`w:type`, CT_SectType, 17.6.22), that column opens with the
// collapsed `w:spacing` (CT_Spacing, 17.3.1.33), as it does for a paragraph that does not fit at
// all. The standard does not state this case. The gaps in the first group are measurements
// in compatibility mode 15. The other tests compare the two ways to reach the column.

import { describe, expect, test } from 'bun:test';
import { buildNumberingIndex } from '../numbering-index.ts';
import { caretAt } from '../semantic-interaction.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
  type SemanticLayout,
} from '../semantic-layout.ts';
import type { ParagraphFragmentRecord } from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const measurer = createFixedMeasurer(6, 14);
type Options = NonNullable<Parameters<typeof layoutSemanticDocument>[2]>;

const document = (body: string) =>
  load(
    `<w:document xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
      `<w:body>${body}</w:body></w:document>`
  );
const text = (value: string) => `<w:t>${value.split('|').join('</w:t><w:br/><w:t>')}</w:t>`;
const OFF = '<w:widowControl w:val="0"/>';
const WIDOW = '<w:widowControl/>';
const KEEP = `<w:keepLines/>${OFF}`;

interface Spec {
  readonly height: number;
  readonly before?: number;
  readonly after?: number;
  readonly keeps?: string;
  readonly extra?: string;
  readonly runs?: string;
}
/** One paragraph with exact line spacing, in points. A `|` in `value` is a line break. */
const paragraph = (value: string, spec: Spec, sectPr = '') =>
  `<w:p><w:pPr>${spec.keeps ?? OFF}${spec.extra ?? ''}` +
  `<w:spacing w:before="${(spec.before ?? 0) * 20}" w:after="${(spec.after ?? 0) * 20}" ` +
  `w:line="${spec.height * 20}" w:lineRule="exact"/>${sectPr}</w:pPr>` +
  `${spec.runs ?? ''}${value ? `<w:r>${text(value)}</w:r>` : ''}</w:p>`;

const paragraphs = (layout: SemanticLayout, page = 0) =>
  layout.pages[page]!.fragments.filter(
    (fragment): fragment is ParagraphFragmentRecord => fragment.kind === 'paragraph'
  );
const textOf = (fragment: ParagraphFragmentRecord) =>
  fragment.lines
    .map((line) =>
      line.spans
        .map((span) => span.text)
        .join('')
        .trim()
    )
    .join('|');
const starting = (layout: SemanticLayout, prefix: string, page = 0) =>
  paragraphs(layout, page).filter((fragment) => textOf(fragment).startsWith(prefix));

describe('balanced columns below a continuous heading', () => {
  const letter = (columns: number) =>
    '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="0" w:footer="0"/>' +
    `<w:cols w:num="${columns}" w:space="720"/></w:sectPr>`;
  const columns = (count: number, middle: string, item: Spec, keeps: string, extra = '') =>
    document(
      paragraph('HEAD', { height: 10 }, letter(1)) +
        paragraph('ONE', item) +
        paragraph(middle, { ...item, keeps, extra }) +
        (count === 3 ? paragraph('LAST', item) : '') +
        paragraph('', { height: 1 }, letter(count)) +
        paragraph('FOLLOW', { height: 10 }) +
        letter(1)
    );
  const lay = (part: ReturnType<typeof document>, options: Options = {}) =>
    layoutSemanticDocument(part, 1, { measurer, compatibilityMode: 15, ...options });
  /** Checks one, two, and one lines per column. Each later column opens `gap` below the region. */
  const expectOpenings = (layout: SemanticLayout, count: number, middle: string, gap: number) => {
    expect(layout.pages).toHaveLength(1);
    const names = ['ONE', middle, 'LAST'].slice(0, count);
    const fragments = names.map((name) => {
      const found = starting(layout, name);
      expect(found).toHaveLength(1);
      return found[0]!;
    });
    expect(fragments.map((fragment) => fragment.lines.length)).toEqual([1, 2, 1].slice(0, count));
    const lefts = fragments.map((fragment) => fragment.lines[0]!.box.x);
    expect([...new Set(lefts)].sort((a, b) => a - b)).toEqual(lefts);
    for (const fragment of fragments.slice(1)) {
      expect(fragment.spacing.before).toBeCloseTo(gap, 8);
      expect(fragment.lines[0]!.box.y).toBeCloseTo(10 + gap, 8);
      expect(fragment.box.y).toBeCloseTo(10, 8);
    }
  };

  const cases = [WIDOW, KEEP].flatMap((keeps) =>
    [9, 12, 17.2].flatMap((height) =>
      [2, 3].map((count) => ({ rule: keeps === WIDOW ? 'widow' : 'keep', keeps, height, count }))
    )
  );
  test.each(cases)('$rule: $count columns of $height pt lines', ({ keeps, height, count }) => {
    for (const [after, gap] of [
      [0, 6],
      [3, 3],
      [6, 0],
    ] as const) {
      const part = columns(count, 'TWO|MORE', { height, before: 6, after }, keeps);
      expectOpenings(lay(part), count, 'TWO', gap);
    }
  });

  test('a paragraph that splits opens the next column without space', () => {
    const layout = lay(columns(3, 'TWO|MORE', { height: 17.2, before: 6 }, OFF));
    const [first, rest] = [starting(layout, 'TWO')[0]!, starting(layout, 'MORE')[0]!];
    expect(rest.paragraphId).toBe(first.paragraphId);
    expect(rest.lines[0]!.box.x).toBeGreaterThan(first.lines[0]!.box.x);
    expect(rest.spacing.before).toBe(0);
    expect(rest.lines[0]!.box.y).toBeCloseTo(10, 8);
  });

  test('a wrapped list item keeps the space, and its marker stays on the first line', () => {
    const numbering = load(
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
        '<w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>' +
        '<w:pPr><w:ind w:left="360" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
    );
    const item = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
    const layout = lay(
      columns(3, 'WRAPPED item with several words', { height: 17.2, before: 6 }, WIDOW, item),
      { numberingIndex: buildNumberingIndex(numbering.root) }
    );
    expectOpenings(layout, 3, 'WRAPPED', 6);
    const moved = starting(layout, 'WRAPPED')[0]!;
    expect(moved.marker!.box.y).toBeGreaterThanOrEqual(moved.lines[0]!.box.y);
    expect(moved.marker!.box.y).toBeLessThan(moved.lines[1]!.box.y);
  });
});

describe('a column that a paragraph can reach in two ways', () => {
  const EQUAL = '<w:cols w:num="2" w:space="200"/>';
  const UNEQUAL =
    '<w:cols w:num="2" w:equalWidth="0"><w:col w:w="3600" w:space="200"/><w:col w:w="1800"/></w:cols>';
  const section = (cols = EQUAL) =>
    '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="6000" w:h="4000"/>' +
    '<w:pgMar w:top="200" w:bottom="200" w:left="200" w:right="200" w:header="0" w:footer="0"/>' +
    `${cols}</w:sectPr>`;
  /** The region holds 130pt. After 90pt, one line of `TWO` fits. After 120pt, none does. */
  const RETREATS = 90;
  const OVERFLOWS = 120;
  const lay = (part: ReturnType<typeof document>, flowStartY = 50, options: Options = {}) =>
    layoutSemanticDocument(part, 1, { measurer, flowStartY, compatibilityMode: 15, ...options });
  const MOVED: Spec = { height: 20, before: 6, keeps: KEEP };
  const body = (fill: number, value: string, moved: Spec, cols = EQUAL) =>
    document(
      paragraph('FILL', { height: fill, after: 2 }) +
        paragraph(value, moved) +
        paragraph('NEXT', { height: 10, before: 5 }) +
        section(cols)
    );

  const RULES =
    '<w:pBdr><w:top w:val="single" w:sz="16" w:space="3" w:color="000000"/></w:pBdr>' +
    '<w:shd w:val="clear" w:fill="DDEEFF"/>';
  const SQUARE =
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
    'behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    '<wp:extent cx="381000" cy="190500"/><wp:wrapSquare wrapText="bothSides"/>' +
    '<wp:docPr id="1" name="pic1"/><a:graphic><a:graphicData uri="' +
    `${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    '<pic:spPr><a:xfrm><a:ext cx="381000" cy="190500"/></a:xfrm><a:prstGeom prst="rect"/>' +
    '</pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';

  test.each([
    { name: 'plain lines', value: 'TWO|MORE', moved: MOVED, cols: EQUAL },
    { name: 'a top rule', value: 'TWO|MORE', moved: { ...MOVED, extra: RULES }, cols: EQUAL },
    {
      name: 'a narrower column',
      value: 'TWO words that wrap in a narrow column',
      moved: MOVED,
      cols: UNEQUAL,
    },
    {
      name: 'its own square picture',
      value: 'TWO words that wrap beside a picture',
      moved: { ...MOVED, runs: SQUARE },
      cols: EQUAL,
    },
  ])('gives the same geometry with $name', ({ value, moved, cols }) => {
    const [retreated, overflowed] = [RETREATS, OVERFLOWS].map((fill) => {
      const part = body(fill, value, moved, cols);
      const layout = lay(part, 50, { inlineDrawingLayout: layoutContext(part) });
      expect(layout.pages).toHaveLength(1);
      const fragments = [...starting(layout, 'TWO'), ...starting(layout, 'NEXT')];
      expect(fragments).toHaveLength(2);
      const [first] = fragments as [ParagraphFragmentRecord];
      const { paragraphId } = first;
      expect(first.lines.length).toBeGreaterThan(1);
      expect(first.lines[0]!.box.x).toBeGreaterThan(paragraphs(layout)[0]!.box.x);
      // 6pt before, less the 2pt after of the paragraph above.
      expect(first.spacing.before).toBe(4);
      expect(first.box.y).toBeCloseTo(50, 8);
      return {
        fragments: fragments.map(({ box, lines, spacing, shadingBox, borders }) => ({
          box,
          spacing,
          shadingBox,
          borders,
          lines: lines.map((line) => ({ box: line.box, spans: line.spans })),
        })),
        drawings: (layout.pages[0]!.anchoredDrawings ?? []).map((drawing) => drawing.box),
        carets: [0, first.lines[1]!.range.start, first.lines[1]!.range.end].map((offset) =>
          caretAt(layout, { paragraphId, offset })
        ),
      };
    });
    expect(retreated!.carets.every(Boolean)).toBe(true);
    expect(retreated).toEqual(overflowed!);
  });

  test('a column that opens at the page top drops the space', () => {
    const layout = lay(body(140, 'TWO|MORE', MOVED), 0);
    const moved = starting(layout, 'TWO')[0]!;
    expect(moved.lines[0]!.box.x).toBeGreaterThan(0);
    expect(moved.spacing.before).toBe(0);
    expect(moved.lines[0]!.box.y).toBe(0);
  });

  test('a retreat from the last column to the next page drops the space', () => {
    const part = document(
      paragraph('LEFT', { height: 125 }) +
        paragraph('FILL', { height: 90 }) +
        paragraph('TWO|MORE', MOVED) +
        section()
    );
    const layout = lay(part);
    expect(layout.pages).toHaveLength(2);
    const moved = starting(layout, 'TWO', 1)[0]!;
    expect(moved.lines).toHaveLength(2);
    expect(moved.spacing.before).toBe(0);
    expect(moved.lines[0]!.box.y).toBe(0);
  });

  test('a section opening that leaves its first column empty keeps its whole space', () => {
    // Not a measurement. The rule for a section opening that does not fit at all applies.
    const cols =
      '<w:cols w:num="2" w:equalWidth="0"><w:col w:w="1000" w:space="200"/><w:col w:w="4400"/></w:cols>';
    const words = 'TWO words that need many lines in a very narrow column';
    const part = document(paragraph(words, { ...MOVED, before: 30 }) + section(cols));
    const layout = lay(part, 50, { spaceBeforeCarry: 10 } as Options);
    const moved = starting(layout, 'TWO')[0]!;
    expect(layout.pages).toHaveLength(1);
    expect(moved.lines[0]!.box.x).toBeGreaterThan(0);
    expect(moved.spacing.before).toBe(30);
    expect(moved.lines[0]!.box.y).toBeCloseTo(80, 8);
  });

  test('spacing and keep edits agree between warm and cold layout', () => {
    const session = createLayoutSession();
    for (const [index, moved] of [
      MOVED,
      { ...MOVED, before: 9 },
      { ...MOVED, keeps: OFF },
      { ...MOVED, keeps: WIDOW },
    ].entries()) {
      const part = body(RETREATS, 'TWO|MORE', moved);
      const options = { measurer, flowStartY: 50, compatibilityMode: 15 };
      const warm = layoutSemanticDocument(part, index + 1, { ...options, session });
      expect(warm.pages).toEqual(layoutSemanticDocument(part, index + 1, options).pages);
      const first = starting(warm, 'TWO')[0]!;
      expect(first.lines).toHaveLength(moved.keeps === OFF ? 1 : 2);
      expect(first.spacing.before).toBe(moved.before! - 2);
    }
  });
});
