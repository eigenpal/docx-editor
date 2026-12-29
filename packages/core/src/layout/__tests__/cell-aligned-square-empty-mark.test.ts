// A table cell whose paragraph holds only a square-wrapped shape that `wp:align` places.
//
// ECMA-376 Part 1: a `w:tc` (CT_Tc, §17.4.65) lays out a `wp:anchor` (CT_Anchor, §20.4.2.3) with
// `wp:wrapSquare` (CT_WrapSquare, §20.4.2.17). `wp:positionV` (CT_PosV, §20.4.2.11) aligns the
// shape (ST_AlignV, §20.4.3.2) to its line, paragraph, or margin (ST_RelFromV, §20.4.3.5). The
// row height (CT_Height, §17.4.80) is not known at that time, so the shape starts at the top of
// its frame. A paragraph mark with less than 18 pt on both sides moves below the shape, and an
// automatic or minimum-height row grows. Part 4 gives the legacy shape: `v:oval` (CT_Oval,
// §19.1.2.13) with `w10:wrap` (CT_Wrap, §19.3.2.6).

import { describe, expect, test } from 'bun:test';
import { createParagraphLayoutCache } from '../index.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { BlockFragmentRecord } from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const NAMESPACES = [
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"',
  'xmlns:v="urn:schemas-microsoft-com:vml"',
  'xmlns:w10="urn:schemas-microsoft-com:office:word"',
].join(' ');
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const EMU = 12_700;
const measurer = createFixedMeasurer(5, 11.5);
/** The height of one half-spaced line in the fixed measurer. */
const LINE = 5.23;
/** First cell widths in points. With 5.4 pt side margins, the cells leave 39.6 to 149.2 pt. */
const WIDTHS = [50.4, 68, 86, 160, 50.4];
const SHAPE_WIDTH = 29;

interface Case {
  readonly format?: 'drawing' | 'legacy';
  readonly height?: number;
  readonly frame?: 'line' | 'paragraph' | 'margin';
  /** `wp:align`, or a `wp:posOffset` in points. */
  readonly vertical?: string | number;
  readonly wrap?: 'wrapSquare' | 'wrapNone';
  /** Extra legacy shape style, and an outline in points. */
  readonly style?: string;
  readonly outline?: number;
  /** `w:trHeight` in points, or null for an automatic row. */
  readonly rowHeight?: number | null;
  readonly rule?: 'atLeast' | 'exact';
  readonly cellAlign?: 'center' | 'bottom';
  readonly mode?: number;
  readonly indentRight?: number;
  readonly text?: string;
  readonly above?: string;
}

const run = (text: string) => (text ? `<w:r><w:t>${text}</w:t></w:r>` : '');
const paragraph = (inner: string, properties = '') =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="120" w:lineRule="auto"/>${properties}</w:pPr>${inner}</w:p>`;

function shape(options: Case): string {
  const { height = 15, frame = 'line', vertical = 'bottom', wrap = 'wrapSquare' } = options;
  if (options.format === 'legacy') {
    return (
      '<w:r><w:pict><v:oval style="position:absolute;margin-left:0;margin-top:0;' +
      `width:${SHAPE_WIDTH}pt;height:${height}pt;z-index:1;mso-position-horizontal:center;` +
      `mso-position-horizontal-relative:margin;mso-position-vertical:${vertical};` +
      `mso-position-vertical-relative:${frame};${options.style ?? ''}" ` +
      `${options.outline ? `strokeweight="${options.outline}pt"` : 'stroked="f"'}>` +
      `<w10:wrap type="square" anchorx="margin" anchory="${frame}"/></v:oval></w:pict></w:r>`
    );
  }
  const extent = `cx="${SHAPE_WIDTH * EMU}" cy="${height * EMU}"`;
  const position =
    typeof vertical === 'number'
      ? `<wp:posOffset>${vertical * EMU}</wp:posOffset>`
      : `<wp:align>${vertical}</wp:align>`;
  return (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" ' +
    'locked="0" layoutInCell="1" allowOverlap="1" relativeHeight="1"><wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="margin"><wp:align>center</wp:align></wp:positionH>' +
    `<wp:positionV relativeFrom="${frame}">${position}</wp:positionV><wp:extent ${extent}/>` +
    `<wp:${wrap}${wrap === 'wrapSquare' ? ' wrapText="bothSides"' : ''}/>` +
    '<wp:docPr id="1" name="Shape"/><wp:cNvGraphicFramePr/>' +
    `<a:graphic><a:graphicData uri="${WPS}"><wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/>` +
    `<a:ext ${extent}/></a:xfrm><a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom></wps:spPr>` +
    '<wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
  );
}

/** A two-column, 450 pt table whose first cell holds the shape. */
function table(width: number, options: Case): string {
  const { rowHeight = 14.4, rule = 'atLeast' } = options;
  const [first, second] = [width * 20, 9000 - width * 20];
  const cell = (cellWidth: number, inner: string, properties = '') =>
    `<w:tc><w:tcPr><w:tcW w:w="${cellWidth}" w:type="dxa"/>${properties}</w:tcPr>${inner}</w:tc>`;
  return (
    '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar>' +
    '<w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    `<w:tblGrid><w:gridCol w:w="${first}"/><w:gridCol w:w="${second}"/></w:tblGrid><w:tr>` +
    (rowHeight === null
      ? ''
      : `<w:trPr><w:trHeight w:val="${rowHeight * 20}" w:hRule="${rule}"/></w:trPr>`) +
    cell(
      first!,
      (options.above ? paragraph(run(options.above)) : '') +
        paragraph(
          shape(options) + run(options.text ?? ''),
          options.indentRight ? `<w:ind w:right="${options.indentRight}"/>` : ''
        ),
      options.cellAlign ? `<w:vAlign w:val="${options.cellAlign}"/>` : ''
    ) +
    cell(second!, paragraph(run('Label'))) +
    '</w:tr></w:tbl>'
  );
}

const pt = (value: number) => Math.round(value * 100) / 100;

/** The height of each first row, and the top of its anchor line in the row. */
function rowsOf(fragments: readonly BlockFragmentRecord[]) {
  return fragments.flatMap((fragment) => {
    if (fragment.kind !== 'table') return [];
    const row = fragment.rows[0]!;
    const block = row.cells[0]!.blocks.at(-1)!;
    if (block.kind !== 'paragraph') throw new Error('expected a cell paragraph');
    return [
      { y: row.box.y, height: pt(row.box.height), mark: pt(block.lines[0]!.box.y - row.box.y) },
    ];
  });
}

function layDocument(
  options: Case,
  cache?: NonNullable<Parameters<typeof layoutSemanticDocument>[2]['cache']>
) {
  const body = WIDTHS.map((width) => table(width, options) + '<w:p/>').join('');
  const part = load(`<w:document ${NAMESPACES}><w:body>${body}</w:body></w:document>`);
  const layout = layoutSemanticDocument(part, 1, {
    measurer,
    inlineDrawingLayout: layoutContext(part),
    compatibilityMode: 'mode' in options ? options.mode : 15,
    ...(cache ? { cache } : {}),
  });
  const page = layout.pages[0]!;
  const rows = rowsOf(page.fragments);
  return {
    heights: rows.map((row) => row.height),
    marks: rows.map((row) => row.mark),
    drawings: (page.anchoredDrawings ?? []).map((drawing, index) => pt(drawing.y - rows[index]!.y)),
  };
}

const BLOCKED = pt(15 + LINE);
/** The third and fourth cells leave a passage beside the shape. */
const DRAWING_ROWS = [BLOCKED, BLOCKED, 15, 15, BLOCKED];
/** A legacy shape keeps 9 pt beside it, so the third cell has no passage either. */
const LEGACY_ROWS = [BLOCKED, BLOCKED, BLOCKED, 15, BLOCKED];

describe('an empty cell paragraph with an aligned square shape', () => {
  test.each<[string, Case]>([
    ['the line bottom', {}],
    ['the line top', { vertical: 'top' }],
    ['the line center', { vertical: 'center' }],
    ['the paragraph bottom', { frame: 'paragraph' }],
    ['the margin bottom', { frame: 'margin' }],
    ['compatibility mode 12', { mode: 12 }],
    ['no compatibility mode', { mode: undefined }],
    ['an automatic row height', { rowHeight: null }],
  ])('moves the mark below the shape and grows the row: %s', (_name, options) => {
    const { heights, marks, drawings } = layDocument(options);
    expect(heights).toEqual(DRAWING_ROWS);
    expect(marks).toEqual([15, 15, 0, 0, 15]);
    // The shape does not follow the mark that it moves.
    expect(drawings).toEqual([0, 0, 0, 0, 0]);
  });

  test.each(['center', 'bottom'] as const)(
    'keeps the row heights with w:vAlign %s',
    (cellAlign) => {
      expect(layDocument({ cellAlign }).heights).toEqual(DRAWING_ROWS);
    }
  );

  test('a taller shape adds its own height', () => {
    const blocked = pt(34 + LINE);
    expect(layDocument({ height: 34 }).heights).toEqual([blocked, blocked, 34, 34, blocked]);
  });

  test('a larger minimum height stays', () => {
    expect(layDocument({ rowHeight: 36 }).heights).toEqual([36, 36, 36, 36, 36]);
  });

  test('a cached second layout agrees with the first', () => {
    const cache: NonNullable<Parameters<typeof layDocument>[1]> = createParagraphLayoutCache();
    const first = layDocument({ frame: 'margin' }, cache);
    expect(layDocument({ frame: 'margin' }, cache)).toEqual(first);
    expect(layDocument({ frame: 'margin' })).toEqual(first);
  });
});

describe('an empty cell paragraph with an aligned legacy shape', () => {
  test.each(['line', 'margin'] as const)('keeps the default side distance: %s', (frame) => {
    const { heights, drawings } = layDocument({ format: 'legacy', frame });
    expect(heights).toEqual(LEGACY_ROWS);
    expect(drawings).toEqual([0, 0, 0, 0, 0]);
  });

  test('uses the side distance that the style names', () => {
    const style = 'mso-wrap-distance-left:0;mso-wrap-distance-right:0';
    expect(layDocument({ format: 'legacy', style }).heights).toEqual(DRAWING_ROWS);
  });

  test('an outline does not lower the mark', () => {
    const options: Case = {
      format: 'legacy',
      frame: 'margin',
      outline: 1,
      mode: undefined,
      rowHeight: 17.3,
      indentRight: -86,
      cellAlign: 'bottom',
    };
    expect(layDocument(options).heights).toEqual([BLOCKED, BLOCKED, BLOCKED, 17.3, BLOCKED]);
  });
});

describe('cell content that keeps its layout', () => {
  test.each(['line', 'margin'] as const)('an exact row keeps its height: %s', (frame) => {
    const { heights, drawings } = layDocument({ rule: 'exact', frame });
    expect(heights).toEqual([14.4, 14.4, 14.4, 14.4, 14.4]);
    expect(drawings).toEqual([0, 0, 0, 0, 0]);
  });

  test('a shape without wrapping does not move the mark', () => {
    const { heights, marks } = layDocument({ wrap: 'wrapNone' });
    expect(heights).toEqual([14.4, 14.4, 14.4, 14.4, 14.4]);
    expect(marks).toEqual([0, 0, 0, 0, 0]);
  });

  test('an explicit paragraph offset gives the same rows', () => {
    const { heights, drawings } = layDocument({ frame: 'paragraph', vertical: 0 });
    expect(heights).toEqual(DRAWING_ROWS);
    expect(drawings).toEqual([0, 0, 0, 0, 0]);
  });

  test('text wraps beside the shape or moves below it', () => {
    const { heights, marks } = layDocument({ frame: 'margin', text: 'A' });
    expect(heights).toEqual(DRAWING_ROWS);
    expect(marks).toEqual([15, 15, 0, 0, 15]);
  });

  test.each(['line', 'margin'] as const)('a header cell keeps its empty mark: %s', (frame) => {
    const part = load(
      `<w:hdr ${NAMESPACES}>${table(50.4, { frame })}<w:p/></w:hdr>`,
      '/word/header1.xml'
    );
    const story = layoutHeaderFooterStory(
      part,
      468,
      measurer,
      part.name,
      undefined,
      undefined,
      undefined,
      128,
      undefined,
      undefined,
      layoutContext(part, part.name)
    );
    expect(story.anchoredDrawings).toHaveLength(1);
    expect(rowsOf(story.fragments)[0]!.mark).toBe(0);
  });
});

describe('an aligned square shape after an earlier cell paragraph', () => {
  test('a line-aligned shape starts at its own line', () => {
    const { heights, marks, drawings } = layDocument({ above: 'A', height: 34 });
    const top = drawings[0]!;
    expect(drawings).toEqual([top, top, top, top, top]);
    expect(marks).toEqual([pt(top + 34), pt(top + 34), top, top, pt(top + 34)]);
    expect(heights[0]).toBeCloseTo(top + 34 + LINE, 1);
    expect(heights[3]).toBe(pt(top + 34));
  });
});
