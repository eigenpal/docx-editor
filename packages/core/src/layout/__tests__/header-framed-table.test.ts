// A table in a header (`w:hdr`, CT_HdrFtr, ECMA-376 Part 1 §17.10.4) whose cell paragraphs all
// state one text frame (`w:framePr`, CT_FramePr, §17.3.1.11), without a `w:tblpPr` (CT_TblPPr,
// §17.4.57). The table sits at the frame's place. The paragraphs outside the frame alone give
// the header its height.

import { describe, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import type {
  BlockFragmentRecord,
  PageFurniture,
  PageGeometry,
  PageRecord,
} from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const NAMESPACES =
  `xmlns:w="${W}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ` +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  `xmlns:pic="${PIC}" ` +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const HEADER = '/word/header1.xml';
const CHAR = 5;
const LINE = 12;
const measurer = createFixedMeasurer(CHAR, LINE);
/** The page of the fixture, in points: the header and the text area both start at 119.9. */
const PAGE = { width: 595.3, height: 841.9 };
const TOP = 119.9;
const LEFT = 77.95;
const RIGHT = 72;
/** The size at which one character measures `CHAR` by `LINE` points. */
const SIZE = '<w:rPr><w:sz w:val="22"/></w:rPr>';

type Attributes = Readonly<Record<string, string | undefined>>;
const FRAME: Attributes = {
  w: '6340',
  h: '2750',
  hRule: 'exact',
  hSpace: '180',
  wrap: 'around',
  vAnchor: 'page',
  hAnchor: 'text',
  x: '3873',
  y: '-70',
};
const framePr = (attributes: Attributes) =>
  `<w:framePr ${Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `w:${name}="${value}"`)
    .join(' ')}/>`;
const run = (text: string) => (text ? `<w:r>${SIZE}<w:t>${text}</w:t></w:r>` : '');
const paragraph = (content: string, frame = '', properties = '') =>
  `<w:p><w:pPr>${frame}<w:spacing w:before="0" w:after="0"/>${properties}${SIZE}</w:pPr>${content}</w:p>`;
const inline = (id: number, size: number) =>
  '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
  `<wp:extent cx="${size * 12700}" cy="${size * 12700}"/><wp:docPr id="${id}" name="mark"/>` +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="mark"/>` +
  '<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill><pic:spPr>' +
  `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${size * 12700}" cy="${size * 12700}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

interface Options {
  readonly frame?: Attributes;
  /** The frame of each cell and of the paragraph after the table; '' states none. */
  readonly frames?: readonly [string, string, string];
  readonly cells?: readonly [string, string];
  /** The framed paragraph after the table, or false without one. */
  readonly last?: string | false;
  readonly before?: string;
  readonly after?: string;
  readonly table?: string;
  readonly mode?: number;
  readonly root?: 'hdr' | 'ftr';
  readonly marginTop?: number;
  readonly body?: readonly string[];
}
const BODY = ['S0', 'S1', 'S2'];
const blanks = (count: number) => paragraph('').repeat(count);

function markup(options: Options): string {
  const own = framePr({ ...FRAME, ...options.frame });
  const [first, second, last] = options.frames ?? [own, own, own];
  const cells = options.cells ?? [run('H0'), run('H1')];
  const cell = (width: number, content: string, frame: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${paragraph(content, frame)}</w:tc>`;
  return (
    (options.before ?? '') +
    `<w:tbl><w:tblPr>${options.table ?? ''}<w:tblW w:w="0" w:type="auto"/><w:tblLayout w:type="fixed"/>` +
    '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="720"/><w:gridCol w:w="5173"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:val="2636"/></w:trPr>' +
    `${cell(720, cells[0], first)}${cell(5173, cells[1], second)}</w:tr></w:tbl>` +
    (options.last === false ? '' : paragraph(options.last ?? '', last)) +
    (options.after ?? blanks(2))
  );
}

function lay(options: Options = {}, pages = 1) {
  const root = options.root ?? 'hdr';
  const part = load(`<w:${root} ${NAMESPACES}>${markup(options)}</w:${root}>`, HEADER);
  const saved = serializeOoxmlPart(part);
  const compatibilityMode = options.mode ?? 15;
  const top = options.marginTop ?? TOP;
  const story = layoutHeaderFooterStory(
    part,
    PAGE.width - LEFT - RIGHT,
    measurer,
    'header-framed-table-test',
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    layoutContext(part, HEADER),
    undefined,
    undefined,
    {
      pageNumber: 1,
      pageWidth: PAGE.width,
      pageHeight: PAGE.height,
      marginLeft: LEFT,
      marginRight: RIGHT,
      marginTop: top,
      marginBottom: 72,
      storyDistance: TOP,
    },
    undefined,
    { compatibilityMode }
  );
  const geometry: PageGeometry = {
    width: PAGE.width,
    height: PAGE.height,
    margin: { top, right: RIGHT, bottom: 72, left: LEFT },
    headerDistance: TOP,
    footerDistance: 36,
  };
  const stories = new Map([['default', story]]) as PageFurniture['headers'];
  const furniture: PageFurniture = {
    titlePage: false,
    evenAndOddHeaders: false,
    headers: root === 'hdr' ? stories : new Map(),
    footers: root === 'ftr' ? stories : new Map(),
  };
  const texts = options.body ?? BODY;
  const document = load(
    `<w:document xmlns:w="${W}"><w:body>${Array.from({ length: pages }, (_, page) =>
      texts
        .map((text, index) =>
          paragraph(run(text), '', page > 0 && index === 0 ? '<w:pageBreakBefore/>' : '')
        )
        .join('')
    ).join('')}</w:body></w:document>`
  );
  const layout = layoutSemanticDocument(document, 1, {
    measurer,
    geometry,
    furniture,
    compatibilityMode,
  });
  expect(serializeOoxmlPart(part)).toBe(saved);
  return { story, layout, page: layout.pages[0]! };
}

type Place = { readonly x: number; readonly y: number };
/** Every text line and picture, by its place on the sheet. */
function places(page: PageRecord): Record<string, Place> {
  const found: Record<string, Place> = {};
  let pictures = 0;
  const read = (fragments: readonly BlockFragmentRecord[], x: number, y: number) => {
    for (const fragment of fragments) {
      if (fragment.kind === 'table') {
        for (const row of fragment.rows) for (const cell of row.cells) read(cell.blocks, x, y);
        continue;
      }
      if (fragment.kind !== 'paragraph') continue;
      for (const line of fragment.lines) {
        const text = line.spans.map((span) => span.text).join('');
        if (text) found[text] = { x: x + line.spans[0]!.box.x, y: y + line.box.y };
        for (const { paintBounds: box } of line.drawings ?? [])
          found[`X${pictures++}`] = { x: x + box.x, y: y + box.y };
      }
    }
  };
  const { header } = page;
  if (header) read(header.fragments, header.box.x - page.box.x, header.box.y - page.box.y);
  read(page.fragments, page.contentBox.x - page.box.x, page.contentBox.y - page.box.y);
  return found;
}
const at = (place: Place | undefined, x: number, y: number) => {
  expect(place?.x).toBeCloseTo(x, 4);
  expect(place?.y).toBeCloseTo(y, 4);
};
const outOfFlow = (fragments: readonly BlockFragmentRecord[]) =>
  fragments.map((fragment) => 'outOfFlow' in fragment && fragment.outOfFlow === true);
const table = (fragments: readonly BlockFragmentRecord[]) =>
  fragments.find((fragment) => fragment.kind === 'table')!;

/** The frame's left edge: 193.65 right of the text. */
const FRAME_LEFT = LEFT + 193.65;
const BLANK_LINES = TOP + 2 * LINE;

describe.each([14, 15])('a header table in a text frame, mode %i', (mode) => {
  test('sits at the frame and reserves no header height', () => {
    const { story, page } = lay({ mode });
    expect(story.flowHeight).toBeCloseTo(2 * LINE, 6);
    const found = places(page);
    // The negative page offset stops at the page top.
    at(found.H0, FRAME_LEFT, 0);
    at(found.H1, FRAME_LEFT + 36, 0);
    for (const [index, text] of BODY.entries()) at(found[text], LEFT, BLANK_LINES + index * LINE);
    // The table and the matching paragraph leave the flow, in document order, and stay editable.
    expect(outOfFlow(story.fragments)).toEqual([true, true, false, false]);
    const [, blank] = story.fragments;
    if (blank?.kind !== 'paragraph') throw new Error('Missing framed paragraph');
    expect(blank.lines).toHaveLength(1);
    expect(blank.box.x).toBeCloseTo(193.65, 6);
    expect(blank.box.width).toBeCloseTo(317, 6);
    expect(blank.box.y).toBeCloseTo(131.8 - TOP, 6);
  });

  test('places pictures in the cells the same way', () => {
    const { story, page } = lay({ mode, cells: [inline(1, 24), inline(2, 44)] });
    const found = places(page);
    at(found.X0, FRAME_LEFT, 0);
    at(found.X1, FRAME_LEFT + 36, 0);
    at(found.S0, LEFT, BLANK_LINES);
    expect(story.flowHeight).toBeCloseTo(2 * LINE, 6);
  });

  test('works without the matching paragraph', () => {
    const { story, page } = lay({ mode, last: false });
    at(places(page).H0, FRAME_LEFT, 0);
    at(places(page).S0, LEFT, BLANK_LINES);
    expect(outOfFlow(story.fragments)).toEqual([true, false, false]);
  });

  test.each([1, 2, 3])('takes its height from %i ordinary paragraphs', (count) => {
    const { page } = lay({ mode, after: blanks(count) });
    at(places(page).H0, FRAME_LEFT, 0);
    at(places(page).S0, LEFT, TOP + count * LINE);
  });

  test.each([
    ['a page horizontal anchor', { hAnchor: 'page' }, 193.65, 0],
    ['a margin horizontal anchor', { hAnchor: 'margin' }, FRAME_LEFT, 0],
    ['a positive offset', { y: '360' }, FRAME_LEFT, 18],
    ['a margin vertical anchor', { vAnchor: 'margin' }, FRAME_LEFT, TOP - 3.5],
    ['no authored height', { h: undefined, hRule: undefined }, FRAME_LEFT, 0],
    ['a minimum height', { hRule: 'atLeast' }, FRAME_LEFT, 0],
    ['a locked anchor', { anchorLock: '1' }, FRAME_LEFT, 0],
    ['automatic wrapping', { wrap: 'auto' }, FRAME_LEFT, 0],
  ] as const)('reads %s', (_name, frame, x, y) => {
    const { page } = lay({ mode, frame });
    at(places(page).H0, x, y);
    at(places(page).S0, LEFT, BLANK_LINES);
  });

  test('keeps an ordinary paragraph before the table in the flow', () => {
    const { story, page } = lay({ mode, before: paragraph(run('H2')) });
    const found = places(page);
    at(found.H2, LEFT, TOP);
    at(found.H0, FRAME_LEFT, 0);
    at(found.S0, LEFT, TOP + 3 * LINE);
    expect(outOfFlow(story.fragments)).toEqual([false, true, true, false, false]);
  });

  test('wraps body text around the box of the frame', () => {
    // 60 characters measure 300 points, and the passage beside the frame has about 185.
    const long = Array.from({ length: 12 }, () => 'word').join(' ');
    const { page } = lay({ mode, frame: { y: '2400' }, body: [long, 'S1'] });
    at(places(page).H0, FRAME_LEFT, 120);
    const first = page.fragments[0]!;
    if (first.kind !== 'paragraph') throw new Error('Missing body paragraph');
    expect(first.lines).toHaveLength(2);
    for (const line of first.lines) {
      const last = line.spans.findLast((span) => span.text.trim())!;
      expect(last.box.x).toBeLessThan(193.65 - 9);
    }
    // Without the frame over the body, the text takes one line.
    const clear = lay({ mode, body: [long, 'S1'] }).page.fragments[0]!;
    expect(clear.kind === 'paragraph' && clear.lines).toHaveLength(1);
  });

  test('gives every page the same header', () => {
    const { layout } = lay({ mode }, 3);
    expect(layout.pages).toHaveLength(3);
    for (const page of layout.pages) {
      at(places(page).H0, FRAME_LEFT, 0);
      at(places(page).S0, LEFT, BLANK_LINES);
    }
  });

  test('keeps the header height when a page number in a cell grows', () => {
    const field = `<w:fldSimple w:instr=" PAGE ">${run('1')}</w:fldSimple>`;
    const { story } = lay({ mode, cells: [run('H0'), field] });
    const context = { totalPages: 1000, sectionPages: 1000 };
    const one = story.withPageContext({ ...context, pageNumber: 1 });
    const many = story.withPageContext({ ...context, pageNumber: 1000 });
    expect(story.withPageContext({ ...context, pageNumber: 1 })).toBe(one);
    for (const projected of [one, many]) {
      expect(projected.flowHeight).toBeCloseTo(2 * LINE, 6);
      expect(table(projected.fragments).box.x).toBeCloseTo(193.65, 6);
    }
  });

  const own = framePr(FRAME);
  const other = framePr({ ...FRAME, x: '3973' });
  test.each([
    ['no frame', { frames: ['', '', ''] }],
    ['a frame in one cell only', { frames: [own, '', own] }],
    ['two frames in the cells', { frames: [own, other, own] }],
    ['a frame after the table only', { frames: ['', '', own] }],
    ['another frame after the table', { frames: [own, own, other] }],
    ['text in the framed paragraph after the table', { last: run('Tail') }],
    ['no ordinary paragraph', { after: '' }],
    ['another table', { after: markup({}) }],
    ['another frame in the header', { after: blanks(1) + paragraph('', other) + blanks(1) }],
    ['a text vertical anchor', { frame: { vAnchor: 'text' } }],
    ['an alignment', { frame: { xAlign: 'right' } }],
    ['text kept off the sides', { frame: { wrap: 'notBeside' } }],
    ['no width', { frame: { w: undefined } }],
    ['a frame narrower than the table', { frame: { w: '3000' } }],
    ['a frame shorter than the table', { frame: { h: '1000' } }],
    ['a frame past the page edge', { frame: { x: '6000' } }],
    ['a frame past the page bottom', { frame: { y: '15000' } }],
    ['a frame over the header text', { frame: { x: '0' } }],
    ['header text that reaches the frame', { after: paragraph(run('x'.repeat(60))) + blanks(1) }],
    [
      'centered header text',
      { after: paragraph(run('Mid'), '', '<w:jc w:val="center"/>') + blanks(1) },
    ],
    ['an unknown wrap', { frame: { wrap: 'sideways' } }],
    ['an unreadable offset', { frame: { x: 'NaN' } }],
    ['an offset out of range', { frame: { y: '999999999999' } }],
    ['a footer', { root: 'ftr' }],
  ] as [string, Options][])('keeps the flow with %s', (_name, options) => {
    const { story } = lay({ mode, ...options });
    expect(outOfFlow([table(story.fragments)])).toEqual([false]);
    // The table keeps its row height in the story.
    expect(story.flowHeight).toBeGreaterThan(131);
  });

  test("reads the table's own position before the frame", () => {
    const position =
      '<w:tblpPr w:vertAnchor="page" w:horzAnchor="page" w:tblpX="2001" w:tblpY="401"/>';
    const { story, page } = lay({ mode, table: position });
    at(places(page).H0, 100, 20);
    expect(outOfFlow([table(story.fragments)])).toEqual([true]);
    // The framed paragraph after it is not part of that position.
    expect(story.fragments).toHaveLength(4);
  });
});
