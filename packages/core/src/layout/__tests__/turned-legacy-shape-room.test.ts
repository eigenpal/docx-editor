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

async function placed(run: string, mode?: number, alone = false) {
  const runs = alone ? run : `${text('A')}${run}${text('B')}`;
  const layout = await layOutFixture({
    float: {},
    blocks: `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${runs}</w:p>`,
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

  for (const alone of [false, true]) {
    test(`a shape that leaves its extent only at the top adds no blank space ${alone ? 'alone on its line' : 'beside text'}`, async () => {
      // An open triangle that points down: turned 30 degrees, its upper right corner leaves the
      // extent at the top, and no corner leaves it at the bottom.
      const triangle = (turn: string) =>
        pict(
          `<v:shape style="${style(turn)}" coordsize="21600,21600" path="m0,0l10800,21600,21600,0e" filled="f" strokeweight="2pt"/>`
        );
      const upright = await placed(triangle(''), 15, alone);
      const modern = await placed(triangle('rotation:30'), 15, alone);
      const old = await placed(triangle('rotation:30'), 12, alone);
      expect(old.line.baseline).toBeCloseTo(modern.line.baseline, 4);
      expect(old.line.box.height).toBeCloseTo(modern.line.box.height, 4);
      expect(old.line.baseline).toBeLessThan(HEIGHT * 1.5);
      // Without a mode the shape paints lower by its reach past the top, and the line stays.
      const middle = (drawing: InlineDrawingRecord) =>
        drawing.geometry.contentBounds.y + drawing.geometry.contentBounds.height / 2;
      const past = modern.line.baseline - upright.line.baseline;
      expect(past).toBeGreaterThan(20);
      expect(middle(old.drawing) - middle(modern.drawing)).toBeCloseTo(past, 0);
    });
  }

  test('a group takes the room that its members cover', async () => {
    const group = (turn: string, members: string) =>
      pict(`<v:group style="${style(turn)}" coordsize="120,80">${members}</v:group>`);
    const member = (left: number, top: number, width: number, height: number) =>
      `<v:rect style="position:absolute;left:${left};top:${top};width:${width};height:${height}" stroked="f" fillcolor="#ddeeff"/>`;
    const halves = member(0, 0, 60, 80) + member(60, 0, 60, 80);
    const middle = member(40, 20, 20, 40) + member(60, 20, 20, 40);
    for (const degrees of [30, 90]) {
      const box = turnedBox(degrees);
      const extent = degrees === 90 ? HEIGHT : WIDTH;
      const full = await placed(group(`rotation:${degrees}`, halves), 15);
      expect(room(full.line)).toBeCloseTo(Math.max(extent, box.width), 0);
      const part = await placed(group(`rotation:${degrees}`, middle), 15);
      expect(room(part.line)).toBeCloseTo(extent, 0);
    }
  });

  test('a turned text box takes its whole turned box', async () => {
    const box = (turn: string) =>
      pict(
        `<v:rect style="${style(turn)}" stroked="f"><v:textbox><w:txbxContent><w:p>${text('In')}</w:p></w:txbxContent></v:textbox></v:rect>`
      );
    for (const [mode, degrees, extent] of [
      [15, 30, [WIDTH, HEIGHT]],
      [15, 90, [HEIGHT, WIDTH]],
      [12, 30, [WIDTH, HEIGHT]],
      [12, 90, [WIDTH, HEIGHT]],
    ] as const) {
      const { line, drawing } = await placed(box(`rotation:${degrees}`), mode);
      const covered = turnedBox(degrees);
      expect(drawing.textboxStory).toBeTruthy();
      expect(room(line)).toBeCloseTo(Math.max(extent[0], covered.width), 0);
      expect(line.box.height).toBeGreaterThanOrEqual(Math.max(extent[1], covered.height) - 0.5);
      expect(line.box.height).toBeLessThan(Math.max(extent[1], covered.height) + 10);
      // The turned box is in the middle of its room; in mode 12 the unturned extent is at the
      // bottom right of the room, so the turned box can reach below the baseline.
      const middle = centre(line, drawing);
      const width = Math.max(extent[0], covered.width);
      const height = Math.max(extent[1], covered.height);
      expect(middle.x).toBeCloseTo(mode === 12 ? width - WIDTH / 2 : width / 2, 0);
      expect(middle.y).toBeCloseTo(mode === 12 ? HEIGHT / 2 : height / 2, 0);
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
