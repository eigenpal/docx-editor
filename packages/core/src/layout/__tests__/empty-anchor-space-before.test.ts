// A paragraph can hold only an anchored drawing (`wp:anchor`, CT_Anchor, ECMA-376 Part 1,
// 20.4.2.3) with square wrapping (`wp:wrapSquare`, CT_WrapSquare, 20.4.2.17). When the drawing
// leaves no passage for the paragraph mark, the mark moves below the drawing and keeps the space
// before its paragraph (`w:spacing`, CT_Spacing, 17.3.1.33), applied once. The drawing keeps the
// place that its `wp:positionV` (CT_PosV, 20.4.2.11) gives it, also when a drawing of an earlier
// paragraph moves the mark. When more than one drawing blocks the mark, the space applies once,
// below the last one.

import { describe, expect, test } from 'bun:test';
import { TreeDocumentStore, type OoxmlPart } from '../../store/index.ts';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { createSessionBreakCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf } from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU = 12_700;
const SQUARE = '<wp:wrapSquare wrapText="bothSides"/>';
/** The column is as wide as the page, which has no margins. */
const COLUMN = 240;

interface Picture {
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly frame?: 'paragraph' | 'page';
  readonly wrap?: string;
}

/** A picture at the column's left edge. Positions and sizes are in points. */
const picture = ({
  y = 10,
  width = COLUMN,
  height = 100,
  frame = 'paragraph',
  wrap = SQUARE,
}: Picture = {}) =>
  '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
  'behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
  '<wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
  `<wp:positionV relativeFrom="${frame}"><wp:posOffset>${y * EMU}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="${width * EMU}" cy="${height * EMU}"/>${wrap}` +
  `<wp:docPr id="1" name="picture"/><a:graphic><a:graphicData uri="${PIC}"><pic:pic>` +
  '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  `<pic:spPr><a:xfrm><a:ext cx="${width * EMU}" cy="${height * EMU}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor>' +
  '</w:drawing></w:r>';

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
/** A paragraph with its space before and after in twentieths of a point. */
const paragraph = (content: string, before = 0, after = 0) =>
  `<w:p><w:pPr><w:spacing w:before="${before}" w:after="${after}"/></w:pPr>${content}</w:p>`;
const lead = (after = 0) => paragraph(run('Lead'), 0, after);
const next = paragraph(run('Next'));

const documentPart = (body: string) =>
  load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" ` +
      `xmlns:pic="${PIC}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
  );

function lay(
  part: OoxmlPart,
  revision = 1,
  height = 600,
  warm?: {
    session: ReturnType<typeof createLayoutSession>;
    cache: ReturnType<typeof createSessionBreakCache<never>>;
  }
) {
  return layoutSemanticDocument(part, revision, {
    compatibilityMode: 15,
    producer: 'fixed',
    // Each line of 11pt text is 14pt high.
    measurer: createFixedMeasurer(6, 14),
    styleCascade: elevenPointDefaults(),
    inlineDrawingLayout: layoutContext(part),
    geometry: { width: COLUMN, height, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    ...(warm ?? {}),
  }).pages;
}

/** The tops of the pictures, without float noise. */
const tops = (pictures: readonly { readonly top: number }[]) =>
  pictures.map(({ top }) => Math.round(top * 1000) / 1000);

/** The first line of each paragraph and each picture, from the top of a one-page document. */
function place(body: string) {
  const pages = lay(documentPart(body));
  expect(pages).toHaveLength(1);
  const lines = paragraphFragmentsOf(pages[0]!).map((fragment) => fragment.lines[0]!.box);
  const pictures = [...(pages[0]!.anchoredDrawings ?? [])]
    .sort((a, b) => a.y - b.y)
    .map((drawing) => ({ top: drawing.y, bottom: drawing.y + drawing.height }));
  return { lines, pictures };
}

/** The gap from the picture to the mark, and the picture's top, after a lead paragraph. */
function gap(before: number, previousAfter = 0, own: Picture = {}, content = '') {
  const { lines, pictures } = place(
    lead(previousAfter) + paragraph(picture(own) + content, before) + next
  );
  expect(pictures).toHaveLength(1);
  // The next paragraph starts at the end of the moved line.
  expect(lines[2]!.y).toBeCloseTo(lines[1]!.y + lines[1]!.height, 3);
  return { gap: lines[1]!.y - pictures[0]!.bottom, top: pictures[0]!.top };
}

describe('the mark of a paragraph that holds only a full-width square picture', () => {
  for (const [before, points] of [
    [0, 0],
    [60, 3],
    [120, 6],
  ] as const) {
    test(`keeps ${points}pt of space before below the picture`, () => {
      const placed = gap(before);
      expect(placed.gap).toBeCloseTo(points, 3);
      // The picture's offset counts from above the space before.
      expect(placed.top).toBeCloseTo(24, 3);
    });
  }

  for (const [after, before, points] of [
    [60, 60, 0],
    [120, 60, 0],
    [120, 180, 3],
  ] as const) {
    test(`collapses ${before} before with ${after} after the previous paragraph`, () => {
      const placed = gap(before, after);
      expect(placed.gap).toBeCloseTo(points, 3);
      expect(placed.top).toBeCloseTo(gap(0, after).top, 3);
    });
  }

  test('lands where the text of the paragraph lands', () => {
    for (const [before, after] of [
      [60, 0],
      [120, 0],
      [120, 60],
    ] as const) {
      const mark = gap(before, after);
      const text = gap(before, after, {}, run('Text'));
      expect(mark.gap).toBeCloseTo(text.gap, 3);
      expect(mark.top).toBeCloseTo(text.top, 3);
    }
  });

  test('keeps the space below a picture placed from the page', () => {
    const placed = gap(60, 0, { frame: 'page', y: 24 });
    expect(placed.gap).toBeCloseTo(3, 3);
    expect(placed.top).toBeCloseTo(24, 3);
  });

  test('keeps the space once below a top-and-bottom picture', () => {
    const placed = gap(60, 0, { wrap: '<wp:wrapTopAndBottom/>' });
    expect(placed.gap).toBeCloseTo(3, 3);
    expect(placed.top).toBeCloseTo(24, 3);
  });

  test('keeps the space when the paragraph opens the document', () => {
    const { lines, pictures } = place(paragraph(picture(), 60) + next);
    expect(pictures[0]!.top).toBeCloseTo(10, 3);
    expect(lines[0]!.y).toBeCloseTo(pictures[0]!.bottom + 3, 3);
  });
});

describe('a mark that has room', () => {
  // The lead line ends at 14pt, and the mark starts 3pt below it.
  for (const [name, own] of [
    ['beside a narrower picture', { width: COLUMN - 24 }],
    ['above a lower picture', { y: 20 }],
    ['over a picture with no wrapping', { wrap: '<wp:wrapNone/>' }],
  ] as const) {
    test(`stays ${name}`, () => {
      const { lines } = place(lead() + paragraph(picture(own), 60) + next);
      expect(lines[1]!.y).toBeCloseTo(17, 3);
    });
  }

  test('moves when the passage is too narrow', () => {
    expect(gap(60, 0, { width: COLUMN - 16 }).gap).toBeCloseTo(3, 3);
  });
});

describe('more than one picture', () => {
  test('two picture paragraphs in a row each keep their own space', () => {
    const { lines, pictures } = place(
      lead() + paragraph(picture(), 60) + paragraph(picture(), 120) + next
    );
    expect(pictures).toHaveLength(2);
    expect(lines[1]!.y).toBeCloseTo(pictures[0]!.bottom + 3, 3);
    // The second offset counts from the end of the first mark.
    expect(pictures[1]!.top).toBeCloseTo(lines[1]!.y + lines[1]!.height + 10, 3);
    expect(lines[2]!.y).toBeCloseTo(pictures[1]!.bottom + 6, 3);
  });

  // The first picture ends at 124pt, and the mark is 14pt high. `y` places the second picture,
  // which is 20pt high, from the paragraph's top at 14pt.
  for (const [y, before, mark] of [
    // A gap of 14pt holds the mark only without its space.
    [124, 0, 124],
    [124, 60, 161],
    [126, 0, 124],
    [126, 60, 163],
    [126, 120, 166],
    // A gap of 18pt also holds 3pt of space, but not 6pt.
    [128, 0, 124],
    [128, 60, 127],
    [128, 120, 168],
    // A gap of 24pt holds the mark and each space.
    [134, 60, 127],
    [134, 120, 130],
  ] as const) {
    test(`a second picture at ${y}pt and ${before / 20}pt before put the mark at ${mark}pt`, () => {
      const { lines, pictures } = place(
        lead() + paragraph(picture() + picture({ y, height: 20 }), before) + next
      );
      expect(tops(pictures)).toEqual([24, 14 + y]);
      expect(lines[1]!.y).toBeCloseTo(mark, 3);
      // Less than one line stays between a mark in the gap and the second picture, so the next
      // paragraph starts below that picture. Below a mark that is past it, the text continues.
      expect(lines[2]!.y).toBeCloseTo(Math.max(mark + 14, 14 + y + 20), 3);
    });
  }

  test('the space applies once below three pictures that block the mark in turn', () => {
    // Each gap holds the mark, but not the mark and 6pt of space.
    const pictures = [picture(), picture({ y: 126, height: 20 }), picture({ y: 162, height: 20 })];
    const { lines } = place(lead() + paragraph(pictures.join(''), 120) + next);
    expect(lines[1]!.y).toBeCloseTo(196 + 6, 3);
  });
});

describe('a picture of the previous paragraph that covers the mark', () => {
  // The first picture covers 20pt to 60pt. The second paragraph starts at 14pt.
  const covered = (own: Picture, before: number, first: Picture = {}) =>
    paragraph(picture({ y: 20, height: 40, ...first }) + run('Lead')) +
    paragraph(picture({ height: 30, ...own }), before) +
    next;

  const cases: readonly (readonly [name: string, own: Picture, bottom: number])[] = [
    ['inside its band', {}, 60],
    ['from the top of the paragraph', { y: 0 }, 60],
    ['above its band', { y: 5 }, 60],
    ['near its bottom', { y: 14 }, 60],
    ['beside the mark', { width: 80 }, 60],
    ['past its bottom', { y: 30 }, 74],
    ['with top-and-bottom wrapping', { wrap: '<wp:wrapTopAndBottom/>' }, 60],
  ];
  for (const [name, own, bottom] of cases) {
    for (const before of [0, 60, 120]) {
      test(`moves only the mark, with ${before / 20}pt before and a picture ${name}`, () => {
        const { lines, pictures } = place(covered(own, before));
        const ownTop = 14 + (own.y ?? 10);
        expect(tops(pictures)).toEqual([20, ownTop].sort((a, b) => a - b));
        expect(lines[0]!.y).toBeCloseTo(0, 3);
        expect(lines[1]!.y).toBeCloseTo(bottom + before / 20, 3);
        expect(lines[2]!.y).toBeCloseTo(bottom + before / 20 + 14, 3);
      });
    }
  }

  test('moves only the mark when the first picture has top-and-bottom wrapping', () => {
    for (const before of [0, 60, 120]) {
      const { lines, pictures } = place(covered({}, before, { wrap: '<wp:wrapTopAndBottom/>' }));
      expect(tops(pictures)).toEqual([20, 24]);
      expect(lines[1]!.y).toBeCloseTo(60 + before / 20, 3);
    }
  });

  test('takes the picture along when the mark does not fit above the bottom margin', () => {
    const pages = lay(documentPart(covered({}, 0)), 1, 70);
    expect(pages.map((page) => page.anchoredDrawings?.length ?? 0)).toEqual([1, 1]);
    expect(pages[1]!.anchoredDrawings![0]!.y).toBeCloseTo(10, 3);
  });
});

test('the space cannot move the picture to another page', () => {
  // The picture ends at 114pt. The mark fits above 130pt only without its space.
  const body = (before: number) => lead() + paragraph(picture({ height: 90 }), before) + next;
  for (const before of [0, 60]) {
    const pages = lay(documentPart(body(before)), 1, 130);
    expect(pages.map((page) => page.anchoredDrawings?.length ?? 0)).toEqual([1, 0]);
    expect(pages[0]!.anchoredDrawings![0]!.y).toBeCloseTo(24, 3);
    expect(pages.map((page) => paragraphFragmentsOf(page).length)).toEqual([2, 1]);
  }
});

for (const [name, body, bottom] of [
  ['its own picture', lead() + paragraph(picture(), 60) + next, 124],
  [
    'an earlier picture',
    paragraph(picture({ y: 20, height: 40 }) + run('Lead')) +
      paragraph(picture({ height: 30 }), 60) +
      next,
    60,
  ],
] as const) {
  test(`editing the space before below ${name} lays out as a fresh document`, () => {
    const store = new TreeDocumentStore(documentPart(body));
    const warm = { session: createLayoutSession(), cache: createSessionBreakCache<never>('local') };
    const first = lay(store.part, 1, 600, warm);
    const paragraphId = paragraphFragmentsOf(first[0]!)[1]!.paragraphId;
    let revision = 1;
    for (const [before, points] of [
      ['120', 6],
      ['0', 0],
      ['60', 3],
    ] as const) {
      const applied = store.transact((tx) =>
        tx.apply({
          op: 'setParagraphProperties',
          paragraphId,
          properties: [{ localName: 'spacing', attributes: { before, after: '0' } }],
        })
      );
      expect(applied.ok).toBe(true);
      revision += 1;
      const pages = lay(store.part, revision, 600, warm);
      expect(pages).toEqual(lay(structuredClone(store.part), revision));
      expect(paragraphFragmentsOf(pages[0]!)[1]!.lines[0]!.box.y).toBeCloseTo(bottom + points, 3);
    }
  });
}
