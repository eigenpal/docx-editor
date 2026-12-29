// Before compatibility mode 15, the last line of a paragraph and its space after (`w:spacing`,
// CT_Spacing, ECMA-376 Part 1, 17.3.1.33) must both clear a drawing (`wp:anchor`, CT_Anchor,
// 20.4.2.3) of an earlier paragraph that leaves no passage: `wp:wrapSquare` (CT_WrapSquare,
// 20.4.2.17) over the full column, or `wp:wrapTopAndBottom` (CT_WrapTopBottom, 20.4.2.20). A
// line above the drawing whose space after reaches into it moves below. Mode 15 tests the line.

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
const SQUARE = '<wp:wrapSquare wrapText="bothSides"/>';
const BANDS = '<wp:wrapTopAndBottom/>';
const NONE = '<wp:wrapNone/>';

interface Picture {
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly wrap?: string;
  readonly frame?: 'paragraph' | 'page';
}

/** By default a picture over the full 468pt column, 31.05pt below its paragraph. */
const picture = ({
  x = -1,
  y = 31.05,
  width = 469,
  height = 87.6,
  wrap = SQUARE,
  frame = 'paragraph',
}: Picture = {}) =>
  '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
  'behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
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
const LINE = 11.5;
const AFTER = 5.65;
/** A paragraph of exact 11.5pt lines with its spacing, in points. */
const paragraph = (content: string, { before = 0, after = AFTER, extra = '' } = {}) =>
  `<w:p><w:pPr><w:spacing w:before="${before * 20}" w:after="${after * 20}" ` +
  `w:line="${LINE * 20}" w:lineRule="exact"/>${extra}</w:pPr>${content}</w:p>`;

const documentPart = (body: string) =>
  load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" ` +
      `xmlns:pic="${PIC}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
  );

function lay(part: OoxmlPart, { mode = 14, revision = 1, height = 792 } = {}, warm?: object) {
  return layoutSemanticDocument(part, revision, {
    compatibilityMode: mode,
    producer: 'fixed',
    measurer: createFixedMeasurer(6, 10),
    inlineDrawingLayout: layoutContext(part),
    // The text area is 468pt wide.
    geometry: { width: 612, height, margin: { top: 72, bottom: 72, left: 72, right: 72 } },
    ...(warm ?? {}),
  }).pages;
}

/** The line tops of each body paragraph of a one-page document, and its pictures. */
function place(body: string, mode = 14) {
  const pages = lay(documentPart(body), { mode });
  expect(pages).toHaveLength(1);
  return {
    lines: paragraphFragmentsOf(pages[0]!).map((fragment) =>
      fragment.lines.map(({ box }) => box.y)
    ),
    pictures: [...(pages[0]!.anchoredDrawings ?? [])].sort((a, b) => a.y - b.y),
  };
}

/** The tops of the first lines of the tested paragraph and of the one after it. */
function tops(first: Picture, content = run('Label'), spacing = {}, mode = 14) {
  const { lines } = place(
    paragraph(picture(first)) + paragraph(content, spacing) + paragraph(run('Next')),
    mode
  );
  return { tested: lines[1]![0]!, next: lines[2]![0]! };
}

const START = LINE + AFTER;
const BOTTOM = 31.05 + 87.6;

describe('the space after a last line above a full-width picture', () => {
  for (const mode of [12, 14])
    for (const [wrapName, wrap] of [
      ['square', SQUARE],
      ['top-and-bottom', BANDS],
    ] as const)
      for (const [name, content] of [
        ['a blank paragraph', ''],
        ['text', run('Label')],
      ] as const)
        test(`moves ${name} below ${wrapName} wrapping in mode ${mode}`, () => {
          const { tested, next } = tops({ wrap }, content, { before: AFTER }, mode);
          expect(tested).toBeCloseTo(118.65, 3);
          expect(next).toBeCloseTo(135.8, 3);
        });

  for (const wrap of [SQUARE, BANDS])
    test(`mode 15 tests the line alone with ${wrap}`, () => {
      const { tested, next } = tops({ wrap }, run('Label'), {}, 15);
      expect(tested).toBeCloseTo(START, 3);
      expect(next).toBeCloseTo(BOTTOM, 3);
    });

  for (const [y, moves] of [
    [29, true],
    [31.05, true],
    [33, true],
    [34, true],
    [34.2, true],
    [34.3, false],
    [35, false],
  ] as const)
    test(`${moves ? 'moves' : 'stays'} with a picture at ${y}pt`, () => {
      for (const wrap of [SQUARE, BANDS])
        expect(tops({ y, wrap }).tested).toBeCloseTo(moves ? y + 87.6 : START, 3);
    });

  test('the next paragraph follows the space after of the moved line', () => {
    const modern = tops({}, '', { after: 8 }, 15);
    const legacy = tops({}, '', { after: 8 });
    expect(legacy.next - modern.next).toBeCloseTo(19.5, 3);
  });

  test('stays when a smaller space after ends above the picture', () => {
    expect(tops({}, '', { after: 2 })).toEqual(tops({}, '', { after: 2 }, 15));
  });

  test('stays when contextual spacing removes the space after', () => {
    // `w:contextualSpacing` (CT_OnOff, 17.3.1.9) between paragraphs of one style.
    const extra = '<w:contextualSpacing/>';
    const body =
      paragraph(picture()) + paragraph(run('Label'), { extra }) + paragraph(run('Next'), { extra });
    expect(place(body).lines[1]![0]).toBeCloseTo(START, 3);
  });

  test('keeps the space before once below the picture', () => {
    // The 10pt before the line replaces the 5.65pt after the first paragraph, so the line stands
    // at 21.5pt. Only the 4.35pt difference belongs to the tested paragraph.
    for (const wrap of [SQUARE, BANDS]) {
      const { tested, next } = tops({ y: 34, wrap }, run('Label'), { before: 10 });
      const covered = tops({ y: 30, wrap }, run('Label'), { before: 10 });
      expect(tested - (34 + 87.6)).toBeCloseTo(10 - AFTER, 3);
      expect(covered.tested - (30 + 87.6)).toBeCloseTo(10 - AFTER, 3);
      expect(next).toBeCloseTo(tested + START, 3);
    }
  });

  test('moves only the last line of a longer paragraph', () => {
    // 78 characters of 6pt fill a line. The second line ends at 40.15pt.
    const words = run(Array.from({ length: 20 }, () => 'words').join(' '));
    const body = (y: number) => paragraph(picture({ y })) + paragraph(words) + paragraph(run('N'));
    const { lines } = place(body(42));
    expect(lines[1]![0]).toBeCloseTo(START, 3);
    expect(lines[1]![1]).toBeCloseTo(42 + 87.6, 3);
    expect(lines[2]![0]).toBeCloseTo(42 + 87.6 + START, 3);
  });

  test('clears a second picture that the space after reaches below the first', () => {
    const second = { y: BOTTOM + 14, height: 20 };
    const body =
      paragraph(picture() + picture(second)) + paragraph(run('Label')) + paragraph(run('Next'));
    expect(place(body).lines[1]![0]).toBeCloseTo(BOTTOM + 34, 3);
  });
});

describe('a last line that keeps its place', () => {
  for (const [name, first] of [
    ['a narrower square', { width: 351 }],
    ['a square on one side of the text', { wrap: '<wp:wrapSquare wrapText="left"/>' }],
    ['a picture with no wrapping', { wrap: NONE }],
  ] as const)
    test(`above ${name}`, () => {
      expect(tops(first).tested).toBeCloseTo(START, 3);
    });

  test('above a picture of its own or of a later paragraph', () => {
    const own = place(paragraph(picture({ y: 14 }) + run('Label')) + paragraph(run('Next')));
    expect(own.lines[0]![0]).toBeCloseTo(0, 3);
    const later = picture({ frame: 'page', y: 72 + 31.05 });
    const { lines } = place(
      paragraph(run('First')) + paragraph(run('Label')) + paragraph(later + run('Next'))
    );
    expect(lines[1]![0]).toBeCloseTo(START, 3);
  });

  test('when a narrower picture stands where the line would land', () => {
    const beside = { x: 0, y: BOTTOM, width: 200, height: 40 };
    const body =
      paragraph(picture() + picture(beside)) + paragraph(run('Label')) + paragraph(run('Next'));
    expect(place(body).lines[1]![0]).toBeCloseTo(START, 3);
  });
});

describe('a paragraph with its own picture', () => {
  const own = picture({ x: 0, y: 150, width: 210, height: 8, wrap: NONE });

  test('its mark moves and the picture without wrapping stays', () => {
    const body = (content: string) =>
      paragraph(picture()) + paragraph(content) + paragraph(run('Next'));
    const { lines, pictures } = place(body(own));
    expect(lines[1]![0]).toBeCloseTo(BOTTOM, 3);
    expect(lines[2]![0]).toBeCloseTo(BOTTOM + START, 3);
    expect(pictures[1]!.y).toBeCloseTo(START + 150, 3);
    expect(place(body(own), 15).lines[1]![0]).toBeCloseTo(START, 3);
  });

  for (const [name, content] of [
    ['a mark with a wrapping picture', picture({ x: 0, y: 150, width: 210, height: 8 })],
    ['a text line with a picture', run('Label') + own],
  ] as const)
    test(`${name} stays`, () => {
      const body = paragraph(picture()) + paragraph(content) + paragraph(run('Next'));
      expect(place(body).lines[1]![0]).toBeCloseTo(START, 3);
    });
});

for (const [name, content] of [
  ['blank paragraph', ''],
  ['text line', run('Label')],
] as const)
  test(`a ${name} that starts and stops moving lays out as a fresh document`, () => {
    const body = paragraph(picture()) + paragraph(content) + paragraph(run('Next'));
    const store = new TreeDocumentStore(documentPart(body));
    const warm = { session: createLayoutSession(), cache: createSessionBreakCache<never>('local') };
    const first = lay(store.part, {}, warm);
    const paragraphId = paragraphFragmentsOf(first[0]!)[1]!.paragraphId;
    let revision = 1;
    for (const [after, top] of [
      [2, START],
      [8, BOTTOM],
      [0, START],
      [5.65, BOTTOM],
    ] as const) {
      const attributes = { after: String(after * 20), line: String(LINE * 20), lineRule: 'exact' };
      const applied = store.transact((tx) =>
        tx.apply({
          op: 'setParagraphProperties',
          paragraphId,
          properties: [{ localName: 'spacing', attributes }],
        })
      );
      expect(applied.ok).toBe(true);
      revision += 1;
      const pages = lay(store.part, { revision }, warm);
      expect(pages).toEqual(lay(structuredClone(store.part), { revision }));
      expect(paragraphFragmentsOf(pages[0]!)[1]!.lines[0]!.box.y).toBeCloseTo(top, 3);
    }
  });

test('a moved line that does not fit starts the next page', () => {
  // The text area is 125pt high. The moved line would end at 130.15pt.
  const body = paragraph(picture()) + paragraph(run('Label')) + paragraph(run('Next'));
  const pages = lay(documentPart(body), { height: 144 + 125 });
  expect(pages.map((page) => paragraphFragmentsOf(page).length)).toEqual([1, 2]);
  expect(paragraphFragmentsOf(pages[1]!)[0]!.lines[0]!.box.y).toBeCloseTo(0, 3);
});
