import { expect, test } from 'bun:test';
import type { FieldAwarePiece } from '../field-pieces.ts';
import {
  baselineShiftPtOf,
  DEFAULT_RUN_STYLE,
  glyphSizeFactorOf,
  runStylesEqual,
} from '../run-style.ts';
import { sizeScriptRuns } from '../script-sizing.ts';
import { sfntScriptMetrics } from '../sfnt-script-metrics.ts';
import type { TextMeasurer } from '../text-measurer.ts';
import {
  autoSpacingSfntFixture,
  autoSpacingCollectionFixture,
} from './fixtures/sfnt-auto-spacing-fixture.ts';

function setDimensions(bytes: Uint8Array, base = 0) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const os2 = view.getUint32(base + 12 + 16 + 8);
  view.setInt16(os2 + 12, 144);
  view.setInt16(os2 + 16, 16);
  view.setInt16(os2 + 20, 160);
  view.setInt16(os2 + 24, 64);
  return { view, os2 };
}

test('reduced sizes and displacements come from the selected face and direction', () => {
  const bytes = autoSpacingCollectionFixture();
  setDimensions(bytes, 20);
  setDimensions(bytes, new DataView(bytes.buffer).getUint32(16));
  expect(sfntScriptMetrics(bytes, 0)).toEqual({
    superscript: { sizeEm: 160 / 256, offsetEm: 64 / 256 },
    subscript: { sizeEm: 144 / 256, offsetEm: 16 / 256 },
  });
  expect(sfntScriptMetrics(bytes, 1)?.superscript?.sizeEm).toBe(160 / 2048);
  expect(sfntScriptMetrics(bytes, 2)).toBeNull();
});

test('reject truncated tables, invalid em sizes, and invalid dimensions independently', () => {
  const bytes = autoSpacingSfntFixture();
  const { view, os2 } = setDimensions(bytes);
  expect(sfntScriptMetrics(bytes.subarray(0, os2 + 24), 0)).toBeNull();
  expect(sfntScriptMetrics(autoSpacingSfntFixture(128, 0), 0)).toBeNull();
  for (const [field, value] of [
    [20, 0],
    [20, 256],
    [24, -1],
    [24, 257],
  ] as const) {
    setDimensions(bytes);
    view.setInt16(os2 + field, value);
    expect(sfntScriptMetrics(bytes, 0)?.superscript).toBeUndefined();
    expect(sfntScriptMetrics(bytes, 0)?.subscript?.sizeEm).toBe(144 / 256);
  }
  view.setUint32(12 + 16 + 8, 0xfffffff0);
  expect(sfntScriptMetrics(bytes, 0)).toBeNull();
});

const measurer: TextMeasurer = {
  scriptMetrics: (style) =>
    style.fontFamily === 'Label'
      ? { sizeEm: 0.6, offsetEm: 0.2 }
      : { sizeEm: 1331 / 2048, offsetEm: 0.48 },
  measure: (text, style) => text.length * 0.5 * style.fontSizePt * glyphSizeFactorOf(style),
  lineMetrics: () => ({ height: 15, baseline: 12 }),
};
function raised(text: string, fontSizePt = 12): FieldAwarePiece {
  return {
    text,
    props: [],
    start: 0,
    end: text.length,
    style: { ...DEFAULT_RUN_STYLE, fontSizePt, verticalAlign: 'superscript' },
  };
}

test('the selected font slot sets the half-point size and adds the explicit position once', () => {
  const source = raised('X', 15);
  const style = { ...source.style, baselineShiftPt: 1.5, fontFamilyEastAsia: 'Label' };
  const regular = { ...source, style };
  const items = sizeScriptRuns([regular, { ...regular, fontSlot: 'eastAsia' }], measurer);
  expect(glyphSizeFactorOf(items[0]!.style) * 15).toBeCloseTo(9.5, 6);
  expect(glyphSizeFactorOf(items[1]!.style) * 15).toBeCloseTo(9, 6);
  expect(baselineShiftPtOf(items[1]!.style)).toBe(4.5);
  expect(runStylesEqual(items[0]!.style, items[1]!.style)).toBe(false);
  expect(regular.style.scriptMetrics).toBeUndefined();
  expect(glyphSizeFactorOf(regular.style)).toBe(0.65);
});

test('ordinary runs and missing face metrics reuse the projected pieces', () => {
  const normal = [{ ...raised('X'), style: DEFAULT_RUN_STYLE }];
  expect(sizeScriptRuns(normal, measurer)).toBe(normal);
  const missing = [raised('X')];
  expect(sizeScriptRuns(missing, { ...measurer, scriptMetrics: () => undefined })).toBe(missing);
  const lowered = {
    ...raised('X'),
    style: { ...raised('X').style, verticalAlign: 'subscript' as const },
  };
  expect(baselineShiftPtOf(sizeScriptRuns([lowered], measurer)[0]!.style)).toBe(-1);
});

test('both ends of a note reserve the complete mark while literal digits stay fractional', () => {
  for (const direction of ['to-note', 'to-body'] as const) {
    const noteNav = { scopeId: 'footnote:1', direction };
    const pieces = sizeScriptRuns(
      [
        raised('1'),
        { ...raised('1'), noteNav },
        { ...raised('1'), noteNav, measureText: '99' },
        { ...raised('*'), noteNav },
        { ...raised('†'), noteNav },
        { ...raised('1'), noteNav, style: { ...DEFAULT_RUN_STYLE, fontSizePt: 8 } },
      ],
      { ...measurer, hasMeasurableFont: () => true }
    );
    expect(pieces[0]!.noteAdvancePt).toBeUndefined();
    expect(measurer.measure('1', pieces[0]!.style)).toBe(4);
    expect(pieces[1]!.noteAdvancePt).toBeCloseTo(4.08, 6);
    expect(pieces[2]!.noteAdvancePt).toBeCloseTo(8.16, 6);
    expect(pieces[3]!.noteAdvancePt).toBeCloseTo(3.84, 6);
    expect(pieces[4]!.noteAdvancePt).toBeCloseTo(4.08, 6);
    expect(pieces[5]!.noteAdvancePt).toBeCloseTo(4.08, 6);
  }
});

test('custom note spacing, scaling, and long displays keep their normal measurement', () => {
  const note = { ...raised('1'), noteNav: { scopeId: 'endnote:1', direction: 'to-body' as const } };
  const pieces = sizeScriptRuns(
    [
      { ...note, style: { ...note.style, characterSpacingPt: 1 } },
      { ...note, style: { ...note.style, horizontalScalePercent: 80 } },
      { ...note, measureText: '9'.repeat(100) },
      { ...note, text: '1.' },
    ],
    measurer
  );
  for (const piece of pieces) expect(piece.noteAdvancePt).toBeUndefined();
});
