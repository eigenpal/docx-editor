// The sheet bound of a wrapping body float (`wp:wrapSquare`, 20.4.2.17, ECMA-376 Part 1) in
// sections whose content box does not sit 50 pt from both sheet edges. The float stays inside
// the sheet, not inside the margins or a column, so each case checks the sheet edges in content
// coordinates:
// - a gutter (`w:pgMar/@w:gutter`, CT_PageMar, 17.6.11) moves the content box right;
// - mirrored margins (`w:mirrorMargins`, CT_OnOff, 17.15.1.57) swap the margins on page 2;
// - a right-to-left section (`w:bidi`, CT_OnOff, 17.6.1) keeps the same sheet;
// - columns (`w:cols`, CT_Columns, 17.6.4) do not bound a float placed relative to its column
//   (`wp:positionH relativeFrom="column"`, CT_PosH, 20.4.2.10).
// The turned-polygon cases check `wp:wrapTight` (20.4.2.19) with a polygon (`wp:wrapPolygon`,
// CT_WrapPath, 20.4.2.16) in mode 12 and in a document without a mode (`w:compatSetting`,
// CT_CompatSetting, 17.15.3.4), where the extent, not the turned box, is the layout box.

import { describe, expect, test } from 'bun:test';
import {
  EXTENT,
  layOutTurnedFloat,
  lineRight,
  linesAcross,
  offset,
  polygon,
  type FloatOptions,
  type SectionOptions,
} from './turned-float-fixture.ts';

const upright = (float: FloatOptions): FloatOptions => ({ rot: 0, ...float });

async function placedIn(section: SectionOptions, float: FloatOptions, mode = 15) {
  return (await layOutTurnedFloat({ mode, float: upright(float), section })).drawing;
}

describe('the sheet bound follows the section', () => {
  test('a gutter moves the sheet left edge to -100 in content coordinates', async () => {
    const drawing = await placedIn({ gutter: 50 }, { horizontal: offset('H', 'page', -60) });
    expect(drawing.x).toBeCloseTo(-100, 5);
    const right = await placedIn({ gutter: 50 }, { horizontal: offset('H', 'page', 520) });
    expect(right.x + EXTENT.width).toBeCloseTo(500, 5);
  });

  test('mirrored margins on page 2 move the sheet left edge to the swapped margin', async () => {
    const section: SectionOptions = { mirrorMargins: true, rightMargin: 100, secondPage: true };
    const drawing = await placedIn(section, { horizontal: offset('H', 'page', -60) });
    expect(drawing.x).toBeCloseTo(-100, 5);
    const right = await placedIn(section, { horizontal: offset('H', 'page', 520) });
    expect(right.x + EXTENT.width).toBeCloseTo(500, 5);
  });

  test('a right-to-left section keeps the sheet edges', async () => {
    const left = await placedIn({ bidi: true }, { horizontal: offset('H', 'page', -60) });
    expect(left.x).toBeCloseTo(-50, 5);
    const right = await placedIn({ bidi: true }, { horizontal: offset('H', 'page', 520) });
    expect(right.x + EXTENT.width).toBeCloseTo(550, 5);
  });

  test('a column does not bound a float placed relative to it', async () => {
    // Two 240 pt columns: an offset past the first column stays where it resolves.
    const inside = await placedIn({ columns: 2 }, { horizontal: offset('H', 'column', 400) });
    expect(inside.x).toBeCloseTo(400, 5);
    const left = await placedIn({ columns: 2 }, { horizontal: offset('H', 'column', -200) });
    expect(left.x).toBeCloseTo(-50, 5);
  });
});

describe('a turned polygon where the extent is the layout box', () => {
  const RECT = polygon([
    [0, 0],
    [0, 21_600],
    [21_600, 21_600],
    [21_600, 0],
    [0, 0],
  ]);
  for (const mode of [12, undefined]) {
    test(`tight wrap in ${mode === undefined ? 'a document without a mode' : `mode ${mode}`}`, async () => {
      const { drawing, lines } = await layOutTurnedFloat({
        mode,
        float: { wrap: `<wp:wrapTight wrapText="bothSides">${RECT}</wp:wrapTight>` },
      });
      // The extent aligns to the right margin; its turned polygon spans 266 to 626 across and
      // 126 to 234 down.
      expect(drawing.x + drawing.width).toBeCloseTo(500, 5);
      const beside = linesAcross(lines, 126, 234);
      expect(beside.length).toBeGreaterThan(0);
      for (const line of beside) expect(lineRight(line)).toBeLessThanOrEqual(266);
      expect(Math.max(...linesAcross(lines, 0, 120).map(lineRight))).toBeGreaterThan(400);
    });
  }
});
