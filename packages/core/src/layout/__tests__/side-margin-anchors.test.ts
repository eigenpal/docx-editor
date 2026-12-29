// A floating picture positioned from a side margin of the page (`wp:anchor`, CT_Anchor,
// ECMA-376 Part 1, 20.4.2.3; `wp:positionH`, CT_PosH, 20.4.2.10). `leftMargin` and
// `rightMargin` (ST_RelFromH, 20.4.3.4) are bands of the sheet, from its edge to the margin.
// `wp:align` (20.4.2.1, ST_AlignH, 20.4.3.1) aligns the picture in the band, and `wp:posOffset`
// (20.4.2.12, ST_PositionOffset, 20.4.3.3) measures from the band's left edge.
// Every position below is measured from the left edge of the sheet.

import { describe, expect, test } from 'bun:test';
import {
  align,
  layOutTurnedFloat,
  lineLeft,
  lineRight,
  linesAcross,
  offset,
  type DocumentOptions,
  type FloatOptions,
  type SectionOptions,
} from './turned-float-fixture.ts';

const NONE = '<wp:wrapNone/>';
const PICTURE: FloatOptions = {
  kind: 'picture',
  rot: 0,
  size: { width: 10, height: 10 },
  wrap: NONE,
};
/** A Letter page with a 90pt left and a 36pt right margin. */
const LETTER: SectionOptions = { pageWidth: 612, leftMargin: 90, rightMargin: 36 };

async function pageX(
  horizontal: string,
  options: Partial<DocumentOptions> & { readonly section?: SectionOptions } = {}
): Promise<number> {
  const { page, drawing } = await layOutTurnedFloat({
    mode: 15,
    ...options,
    float: { ...PICTURE, horizontal, ...options.float },
    section: { ...LETTER, ...options.section },
  });
  const story = options.story === 'header' ? page.header!.box : page.contentBox;
  return story.x - page.box.x + drawing.x;
}

describe('a picture positioned from a side margin', () => {
  for (const mode of [14, 15]) {
    test(`alignments and offsets resolve in the margin band (mode ${mode})`, async () => {
      for (const [frame, value, x] of [
        ['leftMargin', 'left', 0],
        ['leftMargin', 'center', 40],
        ['leftMargin', 'right', 80],
        ['leftMargin', 0, 0],
        ['leftMargin', 3, 3],
        ['rightMargin', 'left', 576],
        ['rightMargin', 'center', 589],
        ['rightMargin', 'right', 602],
        ['rightMargin', 0, 576],
        ['rightMargin', 3, 579],
        ['rightMargin', -24, 552],
      ] as const) {
        const position =
          typeof value === 'string' ? align('H', frame, value) : offset('H', frame, value);
        for (const secondPage of [false, true])
          expect(await pageX(position, { mode, section: { secondPage } })).toBeCloseTo(x, 5);
      }
    });

    test(`inside and outside swap on even pages (mode ${mode})`, async () => {
      for (const [frame, value, odd, even] of [
        ['leftMargin', 'inside', 0, 80],
        ['leftMargin', 'outside', 80, 0],
        ['rightMargin', 'inside', 576, 602],
        ['rightMargin', 'outside', 602, 576],
      ] as const) {
        const position = align('H', frame, value);
        expect(await pageX(position, { mode })).toBeCloseTo(odd, 5);
        expect(await pageX(position, { mode, section: { secondPage: true } })).toBeCloseTo(even, 5);
      }
    });
  }

  test('mirrored margins swap the band widths on an even page', async () => {
    const section: SectionOptions = { mirrorMargins: true, secondPage: true };
    // Page 2 has a 36pt left and a 90pt right margin.
    for (const [frame, value, x] of [
      ['leftMargin', 'left', 0],
      ['leftMargin', 'center', 13],
      ['leftMargin', 'right', 26],
      ['leftMargin', 'inside', 26],
      ['rightMargin', 'left', 522],
      ['rightMargin', 'center', 562],
      ['rightMargin', 'right', 602],
      ['rightMargin', 'outside', 522],
    ] as const)
      expect(await pageX(align('H', frame, value), { section })).toBeCloseTo(x, 5);
    expect(await pageX(offset('H', 'rightMargin', 3), { section })).toBeCloseTo(525, 5);
  });

  test('a gutter widens the left band', async () => {
    const section: SectionOptions = { leftMargin: 60, gutter: 30 };
    expect(await pageX(align('H', 'leftMargin', 'right'), { section })).toBeCloseTo(80, 5);
    expect(await pageX(align('H', 'rightMargin', 'left'), { section })).toBeCloseTo(576, 5);
  });

  test('the right band stays at the sheet edge in a section with columns', async () => {
    const section: SectionOptions = { columns: 2 };
    expect(await pageX(align('H', 'rightMargin', 'left'), { section })).toBeCloseTo(576, 5);
    expect(await pageX(align('H', 'rightMargin', 'right'), { section })).toBeCloseTo(602, 5);
    expect(await pageX(offset('H', 'rightMargin', -24), { section })).toBeCloseTo(552, 5);
  });

  test('a header picture uses the same bands', async () => {
    const story = 'header';
    expect(await pageX(align('H', 'leftMargin', 'center'), { story })).toBeCloseTo(40, 5);
    expect(await pageX(align('H', 'rightMargin', 'center'), { story })).toBeCloseTo(589, 5);
    expect(await pageX(offset('H', 'rightMargin', 3), { story })).toBeCloseTo(579, 5);
  });

  // A header paragraph flows in a story box that is not a table cell (`w:hdr`, CT_HdrFtr,
  // 17.10.4), so `inside` and `outside` align in the sheet bands there too.
  for (const mode of [14, 15])
    for (const mirrorMargins of [false, true])
      test(`inside and outside in a header (mode ${mode}, mirrored ${mirrorMargins})`, async () => {
        // With mirrored margins, page 2 has a 36pt left and a 90pt right margin.
        for (const [frame, value, odd, even] of [
          ['leftMargin', 'inside', 0, mirrorMargins ? 26 : 80],
          ['leftMargin', 'outside', 80, 0],
          ['rightMargin', 'inside', 576, 602],
          ['rightMargin', 'outside', 602, mirrorMargins ? 522 : 576],
        ] as const) {
          const at = (secondPage: boolean) =>
            pageX(align('H', frame, value), {
              mode,
              story: 'header',
              section: { mirrorMargins, secondPage },
            });
          expect(await at(false)).toBeCloseTo(odd, 5);
          expect(await at(true)).toBeCloseTo(even, 5);
        }
      });

  test('inside and outside in a table cell keep the edges of the cell', async () => {
    const at = (value: string, secondPage: boolean) =>
      pageX(align('H', 'leftMargin', value), { story: 'cell', section: { secondPage } });
    const inside = await at('inside', false);
    const outside = await at('outside', false);
    // The cell is 450pt wide and the picture is 10pt wide.
    expect(outside - inside).toBeCloseTo(440, 5);
    expect(inside).toBeGreaterThan(80);
  });

  test('a picture that a cell anchors but does not lay out uses the sheet bands', async () => {
    // Mode 14 honors layoutInCell="0" (20.4.2.3).
    const options = {
      mode: 14,
      story: 'cell',
      float: { ...PICTURE, layoutInCell: false },
    } as const;
    const at = (horizontal: string) =>
      pageX(horizontal, { ...options, float: { ...options.float, horizontal } });
    expect(await at(align('H', 'leftMargin', 'right'))).toBeCloseTo(80, 5);
    expect(await at(align('H', 'rightMargin', 'left'))).toBeCloseTo(576, 5);
  });
});

describe('text beside a wrapped picture in a side margin', () => {
  const wrapped = (horizontal: string, distance: number) =>
    layOutTurnedFloat({
      mode: 15,
      section: LETTER,
      float: {
        ...PICTURE,
        horizontal,
        size: { width: 10, height: 40 },
        wrap: '<wp:wrapSquare wrapText="bothSides"/>',
        dist: { t: 0, b: 0, l: distance, r: distance },
      },
    });

  test('a picture inside the band leaves the text alone', async () => {
    for (const horizontal of [align('H', 'rightMargin', 'left'), align('H', 'leftMargin', 'right')])
      for (const line of (await wrapped(horizontal, 0)).lines) {
        expect(lineLeft(line)).toBeCloseTo(0, 5);
        expect(line.box.width).toBeCloseTo(486, 5);
      }
  });

  test('a negative offset moves the picture into the text, which wraps before it', async () => {
    const { drawing, lines } = await wrapped(offset('H', 'rightMargin', -24), 6);
    // The text area is 486pt wide, so the picture starts at 462pt and the text ends 6pt before.
    expect(drawing.x).toBeCloseTo(462, 5);
    const beside = linesAcross(lines, 0, 40);
    expect(beside.length).toBeGreaterThan(0);
    for (const line of beside) expect(lineRight(line)).toBeLessThanOrEqual(456);
    const below = lines.filter((line) => line.box.y >= 48);
    expect(Math.max(...below.map(lineRight))).toBeGreaterThan(456);
  });
});
