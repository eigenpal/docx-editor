// A body float that wraps text (`wp:wrapSquare` 20.4.2.17, `wp:wrapTight` 20.4.2.19,
// `wp:wrapThrough` 20.4.2.18, `wp:wrapTopAndBottom` 20.4.2.20, ECMA-376 Part 1) stays inside the
// sheet across the page, in every compatibility mode: an offset (`wp:posOffset`, 20.4.2.12) or
// alignment that would put its layout box, with its effect extent (`wp:effectExtent`,
// CT_EffectExtent, 20.4.2.6), past an edge moves it back, and a box wider than the sheet starts
// at its left edge. In a table cell that lays the float out (`layoutInCell`, CT_Anchor,
// 20.4.2.3), the cell stands in for the sheet. A float that does not wrap, one in a header, and
// every vertical position stay where they resolve. The content box starts 50 pt in from the
// sheet's left edge, so the sheet spans -50 to 550 in content coordinates.

import { describe, expect, test } from 'bun:test';
import {
  align,
  EXTENT,
  layOutTurnedFloat,
  offset,
  polygon,
  type FloatOptions,
} from './turned-float-fixture.ts';

const upright = (float: FloatOptions): FloatOptions => ({ rot: 0, ...float });

async function placed(
  float: FloatOptions,
  options: { mode?: number; story?: 'header' | 'cell' } = {}
) {
  return (await layOutTurnedFloat({ mode: options.mode ?? 15, float, ...options })).drawing;
}

describe('a wrapping body float stays inside the sheet across the page', () => {
  for (const mode of [undefined, 12, 14, 15]) {
    test(`off the left edge, it moves right (mode ${mode ?? 'none'})`, async () => {
      const drawing = await placed(upright({ horizontal: offset('H', 'page', -60) }), { mode });
      expect(drawing.x).toBeCloseTo(-50, 5);
    });
  }

  test('off the right edge, it moves left', async () => {
    const drawing = await placed(upright({ horizontal: offset('H', 'page', 520) }));
    expect(drawing.x + EXTENT.width).toBeCloseTo(550, 5);
  });

  test('wider than the sheet, it starts at the left edge', async () => {
    const drawing = await placed(
      upright({ horizontal: offset('H', 'page', -20), size: { width: 700, height: 100 } })
    );
    expect(drawing.x).toBeCloseTo(-50, 5);
  });

  test('its effect extent stays inside too', async () => {
    const drawing = await placed(
      upright({ horizontal: offset('H', 'page', 0), effect: { l: 10, t: 0, r: 0, b: 0 } })
    );
    expect(drawing.x).toBeCloseTo(-40, 5);
  });

  test('top-and-bottom and tight wrap move it too', async () => {
    const square = polygon([
      [0, 0],
      [0, 21_600],
      [21_600, 21_600],
      [21_600, 0],
      [0, 0],
    ]);
    const tight = `<wp:wrapTight wrapText="bothSides">${square}</wp:wrapTight>`;
    for (const wrap of ['<wp:wrapTopAndBottom/>', tight]) {
      const drawing = await placed(
        upright({ horizontal: offset('H', 'page', -60), wrap, size: { width: 108, height: 100 } })
      );
      expect(drawing.x).toBeCloseTo(-50, 5);
    }
  });

  test('a turned box moves by its turned width', async () => {
    // The extent starts at the sheet edge; its 360 pt turned box would start 126 pt past it.
    const drawing = await placed({ horizontal: offset('H', 'page', 0) });
    expect(drawing.x + EXTENT.width / 2 - EXTENT.height / 2).toBeCloseTo(-50, 5);
  });

  test('the vertical position stays as resolved', async () => {
    const drawing = await placed(
      upright({ horizontal: offset('H', 'page', 100), vertical: offset('V', 'page', -100) })
    );
    expect(drawing.y).toBeCloseTo(-150, 5);
  });
});

describe('floats that keep their horizontal position', () => {
  test('a float that does not wrap text', async () => {
    for (const behind of [false, true]) {
      const drawing = await placed(
        upright({ horizontal: offset('H', 'page', -60), wrap: '<wp:wrapNone/>', behind })
      );
      expect(drawing.x).toBeCloseTo(-110, 5);
    }
  });

  test('a header float', async () => {
    const drawing = await placed(upright({ horizontal: offset('H', 'page', -60) }), {
      story: 'header',
    });
    expect(drawing.x).toBeCloseTo(-110, 5);
  });
});

test('a turned box with an effect extent wider than the sheet starts at its left edge', async () => {
  // The 360 pt turned box and its 126 pt effect extents make a 612 pt box.
  const drawing = await placed({ effect: { l: 126, r: 126, t: -126, b: -126 } });
  expect(drawing.x + EXTENT.width / 2 - EXTENT.height / 2).toBeCloseTo(-50 + 126, 5);
});

test('a turned box wider than its table cell starts at the cell left', async () => {
  const layout = await layOutTurnedFloat({
    mode: 15,
    story: 'cell',
    float: {
      horizontal: align('H', 'column', 'right'),
      vertical: offset('V', 'paragraph', 20),
      size: { width: 108, height: 480 },
    },
  });
  const table = layout.page.fragments.find((fragment) => fragment.kind === 'table');
  if (table?.kind !== 'table') throw new Error('table expected');
  const drawing = layout.drawing;
  expect(drawing.x + drawing.width / 2 - drawing.height / 2).toBeCloseTo(
    table.rows[0]!.cells[0]!.box.x,
    5
  );
});

test('a wrapping float laid out in a table cell stays inside the cell', async () => {
  const layout = await layOutTurnedFloat({
    mode: 15,
    story: 'cell',
    float: upright({ horizontal: offset('H', 'column', -100), size: { width: 300, height: 60 } }),
  });
  const table = layout.page.fragments.find((fragment) => fragment.kind === 'table');
  if (table?.kind !== 'table') throw new Error('table expected');
  expect(layout.drawing.x).toBeCloseTo(table.rows[0]!.cells[0]!.box.x, 5);
});
