// The room a turned legacy VML shape takes in line with the text (`rotation` in the `style`
// attribute of a shape element, ECMA-376 Part 4, 19.1.2.19). The text does not define the room.
// In compatibility modes 11, 14, and 15 and later (`w:compatSetting`, Part 1, 17.15.3.4) the line
// takes the box that the turned shape covers. Mode 12 and a document without a mode never take
// less than the unturned extent in either direction.

import { describe, expect, test } from 'bun:test';
import type { InlineDrawingRecord } from '../drawing-layout.ts';
import type { LineRecord } from '../semantic-records.ts';
import { layOutFixture, text } from './turned-float-fixture.ts';

const WIDTH = 120,
  HEIGHT = 80;
const pict = (markup: string) =>
  `<w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml">${markup}</w:pict></w:r>`;
const style = (turn: string) => `width:${WIDTH}pt;height:${HEIGHT}pt;${turn}`;
const SHAPES = {
  rectangle: (turn: string) =>
    pict(`<v:rect style="${style(turn)}" stroked="f" fillcolor="#ddeeff"/>`),
  'rounded rectangle': (turn: string) =>
    pict(`<v:roundrect style="${style(turn)}" arcsize="10923f" stroked="f" fillcolor="#ddeeff"/>`),
  oval: (turn: string) => pict(`<v:oval style="${style(turn)}" stroked="f" fillcolor="#ddeeff"/>`),
} as const;
/** A closed freeform on the line cannot paint, so a placeholder holds its box. */
const PLACEHOLDER = (turn: string) =>
  pict(
    `<v:shape style="${style(turn)}" coordsize="21600,21600" path="m10800,l,21600,21600,21600xe" stroked="f"/>`
  );

function turnedBox(degrees: number) {
  const angle = (degrees * Math.PI) / 180;
  const [sin, cos] = [Math.abs(Math.sin(angle)), Math.abs(Math.cos(angle))];
  return { width: WIDTH * cos + HEIGHT * sin, height: WIDTH * sin + HEIGHT * cos };
}

async function placed(run: string, mode?: number) {
  const layout = await layOutFixture({
    float: {},
    blocks: `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${text('A')}${run}${text('B')}</w:p>`,
    ...(mode === undefined ? {} : { mode }),
  });
  const block = layout.pages[0]!.fragments[0]!;
  if (block.kind !== 'paragraph') throw new Error('no paragraph');
  const line = block.lines[0]!;
  return { line, drawing: line.drawings![0]! };
}

function room(line: LineRecord): number {
  const before = line.spans.find((span) => span.text === 'A')!.box;
  return line.spans.find((span) => span.text === 'B')!.box.x - (before.x + before.width);
}

/** The centre of the painted shape, from the left of the room and up from the baseline. */
function centre(line: LineRecord, drawing: InlineDrawingRecord) {
  const before = line.spans.find((span) => span.text === 'A')!.box;
  const { x, y, width, height } = drawing.geometry.contentBounds;
  return {
    x: x + width / 2 - (before.x + before.width),
    y: line.box.y + line.baseline - (y + height / 2),
  };
}

describe('the room of a turned legacy shape', () => {
  for (const [name, shape] of Object.entries(SHAPES)) {
    for (const degrees of [30, 60, 90, 135, 180, 270, -45]) {
      const box = turnedBox(degrees);
      for (const mode of [11, 14, 15, 16]) {
        test(`a ${name} at ${degrees} degrees takes the box it covers in mode ${mode}`, async () => {
          const { line, drawing } = await placed(shape(`rotation:${degrees}`), mode);
          expect(room(line)).toBeCloseTo(box.width, 1);
          expect(line.box.height).toBeGreaterThanOrEqual(box.height - 0.1);
          expect(centre(line, drawing).x).toBeCloseTo(box.width / 2, 1);
          expect(centre(line, drawing).y).toBeCloseTo(box.height / 2, 1);
        });
      }
      for (const mode of [12, undefined]) {
        test(`a ${name} at ${degrees} degrees keeps at least its extent in ${mode ? `mode ${mode}` : 'a document without a mode'}`, async () => {
          const { line, drawing } = await placed(shape(`rotation:${degrees}`), mode);
          const [width, height] = [Math.max(WIDTH, box.width), Math.max(HEIGHT, box.height)];
          expect(room(line)).toBeCloseTo(width, 1);
          expect(line.box.height).toBeGreaterThanOrEqual(height - 0.1);
          // The unturned extent is at the bottom right of the room.
          expect(centre(line, drawing).x).toBeCloseTo(width - WIDTH / 2, 1);
          expect(centre(line, drawing).y).toBeCloseTo(HEIGHT / 2, 1);
        });
      }
    }
  }

  test('a turn of 0 or 360 degrees changes nothing', async () => {
    const plain = await placed(SHAPES.rectangle(''), 15);
    for (const turn of ['rotation:0', 'rotation:360', 'rotation:-720']) {
      const { line, drawing } = await placed(SHAPES.rectangle(turn), 15);
      expect(line.box).toEqual(plain.line.box);
      expect(drawing.paintBounds).toEqual(plain.drawing.paintBounds);
    }
  });

  test('a shape that cannot paint keeps the same room as one that can', async () => {
    for (const mode of [12, 15]) {
      for (const degrees of [30, 90]) {
        const shape = await placed(SHAPES.rectangle(`rotation:${degrees}`), mode);
        const held = await placed(PLACEHOLDER(`rotation:${degrees}`), mode);
        expect(held.drawing.vectorShape).toBeFalsy();
        expect(shape.drawing.vectorShape).toBeTruthy();
        expect(room(held.line)).toBeCloseTo(room(shape.line), 1);
        expect(held.line.box.height).toBeCloseTo(shape.line.box.height, 1);
      }
    }
  });
});
