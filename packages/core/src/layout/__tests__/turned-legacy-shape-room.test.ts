// The room a turned legacy VML shape takes in line with the text (`rotation` in the `style`
// attribute of a shape element, ECMA-376 Part 4, 19.1.2.19). The text does not define the room.
// The line holds the outline of the turned shape and its extent, both about the centre of the
// extent. In compatibility modes 11, 14, and 15 and later (`w:compatSetting`, Part 1, 17.15.3.4)
// the extent of a shape nearer a quarter turn counts with its sides swapped. In mode 12 and in a
// document without a mode it counts as written, and a shape paints farther right and down.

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
const PICTURE = (turn: string) =>
  pict(
    `<v:shape style="${style(turn)}"><v:imagedata xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="img"/></v:shape>`
  );
/** A closed freeform on the line cannot paint, so a placeholder holds its box. */
const PLACEHOLDER = (turn: string) =>
  pict(
    `<v:shape style="${style(turn)}" coordsize="21600,21600" path="m10800,l,21600,21600,21600xe" stroked="f"/>`
  );

/** The upright box around a turned box, a turned rounded box, or a turned ellipse. */
function turnedBox(degrees: number, name: string = 'rectangle') {
  const angle = (degrees * Math.PI) / 180;
  const [sin, cos] = [Math.abs(Math.sin(angle)), Math.abs(Math.cos(angle))];
  if (name === 'oval') {
    return {
      width: Math.hypot(WIDTH * cos, HEIGHT * sin),
      height: Math.hypot(WIDTH * sin, HEIGHT * cos),
    };
  }
  const radius = name === 'rounded rectangle' ? HEIGHT / 2 / 6 : 0;
  const [width, height] = [WIDTH - 2 * radius, HEIGHT - 2 * radius];
  return {
    width: 2 * radius + width * cos + height * sin,
    height: 2 * radius + width * sin + height * cos,
  };
}

/** From 45 degrees up to, but not at, 135 degrees, and the same half a turn later. */
const nearerQuarterTurn = (degrees: number) => {
  const half = ((degrees % 180) + 180) % 180;
  return half >= 45 && half < 135;
};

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
      const covered = turnedBox(degrees, name);
      for (const mode of [11, 14, 15, 16]) {
        test(`a ${name} at ${degrees} degrees takes the box it covers in mode ${mode}`, async () => {
          const sides = nearerQuarterTurn(degrees) ? [HEIGHT, WIDTH] : [WIDTH, HEIGHT];
          const box = {
            width: Math.max(sides[0]!, covered.width),
            height: Math.max(sides[1]!, covered.height),
          };
          const { line, drawing } = await placed(shape(`rotation:${degrees}`), mode);
          expect(room(line)).toBeCloseTo(box.width, 0);
          expect(line.box.height).toBeGreaterThanOrEqual(box.height - 0.5);
          expect(centre(line, drawing).x).toBeCloseTo(box.width / 2, 0);
          expect(centre(line, drawing).y).toBeCloseTo(box.height / 2, 0);
        });
      }
      for (const mode of [12, undefined]) {
        test(`a ${name} at ${degrees} degrees keeps at least its extent in ${mode ? `mode ${mode}` : 'a document without a mode'}`, async () => {
          const { line, drawing } = await placed(shape(`rotation:${degrees}`), mode);
          const width = Math.max(WIDTH, covered.width);
          const height = Math.max(HEIGHT, covered.height);
          expect(room(line)).toBeCloseTo(width, 0);
          expect(line.box.height).toBeGreaterThanOrEqual(height - 0.5);
          // The unturned extent is at the bottom right of the room.
          expect(centre(line, drawing).x).toBeCloseTo(width - WIDTH / 2, 0);
          expect(centre(line, drawing).y).toBeCloseTo(HEIGHT / 2, 0);
        });
      }
    }
  }

  test('an outline that is not centred reaches past its extent on one side only', async () => {
    // An open triangle: turned 30 degrees, only its lower left corner leaves the extent at the
    // left, and only its lower right corner leaves it at the bottom.
    const triangle = (turn: string) =>
      pict(
        `<v:shape style="${style(turn)}" coordsize="21600,21600" path="m0,21600l10800,0,21600,21600e" filled="f" strokeweight="2pt"/>`
      );
    const angle = Math.PI / 6;
    const left = 60 * Math.cos(angle) + 40 * Math.sin(angle) + 1;
    const plain = await placed(triangle(''), 15);
    const extent = room(plain.line);
    for (const mode of [15, 12]) {
      const { line, drawing } = await placed(triangle('rotation:30'), mode);
      expect(room(line)).toBeCloseTo(left + extent / 2, 0);
      // Mode 12 moves the shape right by the length that leaves the extent at the left.
      const moved = mode === 12 ? left - extent / 2 : 0;
      expect(centre(line, drawing).x).toBeCloseTo(left + moved, 0);
    }
  });

  test('a turned picture stays inside its room without a mode', async () => {
    for (const degrees of [30, 90]) {
      const { line, drawing } = await placed(PICTURE(`rotation:${degrees}`), 12);
      const box = turnedBox(degrees);
      const [width, height] = [Math.max(WIDTH, box.width), Math.max(HEIGHT, box.height)];
      expect(drawing.placeholderGraphicKind).toBeNull();
      expect(drawing.transform.rotationDegrees).toBe(degrees);
      expect(room(line)).toBeCloseTo(width, 0);
      expect(centre(line, drawing).x).toBeCloseTo(width / 2, 0);
      expect(centre(line, drawing).y).toBeCloseTo(height / 2, 0);
    }
  });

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
