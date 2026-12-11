// Radical geometry: `m:rad` (CT_Rad, ISO/IEC 29500-1 22.1.2.88) with an optional degree
// (`m:deg`, CT_OMathArg, 22.1.2.26).
import { expect, test } from 'bun:test';
import {
  OFFICE_MATH_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  projectOmmlEquation,
  readOoxmlPart,
  type OoxmlGenericElementNode,
} from '@docx-editor.dev/core/store';
import {
  createEquationLayouter,
  layoutEquation,
  type EquationGeometry,
} from '../equation-layout.ts';
import { equationInk } from '../equation-ink.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { resolveRunStyle } from '../run-style.ts';
import type { TextMeasurer } from '../semantic-records.ts';

// A math face whose font box reaches far above and below its glyphs, as Latin Modern Math
// and other TeX-derived faces do. Its radical sign hangs below the baseline, with its top
// just above it. Lowercase letters reach 0.45 em, and digits and `b` reach 0.7 em.
const tall = createFixedMeasurer(6, 30);
const SIGN_TOP = 0.04;
const SIGN_BOTTOM = 0.96;
const texFace: TextMeasurer = {
  ...tall,
  textOutline: (text, style) => {
    const em = style.fontSizePt;
    const sign = text === '√';
    const tallGlyph = /[0-9bdhkl]/u.test(text);
    return {
      path: null,
      ink: {
        left: 0,
        top: -em * (sign ? SIGN_TOP : tallGlyph ? 0.7 : 0.45),
        right: tall.measure(text, style),
        bottom: sign ? em * SIGN_BOTTOM : 0,
      },
    };
  },
};

const RULE_THICKNESS = 133 / 2048;
const INLINE_GAP = (1.25 * 133) / 2048;
// One rule thickness and a quarter of the lowercase height of the default math face.
const DISPLAY_GAP = (133 + 976 / 4) / 2048;

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;

function layout(
  body: string,
  sizePt: number,
  measurer: TextMeasurer,
  display = false
): EquationGeometry {
  const read = readOoxmlPart(
    `<m:oMath xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}">${body}</m:oMath>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const projection = projectOmmlEquation(read.part.root as OoxmlGenericElementNode);
  if (!projection) throw new Error('missing projection');
  const style = Object.freeze({ ...resolveRunStyle([]), fontSizePt: sizePt });
  return display
    ? createEquationLayouter(measurer)(projection, style, { display: true }).geometry
    : layoutEquation(projection, measurer, style).geometry;
}

function radical(geometry: EquationGeometry) {
  if (geometry.kind === 'radical') return geometry;
  if (geometry.kind === 'row') {
    for (const item of geometry.items) {
      const found = radicalOrNull(item);
      if (found) return found;
    }
  }
  throw new Error(`expected a radical, got ${geometry.kind}`);
}

function radicalOrNull(geometry: EquationGeometry) {
  return geometry.kind === 'radical' ? geometry : null;
}

const squareRoot = (body: string) =>
  `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${body}</m:e></m:rad>`;

/** Ink extents of a child of `parent`, as y values in the parent's box. */
function inkBand(child: EquationGeometry, measurer: TextMeasurer) {
  const ink = equationInk(child, measurer);
  const baseline = child.box.y + child.baseline;
  return { top: baseline - ink.ascent, bottom: baseline + ink.descent };
}

// The sign must grow over these radicands, so the gap keeps its least value.
test.each([
  ['a superscript', `<m:sSup><m:e>${run('b')}</m:e><m:sup>${run('2')}</m:sup></m:sSup>`],
  ['a fraction', `<m:f><m:num>${run('a')}</m:num><m:den>${run('c')}</m:den></m:f>`],
] as const)('the rule over %s keeps its gap from the ink, not from the font box', (_name, body) => {
  const size = 24;
  const geometry = radical(layout(squareRoot(body), size, texFace));
  const radicand = inkBand(geometry.radicand, texFace);
  expect(geometry.bar.height).toBeCloseTo(RULE_THICKNESS * size, 6);
  // The rule sits one inline gap above the highest ink of the radicand.
  expect(radicand.top - (geometry.bar.y + geometry.bar.height)).toBeCloseTo(INLINE_GAP * size, 6);
});

test.each([
  ['a letter', run('x')],
  ['a superscript', `<m:sSup><m:e>${run('b')}</m:e><m:sup>${run('2')}</m:sup></m:sSup>`],
  ['a fraction', `<m:f><m:num>${run('a')}</m:num><m:den>${run('c')}</m:den></m:f>`],
] as const)(
  'the radical sign over %s reaches the rule and the bottom of the radicand',
  (_name, body) => {
    const geometry = radical(layout(squareRoot(body), 24, texFace));
    const sign = inkBand(geometry.sign, texFace);
    const radicand = inkBand(geometry.radicand, texFace);
    // The top of the sign meets the top of the rule.
    expect(sign.top).toBeCloseTo(geometry.bar.y, 6);
    // The sign covers the radicand from the rule down to its lowest ink.
    expect(sign.bottom).toBeGreaterThanOrEqual(radicand.bottom - 1e-6);
    // The rule starts where the sign ends.
    expect(geometry.bar.x).toBeCloseTo(geometry.sign.box.x + geometry.sign.box.width, 6);
  }
);

test('a sign taller than the radicand splits its extra height above and below', () => {
  const size = 24;
  const geometry = radical(layout(squareRoot(run('x')), size, texFace));
  const sign = inkBand(geometry.sign, texFace);
  const radicand = inkBand(geometry.radicand, texFace);
  // The 1 em sign is taller than 0.45 em of ink, the gap, and the rule, so it keeps its size.
  expect(sign.bottom - sign.top).toBeCloseTo((SIGN_TOP + SIGN_BOTTOM) * size, 6);
  const extraAbove = radicand.top - (geometry.bar.y + geometry.bar.height) - INLINE_GAP * size;
  const extraBelow = sign.bottom - radicand.bottom;
  expect(extraAbove).toBeGreaterThan(0);
  expect(extraAbove).toBeCloseTo(extraBelow, 6);
});

test('the box holds the rule and the radicand, but not the empty font box above the sign', () => {
  const size = 24;
  const geometry = radical(layout(squareRoot(run('x')), size, texFace));
  // The rule and the space above it are inside the box.
  expect(geometry.bar.y).toBeGreaterThanOrEqual(0);
  // The radicand keeps its font box, so the line around it keeps its height.
  expect(geometry.radicand.box.y).toBeCloseTo(0, 6);
  expect(geometry.box.height).toBeCloseTo(geometry.radicand.box.height, 6);
});

test('a display equation keeps the display gap between the radicand ink and the rule', () => {
  const size = 24;
  const body = `<m:f><m:num>${run('a')}</m:num><m:den>${run('c')}</m:den></m:f>`;
  const geometry = radical(layout(squareRoot(body), size, texFace, true));
  const radicand = inkBand(geometry.radicand, texFace);
  expect(radicand.top - (geometry.bar.y + geometry.bar.height)).toBeCloseTo(DISPLAY_GAP * size, 6);
  const sign = inkBand(geometry.sign, texFace);
  expect(sign.top).toBeCloseTo(geometry.bar.y, 6);
});

test('the degree hangs from the top of the rule and stays inside the box', () => {
  const geometry = radical(
    layout(`<m:rad><m:deg>${run('3')}</m:deg><m:e>${run('x')}</m:e></m:rad>`, 24, texFace)
  );
  const degree = geometry.degree!;
  expect(degree.box.y).toBeCloseTo(geometry.bar.y, 6);
  expect(degree.box.y + degree.box.height).toBeLessThanOrEqual(geometry.box.height + 1e-6);
  // The sign starts after the part of the degree that sits before it.
  expect(geometry.sign.box.x).toBeGreaterThan(0);
});

test('a measurer without glyph ink places the sign and the rule from font boxes', () => {
  const size = 24;
  const geometry = radical(layout(squareRoot(run('x')), size, tall));
  const radicandTop = geometry.radicand.box.y;
  // The rule keeps the inline gap above the font box of the radicand.
  expect(radicandTop - (geometry.bar.y + geometry.bar.height)).toBeGreaterThanOrEqual(
    INLINE_GAP * size - 1e-6
  );
  // The font box of the sign stands in for its ink: its top meets the top of the rule, and
  // it reaches the bottom of the radicand font box.
  const sign = inkBand(geometry.sign, tall);
  expect(sign.top).toBeCloseTo(geometry.bar.y, 6);
  expect(sign.bottom).toBeGreaterThanOrEqual(
    geometry.radicand.box.y + geometry.radicand.box.height - 1e-6
  );
  expect(sign.bottom).toBeLessThanOrEqual(geometry.box.height + 1e-6);
});
