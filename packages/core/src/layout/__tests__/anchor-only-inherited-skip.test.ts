// A drawing (`wp:wrapSquare`, CT_WrapSquare, ECMA-376 Part 1, 20.4.2.17) or a floating table
// (`w:tblpPr`, CT_TblPPr, 17.4.57) of an earlier paragraph can leave no passage for the mark of
// a paragraph that holds only a drawing with no wrapping (`wp:wrapNone`, CT_WrapNone,
// 20.4.2.15). The mark moves below the object, as the mark of an empty paragraph does, and keeps
// its line height and space after (`w:spacing`, CT_Spacing, 17.3.1.33). The drawing keeps the
// place that its `wp:positionV` (CT_PosV, 20.4.2.11) gives it. A line that holds text or a tab
// (`w:tab`, CT_Empty, 17.3.3.32) before the drawing moves below the object in the same way.

import { describe, expect, test } from 'bun:test';
import { TreeDocumentStore, type OoxmlPart } from '../../store/index.ts';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { createSessionBreakCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf } from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const emu = (points: number) => Math.round(points * 12_700);
const NONE = '<wp:wrapNone/>';
const SQUARE = '<wp:wrapSquare wrapText="bothSides"/>';
const BANDS = '<wp:wrapTopAndBottom/>';

interface Picture {
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly x?: number;
  readonly wrap?: string;
  readonly frame?: 'paragraph' | 'page';
  readonly behind?: boolean;
}

const picture = ({
  y,
  width,
  height,
  x = 0,
  wrap = NONE,
  frame = 'paragraph',
  behind = false,
}: Picture) =>
  '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
  `behindDoc="${behind ? 1 : 0}" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">` +
  '<wp:simplePos x="0" y="0"/>' +
  `<wp:positionH relativeFrom="column"><wp:posOffset>${emu(x)}</wp:posOffset></wp:positionH>` +
  `<wp:positionV relativeFrom="${frame}"><wp:posOffset>${emu(y)}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="${emu(width)}" cy="${emu(height)}"/>${wrap}` +
  `<wp:docPr id="1" name="picture"/><a:graphic><a:graphicData uri="${PIC}"><pic:pic>` +
  '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  `<pic:spPr><a:xfrm><a:ext cx="${emu(width)}" cy="${emu(height)}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor>' +
  '</w:drawing></w:r>';

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
/** A paragraph with an exact line height and its spacing, in points. */
const paragraph = (content: string, line: number, { before = 0, after = 0 } = {}) =>
  `<w:p><w:pPr><w:spacing w:before="${before * 20}" w:after="${after * 20}" ` +
  `w:line="${Math.round(line * 20)}" w:lineRule="exact"/></w:pPr>${content}</w:p>`;

const documentPart = (body: string) =>
  load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" ` +
      `xmlns:pic="${PIC}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
  );

function lay(
  part: OoxmlPart,
  { mode = 15, revision = 1, height = 792 } = {},
  warm?: {
    session: ReturnType<typeof createLayoutSession>;
    cache: ReturnType<typeof createSessionBreakCache<never>>;
  }
) {
  return layoutSemanticDocument(part, revision, {
    compatibilityMode: mode,
    producer: 'fixed',
    measurer: createFixedMeasurer(6, 12),
    inlineDrawingLayout: layoutContext(part),
    // The text area is 468pt wide.
    geometry: { width: 612, height, margin: { top: 72, bottom: 72, left: 72, right: 72 } },
    ...(warm ?? {}),
  }).pages;
}

/**
 * The first line of each body paragraph of a one-page document, and its pictures from the top
 * down. Pictures behind the text come first in the page record.
 */
function place(body: string, mode = 15) {
  const pages = lay(documentPart(body), { mode });
  expect(pages).toHaveLength(1);
  return {
    lines: pages[0]!.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph' ? [fragment.lines[0]!.box] : []
    ),
    pictures: [...(pages[0]!.anchoredDrawings ?? [])].sort((a, b) => a.y - b.y),
    table: pages[0]!.fragments.find((fragment) => fragment.kind === 'table'),
  };
}

const LEAD = 14;
const FIRST = 13.8;
const MARK = 9.2;
/** The top of the paragraph that holds only the picture with no wrapping. */
const OWN_TOP = LEAD + FIRST;
/** A rectangle over the full column, 17pt below the paragraph after the lead line. */
const block = (options: Partial<Picture> = {}) =>
  picture({ x: -1, y: 17, width: 469, height: 37, wrap: SQUARE, ...options });
const small = (options: Partial<Picture> = {}) =>
  picture({ y: 44, width: 210, height: 8, ...options });
const blocked = (
  first: Partial<Picture> = {},
  own = small(),
  spacing: { before?: number; after?: number } = {}
) =>
  paragraph(run('Lead'), LEAD) +
  paragraph(block(first), FIRST) +
  paragraph(own, MARK, spacing) +
  paragraph(run('Next'), 13);

describe('a mark whose line an earlier picture covers', () => {
  for (const mode of [12, 14, 15]) {
    for (const [name, own, top] of [
      ['a picture', small(), OWN_TOP + 44],
      ['a picture behind the text', small({ behind: true }), OWN_TOP + 44],
      ['a picture placed from the page', small({ frame: 'page', y: 222 }), 150],
      ['two pictures', small() + small({ x: 240 }), OWN_TOP + 44],
    ] as const) {
      test(`moves below it in mode ${mode} and leaves ${name} in place`, () => {
        const { lines, pictures } = place(blocked({}, own), mode);
        // The first picture covers 31pt to 68pt.
        expect(pictures[0]!.y).toBeCloseTo(31, 3);
        for (const drawing of pictures.slice(1)) expect(drawing.y).toBeCloseTo(top, 3);
        expect(lines[1]!.y).toBeCloseTo(LEAD, 3);
        expect(lines[2]!.y).toBeCloseTo(68, 3);
        expect(lines[2]!.height).toBeCloseTo(MARK, 3);
        expect(lines[3]!.y).toBeCloseTo(68 + MARK, 3);
      });
    }
  }

  test('moves below a picture with top-and-bottom wrapping', () => {
    const { lines, pictures } = place(blocked({ wrap: BANDS }));
    expect(lines[2]!.y).toBeCloseTo(68, 3);
    expect(lines[3]!.y).toBeCloseTo(68 + MARK, 3);
    expect(pictures[1]!.y).toBeCloseTo(OWN_TOP + 44, 3);
  });

  test('lands where the mark of an empty paragraph lands, with its spacing once', () => {
    for (const spacing of [{}, { before: 3 }, { after: 8 }, { before: 6, after: 8 }]) {
      const own = place(blocked({}, small(), spacing));
      const empty = place(blocked({}, '', spacing));
      for (const index of [2, 3]) expect(own.lines[index]!.y).toBeCloseTo(empty.lines[index]!.y, 3);
      expect(own.lines[2]!.y).toBeCloseTo(68 + (spacing.before ?? 0), 3);
      expect(own.lines[3]!.y).toBeCloseTo(own.lines[2]!.y + MARK + (spacing.after ?? 0), 3);
      expect(own.pictures[1]!.y).toBeCloseTo(OWN_TOP + 44, 3);
    }
  });

  test('moves when the line overlaps the picture by a quarter point only', () => {
    const { lines, pictures } = place(blocked({ y: 22.75 }));
    expect(lines[2]!.y).toBeCloseTo(LEAD + 22.75 + 37, 3);
    expect(pictures[1]!.y).toBeCloseTo(OWN_TOP + 44, 3);
  });

  for (const [name, first] of [
    ['when it ends at the top of the picture', { y: 23 }],
    ['beside a narrower picture', { width: 256 }],
    ['over a picture with no wrapping', { wrap: NONE }],
  ] as const) {
    test(`stays ${name}`, () => {
      const { lines, pictures } = place(blocked(first));
      expect(lines[2]!.y).toBeCloseTo(OWN_TOP, 3);
      expect(pictures[1]!.y).toBeCloseTo(OWN_TOP + 44, 3);
    });
  }

  test('stays when a later paragraph anchors the picture', () => {
    const later = block({ frame: 'page', y: 72 + 31 });
    const { lines } = place(
      paragraph(run('Lead'), LEAD) +
        paragraph(run('First'), FIRST) +
        paragraph(small(), MARK) +
        paragraph(later + run('Next'), 13)
    );
    expect(lines[2]!.y).toBeCloseTo(OWN_TOP, 3);
  });

  test('a mark that does not fit above the bottom margin takes its picture along', () => {
    // The text area is 75pt high. The mark would end at 77.2pt.
    const pages = lay(documentPart(blocked()), { height: 219 });
    expect(pages.map((page) => page.anchoredDrawings?.length ?? 0)).toEqual([1, 1]);
    expect(pages[1]!.anchoredDrawings![0]!.y).toBeCloseTo(44, 3);
    expect(paragraphFragmentsOf(pages[1]!)[0]!.lines[0]!.box.y).toBeCloseTo(0, 3);
  });
});

describe('a mark whose line an earlier floating table covers', () => {
  /** A table 26.4pt below the top of the text area, and an anchor-only paragraph at 34.41pt. */
  const beside = (own: string, width = 9360) =>
    paragraph(run('Lead'), LEAD) +
    '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" ' +
    'w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="248"/>' +
    `<w:tblW w:type="dxa" w:w="${width}"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid><w:tr>` +
    '<w:trPr><w:trHeight w:hRule="exact" w:val="3660"/></w:trPr>' +
    `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${width}"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>` +
    paragraph(run('Anchor'), 12.4, { after: 8 }) +
    paragraph(own, 12.4, { after: 8 }) +
    paragraph(run('Next'), 13);

  for (const [name, wrap] of [
    ['no wrapping', NONE],
    ['square wrapping', SQUARE],
  ] as const) {
    test(`moves below the table, and a picture with ${name} stays`, () => {
      const own = picture({ y: 189.75, width: 450, height: 0.5, wrap });
      const { lines, pictures, table } = place(beside(own));
      const bottom = table!.box.y + table!.box.height;
      expect(lines[1]!.y).toBeCloseTo(LEAD, 3);
      expect(pictures[0]!.y).toBeCloseTo(LEAD + 20.4 + 189.75, 3);
      expect(lines[2]!.y).toBeCloseTo(bottom, 3);
      expect(lines[3]!.y).toBeCloseTo(bottom + 20.4, 3);
    });
  }

  test('stays beside a table that leaves a passage', () => {
    const { lines } = place(beside(small(), 7200));
    expect(lines[2]!.y).toBeCloseTo(LEAD + 20.4, 3);
  });
});

describe('a line with text before its own drawing, which an earlier picture covers', () => {
  const X1 = run('X1');
  const TAB = '<w:r><w:tab/></w:r>';
  for (const mode of [12, 14, 15]) {
    for (const [name, content] of [
      ['text', X1],
      ['a tab', TAB],
      ['a tab and text', TAB + X1],
    ] as const) {
      test(`${name} moves below it in mode ${mode}, and its own picture stays`, () => {
        const { lines, pictures } = place(blocked({}, content + small()), mode);
        expect(lines[2]!.y).toBeCloseTo(68, 3);
        expect(lines[3]!.y).toBeCloseTo(68 + MARK, 3);
        expect(pictures[1]!.y).toBeCloseTo(OWN_TOP + 44, 3);
      });
    }

    test(`the order of the text and its picture changes nothing in mode ${mode}`, () => {
      const before = place(blocked({}, X1 + small()), mode);
      const after = place(blocked({}, small() + X1), mode);
      expect(before.lines.map((line) => line.y)).toEqual(after.lines.map((line) => line.y));
      expect(before.pictures.map(({ y }) => y)).toEqual(after.pictures.map(({ y }) => y));
    });
  }

  for (const [name, y] of [
    ['higher', 14],
    ['a quarter point over the line', 22.75],
  ] as const) {
    test(`moves below a picture that is ${name}`, () => {
      const { lines, pictures } = place(blocked({ y }, X1 + small()));
      expect(lines[2]!.y).toBeCloseTo(LEAD + y + 37, 3);
      expect(pictures[1]!.y).toBeCloseTo(OWN_TOP + 44, 3);
    });
  }

  for (const [name, first] of [
    ['above a picture that starts at its bottom', { y: 23 }],
    ['beside a narrower picture', { width: 256 }],
    ['over a picture with no wrapping', { wrap: NONE }],
  ] as const) {
    test(`stays ${name}`, () => {
      for (const content of [X1, TAB]) {
        const { lines, pictures } = place(blocked(first, content + small()));
        expect(lines[2]!.y).toBeCloseTo(OWN_TOP, 3);
        expect(pictures[1]!.y).toBeCloseTo(OWN_TOP + 44, 3);
      }
    });
  }

  test('keeps its space before once', () => {
    for (const content of [X1, TAB]) {
      const { lines, pictures } = place(blocked({}, content + small(), { before: 12 }));
      expect(lines[2]!.y).toBeCloseTo(68 + 12, 3);
      expect(lines[3]!.y).toBeCloseTo(68 + 12 + MARK, 3);
      expect(pictures[1]!.y).toBeCloseTo(OWN_TOP + 44, 3);
    }
  });

  test('moves when the gap beside the picture is too narrow for a character', () => {
    for (const content of [X1, TAB]) {
      const { lines } = place(blocked({ width: 466 }, content + small()));
      expect(lines[2]!.y).toBeCloseTo(68, 3);
    }
  });

  test('its own picture alone does not move it', () => {
    const own = small({ y: 0, width: 468, wrap: SQUARE });
    for (const content of [X1, TAB]) {
      const { lines } = place(blocked({ width: 256, wrap: NONE }, content + own));
      expect(lines[2]!.y).toBeCloseTo(OWN_TOP, 3);
    }
  });

  for (const [name, width] of [
    ['narrow', 210],
    ['full-width', 468],
  ] as const) {
    test(`a ${name} own picture with square wrapping gives the same place in either order`, () => {
      const own = small({ wrap: SQUARE, width });
      const before = place(blocked({}, X1 + own));
      const after = place(blocked({}, own + X1));
      expect(before.lines[2]!.y).toBeGreaterThanOrEqual(68 - 0.001);
      expect(before.lines.map((line) => line.y)).toEqual(after.lines.map((line) => line.y));
      expect(before.pictures[1]!.y).toBeCloseTo(OWN_TOP + 44, 3);
    });
  }

  test('every line of a longer paragraph moves, and its picture stays', () => {
    // 78 characters of 6pt fill a line.
    const words = Array.from({ length: 24 }, () => 'words').join(' ');
    const { lines, pictures } = place(blocked({}, run(words) + small()));
    expect(lines[2]!.y).toBeCloseTo(68, 3);
    expect(lines[3]!.y).toBeCloseTo(68 + 2 * MARK, 3);
    expect(pictures[1]!.y).toBeCloseTo(OWN_TOP + 44, 3);
  });

  test('stays when a later paragraph anchors the picture', () => {
    const later = block({ frame: 'page', y: 72 + 31 });
    const { lines } = place(
      paragraph(run('Lead'), LEAD) +
        paragraph(run('First'), FIRST) +
        paragraph(X1 + small(), MARK) +
        paragraph(later + run('Next'), 13)
    );
    expect(lines[2]!.y).toBeCloseTo(OWN_TOP, 3);
  });
});

for (const [name, own] of [
  ['mark', small()],
  ['text line', run('X1') + small()],
  ['line with a tab', '<w:r><w:tab/></w:r>' + small()],
] as const)
  test(`moving the earlier picture above a ${name} lays out as a fresh document`, () => {
    const store = new TreeDocumentStore(documentPart(blocked({}, own)));
    const warm = { session: createLayoutSession(), cache: createSessionBreakCache<never>('local') };
    const first = lay(store.part, {}, warm);
    const lead = paragraphFragmentsOf(first[0]!)[0]!.paragraphId;
    // A taller lead line moves the picture and the paragraphs after it by the same distance.
    let revision = 1;
    for (const line of [20, 14, 26]) {
      const applied = store.transact((tx) =>
        tx.apply({
          op: 'setParagraphProperties',
          paragraphId: lead,
          properties: [
            { localName: 'spacing', attributes: { line: String(line * 20), lineRule: 'exact' } },
          ],
        })
      );
      expect(applied.ok).toBe(true);
      revision += 1;
      const pages = lay(store.part, { revision }, warm);
      expect(pages).toEqual(lay(structuredClone(store.part), { revision }));
      expect(paragraphFragmentsOf(pages[0]!)[2]!.lines[0]!.box.y).toBeCloseTo(line + 54, 3);
    }
  });
