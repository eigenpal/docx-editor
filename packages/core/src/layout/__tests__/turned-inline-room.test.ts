// The room a turned object takes in line with the text (`wp:inline`, CT_Inline, ECMA-376 Part 1,
// 20.4.2.8). An object that turns (`a:xfrm/@rot`, CT_Transform2D, 20.1.7.6) nearer a quarter turn
// takes its turned box in compatibility modes 11, 14, and 15 and later (`w:compatSetting`,
// 17.15.3.4). Mode 12 and a document without a mode keep its extent (`wp:extent`, 20.4.2.7), and
// the object paints past that room. A picture is then cut at its line; a text box is not.

import { describe, expect, test } from 'bun:test';
import { findDrawingOverlayFrameInLayout } from '../drawing-overlay-frame.ts';
import type { InlineDrawingRecord } from '../drawing-layout.ts';
import type { BlockFragmentRecord, LineRecord, SemanticLayout } from '../semantic-records.ts';
import {
  floatRun,
  layOutFixture,
  text,
  type FloatKind,
  type FloatOptions,
} from './turned-float-fixture.ts';

/** 120 pt by 80 pt: the turned box is 80 pt wide and 120 pt tall. */
const SIZE = { width: 120, height: 80 } as const;
const KINDS: readonly FloatKind[] = ['picture', 'textbox', 'shape', 'group', 'picture-group'];
const QUARTER = 5_400_000;
/** 30 degrees: the turned picture is 80 cos 30 + 120 sin 30 pt tall, about 129.3 pt. */
const TILT = 1_800_000;
const TILTED_HEIGHT = 80 * Math.cos(Math.PI / 6) + 120 * Math.sin(Math.PI / 6);

const object = (kind: FloatKind, rot: number, extra: FloatOptions = {}) =>
  floatRun({ kind, rot, size: SIZE, inline: true, ...extra });
const VML =
  '<w:r><w:pict><v:rect xmlns:v="urn:schemas-microsoft-com:vml" style="width:120pt;height:80pt;rotation:90" fillcolor="#ddeeff"/></w:pict></w:r>';
const spacing = (before: number, after: number) =>
  `<w:pPr><w:spacing w:before="${before * 20}" w:after="${after * 20}"/></w:pPr>`;
const lead = `<w:p>${spacing(0, 0)}${text('Lead')}</w:p>`.repeat(6);
const holding = (run: string, props = spacing(0, 0)) =>
  `<w:p>${props}${text('A')}${run}${text('B')}</w:p>`;

function linesIn(blocks: readonly BlockFragmentRecord[]): LineRecord[] {
  return blocks.flatMap((block) =>
    block.kind === 'paragraph'
      ? block.lines
      : block.kind === 'table'
        ? block.rows.flatMap((row) => row.cells.flatMap((cell) => linesIn(cell.blocks)))
        : []
  );
}

interface Placed {
  readonly line: LineRecord;
  readonly drawing: InlineDrawingRecord;
}

function placedIn(blocks: readonly BlockFragmentRecord[]): Placed {
  const line = linesIn(blocks).find((candidate) => candidate.drawings?.length);
  if (!line) throw new Error('no inline object');
  return { line, drawing: line.drawings![0]! };
}

async function placed(blocks: string, mode?: number): Promise<Placed & { layout: SemanticLayout }> {
  const layout = await layOutFixture({
    float: {},
    blocks,
    ...(mode === undefined ? {} : { mode }),
  });
  return { ...placedIn(layout.pages[0]!.fragments), layout };
}

const top = (drawing: InlineDrawingRecord) => drawing.paintBounds.y;
const bottom = (drawing: InlineDrawingRecord) => drawing.paintBounds.y + drawing.paintBounds.height;
const lineBottom = (line: LineRecord) => line.box.y + line.box.height;

/** The width the object takes between the text before it and the text after it. */
function roomBetweenText(line: LineRecord): number {
  const before = line.spans.find((span) => span.text === 'A')!.box;
  const after = line.spans.find((span) => span.text === 'B')!.box;
  return after.x - (before.x + before.width);
}

describe('the room of an object that turns 90 degrees', () => {
  for (const kind of KINDS) {
    for (const mode of [11, 14, 15, 16]) {
      test(`a ${kind} takes its turned box in mode ${mode}`, async () => {
        const { line } = await placed(lead + holding(object(kind, QUARTER)), mode);
        expect(roomBetweenText(line)).toBeCloseTo(80, 4);
        expect(line.box.height).toBeGreaterThanOrEqual(120);
      });
    }
    for (const mode of [12, undefined]) {
      test(`a ${kind} keeps its extent in ${mode ? `mode ${mode}` : 'a document without a mode'}`, async () => {
        const { line } = await placed(lead + holding(object(kind, QUARTER)), mode);
        expect(roomBetweenText(line)).toBeCloseTo(120, 4);
        expect(line.box.height).toBeGreaterThanOrEqual(80);
        expect(line.box.height).toBeLessThan(100);
      });
    }
  }

  test('a turn short of a quarter turn keeps the extent in every mode', async () => {
    for (const mode of [12, 15]) {
      const { line } = await placed(lead + holding(object('shape', TILT)), mode);
      expect(roomBetweenText(line)).toBeCloseTo(120, 4);
      expect(line.box.height).toBeLessThan(100);
    }
  });

  test('a legacy VML shape has the same room in every mode', async () => {
    const [old, modern] = [
      await placed(lead + holding(VML), 12),
      await placed(lead + holding(VML), 15),
    ];
    expect(old.drawing.keepsExtentRoom).toBeUndefined();
    expect(old.line.box).toEqual(modern.line.box);
  });
});

describe('an inline object inside a text box', () => {
  const box = (content: string) =>
    '<w:r><w:drawing><wp:inline><wp:extent cx="3810000" cy="2540000"/><wp:docPr id="9" name="Box"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
    '<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3810000" cy="2540000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>' +
    `<wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const inside = async (run: string, mode: number, above = '') => {
    const outer = await placed(`<w:p>${box(above + holding(run))}</w:p>`, mode);
    return placedIn(outer.drawing.textboxStory!.fragments);
  };

  for (const kind of ['picture', 'shape', 'group', 'picture-group'] as const) {
    test(`a ${kind} follows the mode of the document`, async () => {
      const old = await inside(object(kind, QUARTER), 12);
      expect(roomBetweenText(old.line)).toBeCloseTo(120, 4);
      expect(old.line.box.height).toBeLessThan(100);
      const modern = await inside(object(kind, QUARTER), 15);
      expect(roomBetweenText(modern.line)).toBeCloseTo(80, 4);
      expect(modern.line.box.height).toBeGreaterThanOrEqual(120);
    });
  }

  test('a picture is cut at the top of the content, not at its line', async () => {
    const run = object('picture', QUARTER);
    const below = await inside(run, 12, lead);
    expect(top(below.drawing)).toBeCloseTo(below.drawing.geometry.contentBounds.y, 4);
    expect(top(below.drawing)).toBeLessThan(below.line.box.y - 1);
    expect(bottom(below.drawing)).toBeGreaterThan(lineBottom(below.line) + 1);
    const first = await inside(run, 12);
    expect(top(first.drawing)).toBeCloseTo(first.line.box.y, 4);
  });

  test('a legacy VML shape has the same room in every mode', async () => {
    const [old, modern] = [await inside(VML, 12), await inside(VML, 15)];
    expect(old.drawing.keepsExtentRoom).toBeUndefined();
    expect(old.line.box).toEqual(modern.line.box);
  });
});

describe('a turned picture that reaches past its line', () => {
  for (const mode of [12, 15]) {
    test(`is cut at the line at 30 degrees in mode ${mode}`, async () => {
      const { line, drawing } = await placed(lead + holding(object('picture', TILT)) + lead, mode);
      expect(drawing.geometry.contentBounds.height).toBeCloseTo(TILTED_HEIGHT, 4);
      expect(top(drawing)).toBeCloseTo(line.box.y, 4);
      expect(bottom(drawing)).toBeCloseTo(lineBottom(line), 4);
    });
  }

  test('is cut at the line at 90 degrees in mode 12, about the centre of its extent', async () => {
    const { line, drawing } = await placed(lead + holding(object('picture', QUARTER)) + lead, 12);
    const { contentBounds } = drawing.geometry;
    expect([contentBounds.width, contentBounds.height]).toEqual([80, 120]);
    expect(contentBounds.x + 40).toBeCloseTo(drawing.x + 60, 4);
    expect(contentBounds.y + 60).toBeCloseTo(drawing.y + 40, 4);
    expect(top(drawing)).toBeCloseTo(line.box.y, 4);
    expect(bottom(drawing)).toBeCloseTo(lineBottom(line), 4);
  });

  test('is not cut at 90 degrees where the line holds its turned box', async () => {
    const { drawing } = await placed(lead + holding(object('picture', QUARTER)) + lead, 15);
    expect(drawing.paintBounds.height).toBeCloseTo(120, 4);
    expect(drawing.paintBounds.width).toBeCloseTo(80, 4);
  });

  test('keeps what the space before and after its paragraph shows', async () => {
    const { line, drawing } = await placed(
      lead + holding(object('picture', QUARTER), spacing(6, 10)) + lead,
      12
    );
    expect(top(drawing)).toBeCloseTo(line.box.y - 6, 4);
    expect(bottom(drawing)).toBeCloseTo(lineBottom(line) + 10, 4);
  });

  test('shows no space on the side of another line of its paragraph', async () => {
    const run = object('picture', QUARTER);
    const br = '<w:r><w:br/></w:r>';
    const first = await placed(`${lead}${holding(run + br + text('C'), spacing(6, 10))}`, 12);
    expect(top(first.drawing)).toBeCloseTo(first.line.box.y - 6, 4);
    expect(bottom(first.drawing)).toBeCloseTo(lineBottom(first.line), 4);
    const last = await placed(`${lead}${holding(text('C') + br + run, spacing(6, 10))}`, 12);
    expect(top(last.drawing)).toBeCloseTo(last.line.box.y, 4);
    expect(bottom(last.drawing)).toBeCloseTo(lineBottom(last.line) + 10, 4);
  });

  test('shows only the space before that the paragraph above does not take', async () => {
    const above = `<w:p>${spacing(0, 4)}${text('Above')}</w:p>`;
    const { line, drawing } = await placed(
      lead + above + holding(object('picture', QUARTER), spacing(10, 0)) + lead,
      12
    );
    expect(top(drawing)).toBeCloseTo(line.box.y - 6, 4);
  });

  test('shows through the borders of its paragraph and their gaps', async () => {
    const bordered =
      '<w:pPr><w:pBdr><w:top w:val="single" w:sz="8" w:space="4" w:color="000000"/><w:bottom w:val="single" w:sz="8" w:space="4" w:color="000000"/></w:pBdr><w:spacing w:before="0" w:after="0"/></w:pPr>';
    const paragraph = holding(object('picture', QUARTER), bordered);
    const body = await placed(lead + paragraph + lead, 12);
    expect(top(body.drawing)).toBeCloseTo(body.line.box.y - 5, 4);
    expect(bottom(body.drawing)).toBeCloseTo(lineBottom(body.line) + 5, 4);
    const layout = await layOutFixture({
      float: {},
      story: 'header',
      mode: 12,
      headerBlocks: lead + paragraph + lead,
    });
    const header = placedIn(layout.pages[0]!.header!.fragments);
    expect(top(header.drawing)).toBeCloseTo(header.line.box.y - 5, 4);
    expect(bottom(header.drawing)).toBeCloseTo(lineBottom(header.line) + 5, 4);
  });

  test('is cut at its line in a header', async () => {
    const layout = await layOutFixture({
      float: {},
      story: 'header',
      mode: 12,
      headerBlocks: lead + holding(object('picture', QUARTER)) + lead,
    });
    const { line, drawing } = placedIn(layout.pages[0]!.header!.fragments);
    expect(top(drawing)).toBeCloseTo(line.box.y, 4);
    expect(bottom(drawing)).toBeCloseTo(lineBottom(line), 4);
  });

  test('is cut at the cell in a table, not at its line', async () => {
    const cell = (content: string) =>
      '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid>' +
      `<w:tr><w:tc><w:tcPr><w:tcW w:w="9000" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr></w:tbl><w:p/>`;
    const run = object('picture', QUARTER);
    // 20 pt of the turned picture reach above the extent: a line above in the cell shows them.
    const below = await placed(lead + cell(lead + holding(run)), 12);
    expect(top(below.drawing)).toBeCloseTo(below.drawing.geometry.contentBounds.y, 4);
    expect(top(below.drawing)).toBeLessThan(below.line.box.y - 1);
    const first = await placed(lead + cell(holding(run)), 12);
    expect(top(first.drawing)).toBeCloseTo(first.line.box.y, 4);
    // A table in a cell cuts at its own cell, not at the line above in the outer one.
    const nested = await placed(lead + cell(lead + cell(holding(run))), 12);
    expect(top(nested.drawing)).toBeCloseTo(nested.line.box.y, 4);
  });

  test('has a selection frame on the picture that shows, not on its room', async () => {
    const { layout, drawing } = await placed(lead + holding(object('picture', QUARTER)) + lead, 12);
    const frame = findDrawingOverlayFrameInLayout(layout, drawing.drawingNodeId)!;
    expect(frame.width).toBeCloseTo(80, 4);
    expect(frame.x).toBeCloseTo(drawing.x + 20, 4);
    expect(frame.height).toBeCloseTo(drawing.paintBounds.height, 4);
  });
});

describe('the selection frame of a floating picture whose effect extent holds its turn', () => {
  // `wp:effectExtent` (CT_EffectExtent, 20.4.2.6) starts at the extent of 120 pt by 80 pt. It holds
  // the 20 pt above and below that a quarter turn adds, and 2 pt of another effect on each side.
  const effect = { l: 2, t: 22, r: 2, b: 22 };
  for (const [name, mode] of [
    ['mode 12', 12],
    ['a document without a mode', undefined],
  ] as const) {
    test(`is on the picture, not on its room, in ${name}`, async () => {
      const layout = await layOutFixture({
        float: { kind: 'picture', rot: QUARTER, size: SIZE, effect },
        ...(mode === undefined ? {} : { mode }),
      });
      const drawing = layout.pages[0]!.anchoredDrawings![0]!;
      const frame = findDrawingOverlayFrameInLayout(layout, drawing.drawingNodeId)!;
      expect(frame.width).toBeCloseTo(80, 4);
      expect(frame.height).toBeCloseTo(120, 4);
      // The area that takes a click counts the turn one time.
      expect(drawing.hitBounds.width).toBeCloseTo(124, 4);
      expect(drawing.hitBounds.height).toBeCloseTo(124, 4);
    });
  }

  test('is on a tilted picture in mode 15', async () => {
    const tilt = Math.PI / 6;
    const width = 120 * Math.cos(tilt) + 80 * Math.sin(tilt);
    const height = 120 * Math.sin(tilt) + 80 * Math.cos(tilt);
    const [x, y] = [(width - 120) / 2, (height - 80) / 2];
    const layout = await layOutFixture({
      mode: 15,
      float: { kind: 'picture', rot: QUARTER / 3, size: SIZE, effect: { l: x, t: y, r: x, b: y } },
    });
    const drawing = layout.pages[0]!.anchoredDrawings![0]!;
    const frame = findDrawingOverlayFrameInLayout(layout, drawing.drawingNodeId)!;
    expect(frame.width).toBeCloseTo(width, 1);
    expect(frame.height).toBeCloseTo(height, 1);
  });

  test('keeps the room of another effect around the turned box in mode 15', async () => {
    const layout = await layOutFixture({
      mode: 15,
      float: { kind: 'picture', rot: QUARTER, size: SIZE, effect: { l: 2, t: 2, r: 2, b: 2 } },
    });
    const drawing = layout.pages[0]!.anchoredDrawings![0]!;
    const frame = findDrawingOverlayFrameInLayout(layout, drawing.drawingNodeId)!;
    expect(frame.width).toBeCloseTo(84, 4);
    expect(frame.height).toBeCloseTo(124, 4);
  });
});

describe('a turned text box that reaches past its line', () => {
  for (const [name, lines] of [
    ['over the line above', lead],
    ['past the top of the body', ''],
  ] as const) {
    test(`is not cut ${name}`, async () => {
      const { line, drawing } = await placed(
        lines + holding(object('textbox', QUARTER)) + lead,
        12
      );
      const centre = drawing.y + drawing.height / 2;
      expect(top(drawing)).toBeCloseTo(centre - 60, 4);
      expect(bottom(drawing)).toBeCloseTo(centre + 60, 4);
      expect(top(drawing)).toBeLessThan(line.box.y - 1);
    });
  }
});
