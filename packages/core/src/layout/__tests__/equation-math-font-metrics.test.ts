// Delimiter and stacked n-ary geometry across math faces: `m:d` (CT_D, ISO/IEC 29500-1
// 22.1.2.24) with `m:shp` (CT_Shp, ST_Shp, 22.1.2.97), and `m:nary` (CT_Nary, 22.1.2.70) with
// `m:limLoc` (CT_LimLoc, ST_LimLoc, 22.1.2.53).
import { describe, expect, test } from 'bun:test';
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

// A math face with a tall font box (ascent + lineGap = 1.006 em, total = 1.2 em) and a full
// 1 em delimiter glyph (0.75 em above the baseline, 0.25 em below), matching Latin Modern Math.
const tallBox: TextMeasurer = {
  measure: (text, style) => Array.from(text).length * style.fontSizePt * 0.5,
  lineMetrics: (style) => ({
    height: style.fontSizePt * 1.2,
    baseline: style.fontSizePt * 1.006,
  }),
};

const texFace: TextMeasurer = {
  ...tallBox,
  textOutline: (text, style) => {
    const em = style.fontSizePt;
    if (/^[()[\]{}|]$/u.test(text)) {
      return {
        path: null,
        ink: { left: 0, top: -em * 0.75, right: tallBox.measure(text, style), bottom: em * 0.25 },
      };
    }
    if (text === '∑' || text === '∏') {
      return {
        path: null,
        ink: { left: 0, top: -em * 0.75, right: tallBox.measure(text, style), bottom: em * 0.25 },
      };
    }
    const tallGlyph = /[0-9A-Zbdhkl]/u.test(text.normalize('NFKD'));
    const descender = /[gjpqy]/u.test(text.normalize('NFKD'));
    return {
      path: null,
      ink: {
        left: 0,
        top: -em * (tallGlyph ? 0.68 : 0.44),
        right: tallBox.measure(text, style),
        bottom: em * (descender ? 0.22 : 0),
      },
    };
  },
};

const em = (units: number) => units / 2048;
const MATH_AXIS = em(585);
const UPPER_LIMIT_RISE_MIN = em(500);
const UPPER_LIMIT_GAP_MIN = em(133);
const LOWER_LIMIT_DROP_MIN = em(1240);
const LOWER_LIMIT_GAP_MIN = em(133);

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

/** Ink extents of `child` in its parent's coordinate space (y downward from top). */
function inkBand(child: EquationGeometry, measurer: TextMeasurer) {
  const ink = equationInk(child, measurer);
  const baseline = child.box.y + child.baseline;
  return { top: baseline - ink.ascent, bottom: baseline + ink.descent };
}

describe('m:d already-tall fence placement', () => {
  const delimited = (properties: string, body: string) =>
    `<m:d>${properties}<m:e>${body}</m:e></m:d>`;

  test('shifts an unstretched matched delimiter to cover a tall superscript', () => {
    const body = `<m:sSup><m:e>${run('x')}</m:e><m:sup><m:sSup><m:e>${run('2')}</m:e><m:sup>${run('n')}</m:sup></m:sSup></m:sup></m:sSup>`;
    const geometry = layout(delimited('<m:dPr><m:shp m:val="match"/></m:dPr>', body), 20, texFace);
    if (geometry.kind !== 'delimiter') throw new Error(`expected delimiter, got ${geometry.kind}`);
    const content = inkBand(geometry.items[0]!, texFace);
    for (const fence of geometry.fences) {
      expect(fence.stretch).toBeUndefined();
      const drawn = inkBand(fence, texFace);
      expect(drawn.top).toBeLessThanOrEqual(content.top + 1e-6);
      expect(drawn.bottom).toBeGreaterThanOrEqual(content.bottom - 1e-6);
      // Extra height splits evenly above and below the content ink.
      expect(content.top - drawn.top).toBeCloseTo(drawn.bottom - content.bottom, 6);
    }
  });

  test('shifts an unstretched matched delimiter to cover a deep subscript', () => {
    const body = `<m:sSub><m:e>${run('x')}</m:e><m:sub><m:sSub><m:e>${run('y')}</m:e><m:sub>${run('1')}</m:sub></m:sSub></m:sub></m:sSub>`;
    const geometry = layout(delimited('<m:dPr><m:shp m:val="match"/></m:dPr>', body), 20, texFace);
    if (geometry.kind !== 'delimiter') throw new Error(`expected delimiter, got ${geometry.kind}`);
    const content = inkBand(geometry.items[0]!, texFace);
    for (const fence of geometry.fences) {
      expect(fence.stretch).toBeUndefined();
      const drawn = inkBand(fence, texFace);
      expect(drawn.top).toBeLessThanOrEqual(content.top + 1e-6);
      expect(drawn.bottom).toBeGreaterThanOrEqual(content.bottom - 1e-6);
    }
  });

  test('does not shift a matched delimiter when the measurer reports no glyph ink', () => {
    const body = `<m:sSup><m:e>${run('x')}</m:e><m:sup>${run('2')}</m:sup></m:sSup>`;
    const geometry = layout(
      delimited('<m:dPr><m:shp m:val="match"/></m:dPr>', body),
      20,
      createFixedMeasurer(6, 14)
    );
    if (geometry.kind !== 'delimiter') throw new Error(`expected delimiter, got ${geometry.kind}`);
    for (const fence of geometry.fences) {
      expect(fence.box.y + fence.baseline).toBeCloseTo(geometry.baseline, 6);
    }
  });
});

describe('m:nary non-grown stacked limits', () => {
  const sum = (lower: string, upper: string, body = run('x')) =>
    `<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>${lower}</m:sub><m:sup>${upper}</m:sup><m:e>${body}</m:e></m:nary>`;

  test('places stacked limits from glyph ink, not from font boxes', () => {
    const size = 20;
    const geometry = layout(sum(run('i'), run('n')), size, texFace, true);
    if (geometry.kind !== 'nary') throw new Error(`expected nary, got ${geometry.kind}`);
    expect(geometry.grown).toBeUndefined();
    const op = inkBand(geometry.operator, texFace);
    const upper = inkBand(geometry.upperLimit!, texFace);
    const lower = inkBand(geometry.lowerLimit!, texFace);
    // Operator ink centres on the math axis.
    expect(geometry.baseline - (op.top + op.bottom) / 2).toBeCloseTo(MATH_AXIS * size, 6);
    // Upper limit baseline sits at least UPPER_LIMIT_RISE_MIN above operator ink top.
    const upperBaseline = geometry.upperLimit!.box.y + geometry.upperLimit!.baseline;
    expect(op.top - upperBaseline).toBeCloseTo(UPPER_LIMIT_RISE_MIN * size, 6);
    expect(op.top - upper.bottom).toBeGreaterThanOrEqual(UPPER_LIMIT_GAP_MIN * size - 1e-6);
    // Lower limit baseline sits at least LOWER_LIMIT_DROP_MIN below operator ink bottom.
    const lowerBaseline = geometry.lowerLimit!.box.y + geometry.lowerLimit!.baseline;
    expect(lowerBaseline - op.bottom).toBeCloseTo(LOWER_LIMIT_DROP_MIN * size, 6);
    expect(lower.top - op.bottom).toBeGreaterThanOrEqual(LOWER_LIMIT_GAP_MIN * size - 1e-6);
  });

  test('pushes a deep upper limit up and a tall lower limit down to keep the ink gap', () => {
    const size = 20;
    const deepUpper = `<m:f><m:num>${run('1')}</m:num><m:den>${run('y')}</m:den></m:f>`;
    const tallLower = `<m:f><m:num>${run('H')}</m:num><m:den>${run('2')}</m:den></m:f>`;
    const geometry = layout(sum(tallLower, deepUpper), size, texFace, true);
    if (geometry.kind !== 'nary') throw new Error(`expected nary, got ${geometry.kind}`);
    const op = inkBand(geometry.operator, texFace);
    const upper = inkBand(geometry.upperLimit!, texFace);
    const lower = inkBand(geometry.lowerLimit!, texFace);
    expect(op.top - upper.bottom).toBeCloseTo(UPPER_LIMIT_GAP_MIN * size, 6);
    expect(lower.top - op.bottom).toBeCloseTo(LOWER_LIMIT_GAP_MIN * size, 6);
  });

  test('falls back to non-overlapping font boxes when the measurer reports no glyph ink', () => {
    const geometry = layout(sum(run('i'), run('n')), 20, tallBox, true);
    if (geometry.kind !== 'nary') throw new Error(`expected nary, got ${geometry.kind}`);
    expect(geometry.upperLimit!.box.y + geometry.upperLimit!.box.height).toBeLessThanOrEqual(
      geometry.operator.box.y
    );
    expect(geometry.lowerLimit!.box.y).toBeGreaterThanOrEqual(
      geometry.operator.box.y + geometry.operator.box.height
    );
  });
});
