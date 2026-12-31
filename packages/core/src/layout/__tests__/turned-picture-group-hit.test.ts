// A press on or beside an inline group that is turned 90 degrees. The group takes a press where
// it paints, and the text beside it keeps its presses, whether the group holds a picture or a
// shape. `wpg:grpSpPr/a:xfrm/@rot` is CT_GroupTransform2D (ECMA-376 Part 1, 20.1.7.5).

import { describe, expect, test } from 'bun:test';
import { linesOf } from '../semantic-record-queries.ts';
import { hitTestPage } from '../semantic-hit-test.ts';
import { floatRun, layOutFixture, offset, text, type FloatKind } from './turned-float-fixture.ts';

const WORDS = 'word '.repeat(12);
const TURNS = [
  { name: 'a quarter turn', rot: 5_400_000, flipH: false },
  { name: 'a flipped quarter turn', rot: 5_400_000, flipH: true },
  { name: 'three quarter turns', rot: 16_200_000, flipH: false },
] as const;
const SIZES = [
  { width: 80, height: 120 },
  { width: 120, height: 80 },
] as const;

async function presses(
  kind: FloatKind,
  size: (typeof SIZES)[number],
  turn: (typeof TURNS)[number]
) {
  const { rot, flipH } = turn;
  const group = floatRun({ kind, rot, flipH, size, inline: true });
  const layout = await layOutFixture({
    float: {},
    mode: 15,
    blocks:
      `<w:p>${text(WORDS)}</w:p><w:p>${text(WORDS)}</w:p>` +
      `<w:p>${text('Before ')}${group}${text(' after the group')}</w:p>` +
      `<w:p>${text(WORDS)}</w:p><w:p>${text(WORDS)}</w:p>`,
  });
  const lines = linesOf(layout);
  const own = lines.find((line) => line.drawings?.length)!;
  const { x, y, width, height } = own.drawings![0]!.geometry.contentBounds;
  const middle = { x: x + width / 2, y: y + height / 2 };
  const hits = (at: { x: number; y: number }) => !!hitTestPage(layout, 0, at, {})?.drawing;
  const at = lines.indexOf(own);
  const lineMiddle = (line: (typeof lines)[number]) => ({
    x: middle.x,
    y: line.box.y + line.box.height / 2,
  });
  const word = own.spans.find((span) => span.text.includes('after'))!;
  // The turned box is `height` wide and `width` tall. These points are 5 pt inside its edges.
  const across = height / 2 - 5;
  const down = width / 2 - 5;
  return {
    middle: hits(middle),
    left: hits({ x: middle.x - across, y: middle.y }),
    right: hits({ x: middle.x + across, y: middle.y }),
    top: hits({ x: middle.x, y: middle.y - down }),
    bottom: hits({ x: middle.x, y: middle.y + down }),
    lineAbove: hits(lineMiddle(lines[at - 1]!)),
    lineBelow: hits(lineMiddle(lines[at + 1]!)),
    textAfter: hits({ x: word.box.x + 10, y: middle.y }),
  };
}

describe('a press on a turned inline group', () => {
  for (const kind of ['picture-group', 'group'] as const) {
    for (const size of SIZES) {
      for (const turn of TURNS) {
        test(`${kind} of ${size.width} by ${size.height}, ${turn.name}`, async () => {
          expect(await presses(kind, size, turn)).toEqual({
            middle: true,
            left: true,
            right: true,
            top: true,
            bottom: true,
            lineAbove: false,
            lineBelow: false,
            textAfter: false,
          });
        });
      }
    }
  }
});

describe('a press on a turned group of pictures', () => {
  test('is cut where a narrow table cell cuts the group', async () => {
    const size = { width: 80, height: 120 };
    const group = floatRun({ kind: 'picture-group', rot: 5_400_000, size, inline: true });
    const layout = await layOutFixture({
      float: {},
      mode: 15,
      // The turned group is 120 pt wide and its cell is 60 pt wide.
      blocks:
        '<w:tbl><w:tblPr><w:tblW w:w="1200" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid><w:tr><w:tc><w:tcPr>' +
        `<w:tcW w:w="1200" w:type="dxa"/></w:tcPr><w:p>${group}</w:p></w:tc></w:tr></w:tbl>` +
        `<w:p>${text(WORDS)}</w:p>`,
    });
    const { x, y, width, height } = linesOf(layout).find((line) => line.drawings?.length)!
      .drawings![0]!.geometry.contentBounds;
    const left = x + width / 2 - height / 2;
    const hits = (dx: number) =>
      !!hitTestPage(layout, 0, { x: left + dx, y: y + height / 2 }, {})?.drawing;
    expect([hits(20), hits(110)]).toEqual([true, false]);
  });

  test('goes to the text in the empty corners of a floating group at 30 degrees', async () => {
    const layout = await layOutFixture({
      float: {
        kind: 'picture-group',
        rot: 1_800_000,
        size: { width: 160, height: 80 },
        horizontal: offset('H', 'column', 100),
        vertical: offset('V', 'paragraph', 60),
        wrap: '<wp:wrapNone/>',
      },
      mode: 15,
    });
    const { contentBounds } = layout.pages[0]!.anchoredDrawings![0]!.geometry;
    const middle = {
      x: contentBounds.x + contentBounds.width / 2,
      y: contentBounds.y + contentBounds.height / 2,
    };
    const hits = (dx: number, dy: number) =>
      !!hitTestPage(layout, 0, { x: middle.x + dx, y: middle.y + dy }, {})?.drawing;
    const turned = (x: number, y: number) => {
      const angle = Math.PI / 6;
      return hits(
        x * Math.cos(angle) - y * Math.sin(angle),
        x * Math.sin(angle) + y * Math.cos(angle)
      );
    };
    // The corners of the turned extent, and the corners of the unturned extent outside it.
    expect([turned(75, 35), turned(-75, -35)]).toEqual([true, true]);
    expect([hits(75, -35), hits(-75, 35)]).toEqual([false, false]);
  });
});
