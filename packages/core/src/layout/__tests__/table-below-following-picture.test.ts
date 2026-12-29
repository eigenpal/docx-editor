// An in-flow table (`w:tbl`, CT_Tbl, ECMA-376 Part 1 §17.4.37) under a picture that is anchored
// after it (`wp:anchor`, CT_Anchor, §20.4.2.3). A negative `wp:posOffset` in `wp:positionV`
// (CT_PosV, §20.4.2.11) lifts the picture over the table, and the table clears its wrap band.
import { describe, expect, test } from 'bun:test';
import { applyTreeOp, type OoxmlNode, type OoxmlPart } from '../../store/index.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import type { PendingLine } from '../pending-line.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { SemanticLayout, TableFragmentRecord } from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const PIC_URI = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const measurer = createFixedMeasurer(6, 12);
/** A 468pt by 648pt text area. */
const geometry = {
  width: 612,
  height: 792,
  margin: { top: 72, right: 72, bottom: 72, left: 72 },
};
const LINE = 12;
const ROW = 31.5;
/** Height of the nine-row table that most cases use, which is where its anchor paragraph starts. */
const TABLE = 9 * ROW;

const emu = (pt: number) => Math.round(pt * 12_700);
const paragraph = (text: string, { height = LINE, runs = '' } = {}) =>
  '<w:p><w:pPr><w:widowControl w:val="0"/>' +
  `<w:spacing w:before="0" w:after="0" w:line="${height * 20}" w:lineRule="exact"/></w:pPr>${runs}` +
  (text ? `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>` : '') +
  '</w:p>';

function table({ rows = 9, width = 462, props = '', header = false } = {}): string {
  const row = (index: number) =>
    `<w:tr><w:trPr><w:trHeight w:val="${ROW * 20}" w:hRule="exact"/>` +
    `${header && index === 0 ? '<w:tblHeader/>' : ''}</w:trPr>` +
    `<w:tc><w:tcPr><w:tcW w:w="${width * 20}" w:type="dxa"/></w:tcPr>${paragraph(`Row ${index}`)}</w:tc></w:tr>`;
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${width * 20}" w:type="dxa"/>${props}<w:tblLayout w:type="fixed"/>` +
    '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    `<w:tblGrid><w:gridCol w:w="${width * 20}"/></w:tblGrid>` +
    Array.from({ length: rows }, (_, index) => row(index)).join('') +
    '</w:tbl>'
  );
}

interface PictureOptions {
  readonly id?: number;
  readonly x?: number;
  readonly y: number;
  readonly width?: number;
  readonly height?: number;
  readonly below?: number;
  readonly frame?: 'paragraph' | 'margin' | 'page';
  readonly wrap?: 'square' | 'topAndBottom' | 'none';
}

function picture(options: PictureOptions): string {
  const { id = 1, x = 0, y, width = 100, height = 42, below = 0 } = options;
  const wraps = {
    square: '<wp:wrapSquare wrapText="bothSides"/>',
    topAndBottom: '<wp:wrapTopAndBottom/>',
    none: '<wp:wrapNone/>',
  };
  const size = `cx="${emu(width)}" cy="${emu(height)}"`;
  return (
    `<w:r><w:drawing><wp:anchor distT="0" distB="${emu(below)}" distL="0" distR="0" simplePos="0" ` +
    `behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="${id}">` +
    '<wp:simplePos x="0" y="0"/>' +
    `<wp:positionH relativeFrom="column"><wp:posOffset>${emu(x)}</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="${options.frame ?? 'paragraph'}"><wp:posOffset>${emu(y)}</wp:posOffset></wp:positionV>` +
    `<wp:extent ${size}/>${wraps[options.wrap ?? 'square']}<wp:docPr id="${id}" name="Picture ${id}"/>` +
    `<a:graphic><a:graphicData uri="${PIC_URI}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
  );
}

const anchor = (...pictures: PictureOptions[]) =>
  paragraph('Anchor', { runs: pictures.map(picture).join('') });
const part = (body: string) => load(`<w:document ${NS}><w:body>${body}</w:body></w:document>`);
const optionsFor = (source: OoxmlPart, compatibilityMode: number) => ({
  measurer,
  geometry,
  compatibilityMode,
  inlineDrawingLayout: layoutContext(source),
  drawingLayoutEpoch: 'constant',
  projectionEpoch: 'constant',
});
const layOut = (source: OoxmlPart, mode = 15): SemanticLayout =>
  layoutSemanticDocument(source, 1, optionsFor(source, mode));
const render = (body: string, mode = 15) => layOut(part(body), mode);

const tablesOf = (layout: SemanticLayout) =>
  layout.pages.flatMap((page) =>
    page.fragments.filter((block): block is TableFragmentRecord => block.kind === 'table')
  );
const tableTop = (layout: SemanticLayout) => tablesOf(layout)[0]!.box.y;
/** First line tops of the body paragraphs on page one; cell paragraphs are not body paragraphs. */
const lineTops = (layout: SemanticLayout) =>
  layout.pages[0]!.fragments.flatMap((block) =>
    block.kind === 'paragraph' ? [block.lines[0]!.box.y] : []
  );
/** The pictures of the first page stand at `tops`, in document order. */
function expectPictures(layout: SemanticLayout, tops: readonly number[]) {
  const drawings = layout.pages[0]!.anchoredDrawings ?? [];
  expect(drawings).toHaveLength(tops.length);
  for (const [index, top] of tops.entries()) expect(drawings[index]!.y).toBeCloseTo(top, 3);
}

/** The table opens at `top` in one piece, and the paragraph after it follows. */
function expectMoved(layout: SemanticLayout, top: number) {
  expect(layout.pages).toHaveLength(1);
  expect(tablesOf(layout)).toHaveLength(1);
  expect(tableTop(layout)).toBeCloseTo(top, 3);
  expect(tablesOf(layout)[0]!.rows).toHaveLength(9);
  expect(lineTops(layout).at(-1)!).toBeCloseTo(top + TABLE, 3);
}

describe('a picture raised over the table before its paragraph', () => {
  // [offset, picture top, table top]. The top margin stops the first two pictures.
  test.each([
    [-460, 0, 42],
    [-300, 0, 42],
    [-280, 3.5, 45.5],
    [-230, 53.5, 95.5],
    [-38, 245.5, 287.5],
  ])('an offset of %d points moves the whole table', (y, top, moved) => {
    const layout = render(table() + anchor({ y }));
    expectPictures(layout, [top]);
    expectMoved(layout, moved);
  });

  test('the distance below the picture counts', () => {
    expectMoved(render(table() + anchor({ y: -300, height: 68, below: 5 })), 73);
  });

  test('top-and-bottom wrapping moves the table too', () => {
    expectMoved(render(table() + anchor({ y: -300, wrap: 'topAndBottom' })), 42);
  });

  test('pictures side by side move the table once', () => {
    const layout = render(table() + anchor({ y: -300 }, { id: 2, x: 300, y: -300 }));
    expectPictures(layout, [0, 0]);
    expectMoved(layout, 42);
  });

  test('an anchor paragraph without text gives the same result', () => {
    const source = table() + paragraph('', { runs: picture({ y: -300 }) });
    expectMoved(render(source), 42);
  });

  test('paragraphs between the table and the anchor follow the table', () => {
    const layout = render(table() + paragraph('Between') + anchor({ y: -300 }));
    expect(tableTop(layout)).toBeCloseTo(42, 3);
    const [between, last] = lineTops(layout);
    expect(between!).toBeCloseTo(42 + TABLE, 3);
    expect(last!).toBeCloseTo(42 + TABLE + LINE, 3);
  });

  test('a header row moves with its table', () => {
    expectMoved(render(table({ header: true }) + anchor({ y: -300 })), 42);
  });
});

describe('a table that has room beside the picture', () => {
  test('moves into the passage and keeps its top', () => {
    const plain = tablesOf(render(table({ width: 200 }) + paragraph('Anchor')))[0]!;
    const layout = render(table({ width: 200 }) + anchor({ y: -300 }));
    expectMoved(layout, 0);
    expect(tablesOf(layout)[0]!.box.x - plain.box.x).toBeCloseTo(100, 3);
  });

  test('keeps its place when the picture is clear of it', () => {
    const source = table({ width: 200, props: '<w:jc w:val="right"/>' });
    const plain = tablesOf(render(source + paragraph('Anchor')))[0]!;
    const layout = render(source + anchor({ y: -300 }));
    expectMoved(layout, 0);
    expect(tablesOf(layout)[0]!.box.x).toBeCloseTo(plain.box.x, 3);
  });
});

describe('a picture that does not reach back', () => {
  test.each([
    ['at its paragraph', anchor({ y: 0 })],
    ['without text wrapping', anchor({ y: -300, wrap: 'none' })],
    ['absent', paragraph('Anchor')],
  ])('%s leaves the table in place', (_name, last) => {
    expectMoved(render(table() + last), 0);
  });
});

test.each([14, 15])('a page or margin position moves the table in mode %d', (mode) => {
  expectMoved(render(table() + anchor({ y: 0, frame: 'margin' }), mode), 42);
  expectMoved(render(table() + anchor({ y: 72, frame: 'page' }), mode), 42);
});

// Mode 14 places the picture above the top margin when its offset says so.
test.each([
  ['above the table', -460, 0],
  ['over the first row', -300, 25.5],
  ['inside the first row', -280, 45.5],
  ['over a later row only', -230, 0],
])('in mode 14, a picture %s', (_name, y, moved) => {
  expectMoved(render(table() + anchor({ y }), 14), moved);
});

/** `text` typed at the start of the body paragraph `index`. */
function typed(source: OoxmlPart, index: number, text: string): OoxmlPart {
  const body = source.root.children.find((node) => node.kind === 'body')!;
  if (!('children' in body)) throw new Error('Missing body');
  const target = body.children.filter((node) => node.kind === 'paragraph')[index]!;
  const edit = applyTreeOp(source, {
    op: 'insertText',
    paragraphId: target.id,
    offset: 0,
    text,
  });
  if (!edit.ok) throw new Error(edit.reason);
  return edit.part;
}

/** Lays `versions` out in one session; each result equals a fresh layout. */
function expectWarmEqualsCold(versions: readonly OoxmlPart[], mode = 15) {
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache<readonly PendingLine[]>();
  return versions.map((source, revision) => {
    const cold = layOut(source, mode);
    const warm = layoutSemanticDocument(source, revision + 1, {
      ...optionsFor(source, mode),
      session,
      cache,
    });
    expect(warm.pages).toEqual(cold.pages);
    return warm;
  });
}

describe('an edited document', () => {
  test.each([14, 15])('settles as a fresh layout does in mode %d', (mode) => {
    const source = part(
      paragraph('Lead') +
        table() +
        paragraph('Between') +
        anchor({ y: -290 }) +
        paragraph('After') +
        paragraph('Tail')
    );
    const long = 'more words '.repeat(12);
    const after = typed(source, 3, long);
    const between = typed(after, 1, long);
    const lead = typed(between, 0, long);
    expectWarmEqualsCold([source, source, after, between, lead, source], mode);
  });

  test('keeps the picture in place when text after the table changes', () => {
    const source = part(table() + paragraph('Between') + anchor({ y: -300 }) + paragraph('After'));
    const layouts = expectWarmEqualsCold([
      source,
      typed(source, 0, 'More '),
      typed(source, 2, 'More '),
    ]);
    for (const layout of layouts) {
      expect(tableTop(layout)).toBeCloseTo(42, 3);
      expectPictures(layout, [0]);
    }
  });
});

/** `source` with each drawing replaced by what `edit` returns; every other node keeps its id. */
function withDrawings(
  source: OoxmlPart,
  edit: (drawing: OoxmlNode) => OoxmlNode | null
): OoxmlPart {
  const visit = (node: OoxmlNode): OoxmlNode | null => {
    if (node.kind === 'drawing') return edit(node);
    if (!('children' in node)) return node;
    const children = node.children.flatMap((child) => visit(child) ?? []);
    return children.length === node.children.length &&
      children.every((child, index) => child === node.children[index])
      ? node
      : ({ ...node, children } as OoxmlNode);
  };
  return { ...source, root: visit(source.root) as OoxmlPart['root'] };
}

// The table stands before the edit, so the layout must not resume after it: its pages were laid
// out under a wrap band that the edit took away or changed.
describe('an edit of the picture alone', () => {
  const body = (...pictures: PictureOptions[]) =>
    part(table() + paragraph('Between') + anchor(...pictures) + paragraph('After'));
  /** `source` without its first picture. */
  const withoutFirst = (source: OoxmlPart) => {
    let seen = 0;
    return withDrawings(source, (drawing) => (seen++ === 0 ? null : drawing));
  };

  test.each([14, 15])('its deletion returns the table in mode %d', (mode) => {
    const source = body({ y: -300 });
    const layouts = expectWarmEqualsCold([source, withoutFirst(source), source], mode);
    expect(tableTop(layouts[0]!)).toBeGreaterThan(0);
    expect(tableTop(layouts[1]!)).toBeCloseTo(0, 3);
    expectPictures(layouts[1]!, []);
    expect(tableTop(layouts[2]!)).toBeCloseTo(tableTop(layouts[0]!), 3);
  });

  test.each(['none', 'square'] as const)(
    'its deletion returns the table when a picture with wrap %s stays',
    (wrap) => {
      const source = body({ y: -300 }, { id: 2, x: 300, y: 0, wrap });
      const layouts = expectWarmEqualsCold([source, withoutFirst(source), source]);
      expect(tableTop(layouts[0]!)).toBeCloseTo(42, 3);
      expect(tableTop(layouts[1]!)).toBeCloseTo(0, 3);
      expect(tableTop(layouts[2]!)).toBeCloseTo(42, 3);
    }
  );

  // The picture keeps its place, and only the band beside it changes.
  test.each<[string, Partial<PictureOptions>, Partial<PictureOptions>, number, number]>([
    ['a wrap that starts', { wrap: 'none' }, {}, 0, 47.5],
    ['a wrap that ends', {}, { wrap: 'none' }, 47.5, 0],
    ['a larger distance below', {}, { below: 5 }, 47.5, 52.5],
    ['a smaller distance below', { below: 5 }, {}, 52.5, 47.5],
  ])('%s moves the table', (_name, before, after, from, to) => {
    const source = body({ y: -290, ...before });
    const changed: OoxmlNode[] = [];
    withDrawings(body({ y: -290, ...after }), (drawing) => {
      changed.push(drawing);
      return drawing;
    });
    const edited = withDrawings(source, () => changed[0]!);
    const layouts = expectWarmEqualsCold([source, edited, source]);
    for (const [index, top] of [from, to, from].entries()) {
      expect(tableTop(layouts[index]!)).toBeCloseTo(top, 3);
      expectPictures(layouts[index]!, [5.5]);
    }
  });

  test('a deletion after typing returns the table', () => {
    const source = body({ y: -300 });
    const edited = typed(source, 2, 'More ');
    const layouts = expectWarmEqualsCold([source, edited, withoutFirst(edited)]);
    expect(tableTop(layouts[2]!)).toBeCloseTo(0, 3);
  });
});

// The table move takes the anchor along. Once the anchor has to leave the page, its picture goes
// too, and nothing holds the table down there.
test('a move that would send the picture to the next page does not happen', () => {
  const fits = part(
    table({ rows: 16 }) +
      paragraph('Filler', { height: 72 }) +
      paragraph('Grow') +
      anchor({ y: -640 })
  );
  const tooLong = typed(fits, 1, 'more words '.repeat(9));
  const [first, second, third] = expectWarmEqualsCold([fits, tooLong, fits]);
  for (const layout of [first!, third!]) {
    expect(layout.pages).toHaveLength(1);
    expect(tableTop(layout)).toBeCloseTo(42, 3);
    expectPictures(layout, [0]);
  }
  expect(second!.pages).toHaveLength(1);
  expect(tableTop(second!)).toBeCloseTo(0, 3);
  expectPictures(second!, [0]);
});

test('a table that cannot end on the page below the picture keeps its place', () => {
  const layout = render(table({ rows: 20 }) + anchor({ y: -640 }));
  expect(tablesOf(layout)).toHaveLength(1);
  expect(tableTop(layout)).toBeCloseTo(0, 3);
});
