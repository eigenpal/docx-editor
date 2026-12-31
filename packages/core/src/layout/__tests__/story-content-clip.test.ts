// The cut of an inline drawing (`wp:inline`, CT_Inline, ECMA-376 Part 1, 20.4.2.8) at the content
// area of a table cell or a text box, and at a line that is shorter than the drawing. The area
// stays where it is when `w:vAlign` (CT_VerticalJc, 17.4.83) or the anchor of the text
// (`wps:bodyPr/@anchor`, CT_TextBodyProperties, 21.1.2.1.1) moves the lines.

import { describe, expect, test } from 'bun:test';
import type { InlineDrawingRecord } from '../drawing-layout.ts';
import type {
  BlockFragmentRecord,
  LineRecord,
  TableCellFragmentRecord,
} from '../semantic-records.ts';
import { cutDrawingsToContent } from '../story-content-clip.ts';
import { vectorShapeInkClip } from '../vector-shape-ink.ts';
import {
  floatRun,
  layOutFixture,
  text,
  type FloatKind,
  type FloatOptions,
} from './turned-float-fixture.ts';

const QUARTER = 5_400_000;
const TILT = 1_800_000;
/** 120 pt by 80 pt: a quarter turn paints 120 pt tall, 20 pt past the extent at each end. */
const SIZE = { width: 120, height: 80 } as const;
const object = (kind: FloatKind, rot: number, extra: FloatOptions = {}) =>
  floatRun({ kind, rot, size: SIZE, inline: true, ...extra });

const plain = '<w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>';
const exact = (points: number, before = 0, after = 0) =>
  `<w:pPr><w:spacing w:before="${before * 20}" w:after="${after * 20}" w:line="${points * 20}" w:lineRule="exact"/></w:pPr>`;
const line = (value: string) => `<w:p>${plain}${text(value)}</w:p>`;
const lead = line('Lead').repeat(6);
const holding = (run: string, props = plain) => `<w:p>${props}${text('A')}${run}${text('B')}</w:p>`;

interface CellOptions {
  readonly align?: 'top' | 'center' | 'bottom';
  /** An exact row height, in points. */
  readonly height?: number;
  /** Top and bottom cell margins, in points. */
  readonly margins?: readonly [number, number];
}
const cell = (content: string, { align, height, margins }: CellOptions = {}) =>
  '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr>' +
  (height ? `<w:trPr><w:trHeight w:val="${height * 20}" w:hRule="exact"/></w:trPr>` : '') +
  '<w:tc><w:tcPr><w:tcW w:w="9000" w:type="dxa"/>' +
  (margins
    ? `<w:tcMar><w:top w:w="${margins[0] * 20}" w:type="dxa"/><w:bottom w:w="${margins[1] * 20}" w:type="dxa"/></w:tcMar>`
    : '') +
  `${align ? `<w:vAlign w:val="${align}"/>` : ''}</w:tcPr>${content}</w:tc></w:tr></w:tbl>${line('After')}`;

/** A 300 pt by 260 pt text box without insets. */
const box = (content: string, anchor: 't' | 'ctr' | 'b') =>
  `<w:p>${plain}<w:r><w:drawing><wp:inline><wp:extent cx="3810000" cy="3302000"/><wp:docPr id="9" name="Box"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">` +
  '<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3810000" cy="3302000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>' +
  `<wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}"/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

function linesIn(blocks: readonly BlockFragmentRecord[]): LineRecord[] {
  return blocks.flatMap((block) =>
    block.kind === 'paragraph'
      ? block.lines
      : block.rows.flatMap((row) => row.cells.flatMap((each) => linesIn(each.blocks)))
  );
}
function placedIn(blocks: readonly BlockFragmentRecord[]) {
  const holder = linesIn(blocks).find((candidate) => candidate.drawings?.length)!;
  return { line: holder, drawing: holder.drawings![0]! };
}
async function bodyOf(blocks: string, mode?: number) {
  const layout = await layOutFixture({
    float: {},
    blocks,
    ...(mode === undefined ? {} : { mode }),
  });
  return layout.pages[0]!.fragments;
}
async function inCell(blocks: string, mode?: number) {
  const fragments = await bodyOf(blocks, mode);
  const table = fragments.find((block) => block.kind === 'table')!;
  return { ...placedIn(fragments), cell: table.rows[0]!.cells[0]! as TableCellFragmentRecord };
}

const top = (drawing: InlineDrawingRecord) => drawing.paintBounds.y;
const bottom = (drawing: InlineDrawingRecord) => drawing.paintBounds.y + drawing.paintBounds.height;
/** What paints: a shape reaches past its paint bounds by its ink. */
const ink = (drawing: InlineDrawingRecord) =>
  vectorShapeInkClip(drawing, drawing.paintBounds) ?? drawing.paintBounds;
const full = (drawing: InlineDrawingRecord) => drawing.geometry.contentBounds;

describe('a turned picture in a table cell', () => {
  const run = object('picture', QUARTER);

  test('shows whole when vertical alignment leaves room for it', async () => {
    for (const align of ['center', 'bottom'] as const) {
      const { drawing } = await inCell(
        cell(holding(run) + line('C') + line('D'), { align, height: 260 }),
        12
      );
      expect(top(drawing)).toBeCloseTo(full(drawing).y, 4);
      expect(drawing.paintBounds.height).toBeCloseTo(120, 4);
    }
  });

  test('is cut at the top of the content area of a cell that aligns to the top', async () => {
    const placed = await inCell(cell(holding(run) + line('C'), { height: 260 }), 12);
    expect(top(placed.drawing)).toBeCloseTo(placed.line.box.y, 4);
    expect(top(placed.drawing)).toBeGreaterThan(full(placed.drawing).y + 1);
  });

  for (const mode of [12, 15, undefined]) {
    test(`is cut at the bottom of the content area in ${mode ? `mode ${mode}` : 'a document without a mode'}`, async () => {
      const placed = await inCell(
        cell(holding(object('picture', TILT)), { margins: [10, 14] }),
        mode
      );
      const { box: area } = placed.cell;
      expect(top(placed.drawing)).toBeCloseTo(area.y + 10, 1);
      expect(bottom(placed.drawing)).toBeCloseTo(area.y + area.height - 14, 1);
    });
  }

  test('is cut at the cell of a nested table', async () => {
    const { line: holder, drawing } = placedIn(
      await bodyOf(cell(lead + cell(holding(run)) + lead), 12)
    );
    expect(top(drawing)).toBeCloseTo(holder.box.y, 4);
  });
});

describe('a turned shape, group, or text box in a table cell', () => {
  for (const kind of ['shape', 'group', 'textbox'] as const) {
    test(`a ${kind} is cut at the content area in mode 15 only`, async () => {
      const blocks = cell(holding(object(kind, TILT)));
      const modern = await inCell(blocks, 15);
      const edges = modern.cell.box;
      expect(ink(modern.drawing).y).toBeCloseTo(edges.y, 1);
      expect(ink(modern.drawing).y + ink(modern.drawing).height).toBeCloseTo(
        edges.y + edges.height,
        1
      );
      expect(modern.drawing.geometry.inkRoom).toBeDefined();
      for (const mode of [12, undefined]) {
        const old = await inCell(blocks, mode);
        expect(old.drawing.geometry.inkRoom).toBeUndefined();
        expect(ink(old.drawing).height).toBeGreaterThan(ink(modern.drawing).height + 1);
      }
    });
  }
});

describe('a shape, group, or text box on a line of an exact height in a table cell', () => {
  for (const kind of ['shape', 'group', 'textbox'] as const) {
    for (const rot of [0, TILT, QUARTER]) {
      const turn = rot === 0 ? 'an upright' : rot === TILT ? 'a tilted' : 'a quarter-turned';
      const run = holding(object(kind, rot), exact(50));
      const angle = (rot / 60_000 / 180) * Math.PI;
      const inkHeight = SIZE.height * Math.cos(angle) + SIZE.width * Math.sin(angle);

      test(`${turn} ${kind} shows whole over the line where the cell has room`, async () => {
        for (const align of ['center', 'bottom'] as const) {
          const blocks = cell(run + line('C').repeat(3), { align, height: 260 });
          const { drawing, cell: placed } = await inCell(blocks, 15);
          expect(ink(drawing).height).toBeCloseTo(inkHeight, 1);
          expect(ink(drawing).y).toBeGreaterThan(placed.box.y);
        }
      });

      test(`${turn} ${kind} is cut at the top of the content area`, async () => {
        const { drawing, cell: placed } = await inCell(cell(run, { margins: [10, 0] }), 15);
        expect(ink(drawing).y).toBeCloseTo(placed.box.y + 10, 1);
      });
    }

    test(`an upright ${kind} is cut at the content area without a compatibility mode`, async () => {
      const run = holding(object(kind, 0), exact(50, 20));
      const { drawing, line: holder } = await inCell(cell(run));
      expect(top(drawing)).toBeCloseTo(holder.box.y - 20, 1);
    });
  }

  for (const kind of ['shape', 'group', 'textbox'] as const) {
    test(`a second cut at the same area keeps an upright ${kind}`, async () => {
      const { cell: placed } = await inCell(cell(lead + holding(object(kind, 0))), 15);
      const area = { top: placed.box.y, bottom: placed.box.y + placed.box.height, cell: true };
      expect(cutDrawingsToContent(placed.blocks, area)).toBe(placed.blocks);
    });
  }

  for (const kind of ['shape', 'group'] as const) {
    test(`the outline of a ${kind} is cut at the content area in mode 15 only`, async () => {
      // A 12 pt outline (`a:ln`, CT_LineProperties, 20.1.2.2.24) reaches 6 pt past the extent.
      const outline =
        '<a:ln w="152400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></wps:spPr>';
      const run = object(kind, 0)
        .replace(/<a:ln\b.*?<\/a:ln>/, '')
        .replace('</wps:spPr>', outline);
      const modern = await inCell(cell(holding(run)), 15);
      expect(ink(modern.drawing).y).toBeCloseTo(modern.cell.box.y, 1);
      const old = await inCell(cell(holding(run)), 12);
      expect(ink(old.drawing).y).toBeCloseTo(full(old.drawing).y - 6, 1);
    });
  }
});

describe('an upright callout whose tail points past its extent in a table cell', () => {
  // The tail ends 50 pt below the extent (`a:avLst`, CT_GeomGuideList, 20.1.9.5).
  const tail =
    '<a:prstGeom prst="wedgeRectCallout"><a:avLst><a:gd name="adj1" fmla="val 0"/><a:gd name="adj2" fmla="val 112500"/></a:avLst></a:prstGeom>';
  const callout = (kind: FloatKind) =>
    object(kind, 0).replace('<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>', tail);
  const inkEnd = (drawing: InlineDrawingRecord) => ink(drawing).y + ink(drawing).height;

  for (const kind of ['shape', 'textbox'] as const) {
    test(`the tail of a ${kind} is cut at the content area in mode 15`, async () => {
      const placed = await inCell(cell(holding(callout(kind))), 15);
      expect(inkEnd(placed.drawing)).toBeCloseTo(placed.cell.box.y + placed.cell.box.height, 1);
    });

    test(`the tail of a ${kind} shows in the room of its cell in mode 15`, async () => {
      const placed = await inCell(cell(holding(callout(kind)), { height: 260 }), 15);
      const { y, height } = placed.drawing;
      expect(inkEnd(placed.drawing)).toBeGreaterThan(y + height + 49);
    });

    for (const mode of [12, undefined]) {
      test(`a ${kind} that fits keeps its tail in ${mode ? `mode ${mode}` : 'a document without a mode'}`, async () => {
        const placed = await inCell(cell(holding(callout(kind))), mode);
        const { y, height } = placed.drawing;
        expect(y + height + 40).toBeGreaterThan(placed.cell.box.y + placed.cell.box.height);
        expect(inkEnd(placed.drawing)).toBeGreaterThan(y + height + 49);
      });
    }
  }

  test('a text box that passes the top of the content area keeps its tail in mode 12', async () => {
    for (const [height, above] of [
      [50, 0],
      [100, 20],
    ] as const) {
      const run = callout('textbox').replace(' t="0"', ` t="${above * 12_700}"`);
      const placed = await inCell(cell(holding(run, exact(height))), 12);
      const { y, height: extent } = placed.drawing;
      expect(top(placed.drawing)).toBeCloseTo(placed.cell.box.y, 1);
      expect(bottom(placed.drawing)).toBeCloseTo(y + extent + 50, 1);
    }
  });

  test('a text box that does not fit is cut with its tail', async () => {
    for (const mode of [12, 15]) {
      const placed = await inCell(cell(holding(callout('textbox')), { height: 60 }), mode);
      expect(bottom(placed.drawing)).toBeCloseTo(placed.cell.box.y + 60, 1);
    }
  });
});

describe('a turned picture in a text box', () => {
  const content = holding(object('picture', QUARTER)) + line('C') + line('D');
  const story = async (anchor: 't' | 'ctr' | 'b') =>
    placedIn(await bodyOf(box(content, anchor), 12)).drawing.textboxStory!;

  test('shows whole over the lines that the anchor moved down', async () => {
    for (const anchor of ['ctr', 'b'] as const) {
      const placed = await story(anchor);
      const { drawing } = placedIn(placed.fragments);
      expect(drawing.paintBounds.height).toBeCloseTo(120, 4);
      // The content box starts at the first line, so its clip opens by the rise.
      expect(placed.contentRise).toBeCloseTo(-top(drawing), 4);
      expect(placed.contentRise).toBeGreaterThan(1);
    }
  });

  test('is cut at the top of a box that anchors its text to the top', async () => {
    const placed = await story('t');
    expect(top(placedIn(placed.fragments).drawing)).toBeCloseTo(0, 4);
    expect(placed.contentRise).toBeUndefined();
  });
});

describe('a picture on a line of an exact height', () => {
  for (const mode of [12, 15]) {
    test(`is cut at the top of the line in mode ${mode}, upright too`, async () => {
      for (const rot of [0, QUARTER]) {
        const { line: holder, drawing } = placedIn(
          await bodyOf(lead + holding(object('picture', rot), exact(50)) + lead, mode)
        );
        expect(full(drawing).y).toBeLessThan(holder.box.y - 1);
        expect(top(drawing)).toBeCloseTo(holder.box.y, 4);
      }
    });
  }

  test('shows in the space before the paragraph', async () => {
    const { line: holder, drawing } = placedIn(
      await bodyOf(lead + holding(object('picture', 0), exact(50, 20)) + lead, 15)
    );
    expect(top(drawing)).toBeCloseTo(holder.box.y - 20, 4);
  });

  test('is cut at the cell, not at its line, in a table', async () => {
    const run = holding(object('picture', 0), exact(50));
    const below = placedIn(await bodyOf(cell(lead + run), 15));
    expect(top(below.drawing)).toBeCloseTo(full(below.drawing).y, 4);
    expect(top(below.drawing)).toBeLessThan(below.line.box.y - 1);
    const first = placedIn(await bodyOf(cell(run), 15));
    expect(top(first.drawing)).toBeCloseTo(first.line.box.y, 4);
  });

  test('keeps an upright picture that fits its line whole', async () => {
    const { drawing } = placedIn(await bodyOf(lead + holding(object('picture', 0)) + lead, 15));
    expect(drawing.paintBounds.height).toBeCloseTo(80, 4);
  });
});

describe('a turned picture beside the rule between two paragraphs', () => {
  // `w:between` (17.3.1.5): 1 pt wide, 4 pt from the text above it.
  const ruled = (content: string) =>
    `<w:p><w:pPr><w:pBdr>${['top', 'bottom', 'between'].map((side) => `<w:${side} w:val="single" w:sz="8" w:space="4" w:color="000000"/>`).join('')}</w:pBdr><w:spacing w:before="0" w:after="0"/></w:pPr>${content}</w:p>`;

  test('shows down to the rules, not past them', async () => {
    const fragments = await bodyOf(
      ruled(text('Over')) + ruled(object('picture', QUARTER)) + ruled(text('Under')),
      12
    );
    const { line: holder, drawing } = placedIn(fragments);
    const [over, under] = [linesIn(fragments)[0]!, linesIn(fragments)[2]!];
    const lineEnd = holder.box.y + holder.box.height;
    expect(top(drawing)).toBeLessThanOrEqual(holder.box.y);
    expect(top(drawing)).toBeGreaterThan(over.box.y + over.box.height);
    expect(bottom(drawing)).toBeGreaterThan(lineEnd);
    expect(bottom(drawing)).toBeLessThan(under.box.y);
  });
});

test('blocks without a cut drawing keep their identity', async () => {
  const fragments = await bodyOf(lead + holding(object('picture', 0)) + lead, 15);
  expect(cutDrawingsToContent(fragments, { top: -1000, bottom: 1000, cell: true })).toBe(fragments);
});

describe('a legacy VML object on a short exact line in a table cell', () => {
  // `v:rect` (ECMA-376 Part 4, 19.1.2.16) and `v:group` with `rotation` in the `style` attribute.
  const pict = (markup: string) =>
    `<w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml">${markup}</w:pict></w:r>`;
  const style = (turn: number) => `width:120pt;height:80pt;rotation:${turn}`;
  const rect = (turn: number, inner = '') =>
    pict(`<v:rect style="${style(turn)}" stroked="f" fillcolor="#ddeeff">${inner}</v:rect>`);
  const group = (turn: number) =>
    pict(
      `<v:group style="${style(turn)}" coordsize="1200,800"><v:rect style="position:absolute;left:0;top:0;width:1200;height:800" stroked="f" fillcolor="#ddeeff"/></v:group>`
    );
  const story = `<v:textbox inset="0,0,0,0"><w:txbxContent>${line('In')}</w:txbxContent></v:textbox>`;
  const textBox = (turn: number) => rect(turn, story);
  const objects = [
    ['shape', rect, [30, 200]],
    ['group', group, [30, 200]],
    ['text box', textBox, [30, 90, 200]],
  ] as const;
  const turnedTop = ({ geometry }: InlineDrawingRecord) =>
    Math.min(...geometry.transformedCorners.map((corner) => corner.y));

  for (const [name, legacy, turns] of objects) {
    for (const turn of turns) {
      test(`a ${name} turned by ${turn} degrees is cut at the content area in mode 15`, async () => {
        const run = legacy(turn);
        const first = await inCell(cell(holding(run, exact(20))), 15);
        expect(ink(first.drawing).y).toBeCloseTo(first.cell.box.y, 1);
        expect(ink(first.drawing).height).toBeGreaterThan(10);
        expect(ink(first.drawing).height).toBeLessThan(21);

        // Lines above give it room in the cell, so it shows over them.
        const under = await inCell(cell(line('Lead').repeat(12) + holding(run, exact(20))), 15);
        expect(ink(under.drawing).y).toBeLessThan(turnedTop(under.drawing) + 0.5);
      });
    }
  }

  test('a turned text box shows whole in mode 12', async () => {
    const { drawing } = await inCell(cell(holding(textBox(30), exact(20))), 12);
    expect(drawing.cutInCell).toBeUndefined();
    expect(top(drawing)).toBeLessThan(turnedTop(drawing) + 0.5);
  });
});
