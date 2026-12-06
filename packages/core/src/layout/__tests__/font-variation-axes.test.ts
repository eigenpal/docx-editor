import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  FontResolutionError,
  HARFBUZZ_SHAPING_LIBRARY,
  createFontResourceSnapshot,
  createHarfBuzzTextShaper,
  createShapingEnvironment,
  harfBuzzFontValidator,
  initializeHarfBuzz,
  sha256FontBytes,
  DEFAULT_RUN_STYLE,
  type FontRequest,
  type HarfBuzzFaceCacheEvent,
  type ResolvedFont,
  type ShapeInput,
} from '../index.ts';
import {
  MAX_VARIATION_AXES,
  browserMeasuredFaceReason,
  fontVariationCoordinates,
  readFontVariationAxes,
  variableFaceIsBold,
  type FontVariationAxis,
} from '../font-variation-axes.ts';
import { browserMeasuredFaceOf } from '../browser-measured-face.ts';
import { isSyntheticBold } from '../synthetic-bold.ts';
import { fvarTable, withTables } from './sfnt-test-tables.ts';

await initializeHarfBuzz();

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`./fixtures/fonts/${name}`, import.meta.url)));

// Synthetic face (fixtures/fonts/README.md): letters advance 500 units at wght 100, 650 at 400,
// 800 at 700, on a 1000-unit em. The default instance is wght 100.
const variableBytes = fixture('variable-weight.ttf');
const staticBytes = fixture('DejaVuSans.ttf');
const FAMILY = 'Variable Weight Test';

const face = (weight: number, style: 'normal' | 'italic' = 'normal'): FontRequest => ({
  family: FAMILY,
  weight,
  style,
});

function resolveAll(bytes: Uint8Array, requests: readonly FontRequest[]): ResolvedFont[] {
  const snapshot = createFontResourceSnapshot({
    epoch: 1,
    maxFontBytes: 2_000_000,
    resources: requests.map((request) => ({
      request,
      id: `${request.family}-${request.weight}-${request.style}`,
      bytes,
      hash: sha256FontBytes(bytes),
      faceIndex: 0,
    })),
    validateFont: harfBuzzFontValidator,
  });
  return requests.map((request) => {
    const resolved = snapshot.resolve(request);
    if (resolved instanceof FontResolutionError) throw resolved;
    return resolved;
  });
}

const input = (text: string, font: ResolvedFont): ShapeInput => ({
  text,
  fontSizeHalfPoints: 24,
  bidiLevel: 0,
  environment: createShapingEnvironment({
    font,
    variationAxes: {},
    shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
    unicodeDataVersion: '16.0.0',
    normalization: 'none',
    script: 'Latn',
    language: 'en',
    direction: 'ltr',
    features: { kern: 1, liga: 1 },
    fallbackOrder: [],
    fixedPointScale: 1000,
    roundingMode: 'halfAwayFromZero',
  }),
});

const width = (run: { glyphs: readonly { advanceX: number }[] }): number =>
  run.glyphs.reduce((sum, glyph) => sum + glyph.advanceX, 0);

describe('readFontVariationAxes', () => {
  test('reads the axes of a variable face', () => {
    expect(readFontVariationAxes(variableBytes, 0)).toEqual([
      { tag: 'wght', min: 100, default: 100, max: 900 },
    ]);
  });

  test('a static face has no axes', () => {
    expect(readFontVariationAxes(staticBytes, 0)).toEqual([]);
  });

  test('reads fixed-point values and keeps the first of a repeated tag', () => {
    const bytes = withTables(staticBytes, {
      fvar: fvarTable([
        { tag: 'wdth', min: 62.5, default: 100, max: 112.5 },
        { tag: 'slnt', min: -12, default: 0, max: 0 },
        { tag: 'wdth', min: 50, default: 50, max: 50 },
      ]),
    });
    expect(readFontVariationAxes(bytes, 0)).toEqual([
      { tag: 'wdth', min: 62.5, default: 100, max: 112.5 },
      { tag: 'slnt', min: -12, default: 0, max: 0 },
    ]);
  });

  // Every value below is file-supplied: a malformed table reads as no axes, never as a read
  // outside the table.
  const malformed: [string, (table: Uint8Array) => Uint8Array][] = [
    ['an unknown major version', (table) => (table.set([0, 2], 0), table)],
    ['an axis array past the table end', (table) => table.slice(0, table.length - 1)],
    ['an axis array offset inside the header', (table) => (table.set([0, 8], 4), table)],
    ['an axis record smaller than 20 bytes', (table) => (table.set([0, 19], 10), table)],
    ['no axes', (table) => (table.set([0, 0], 8), table)],
    ['a truncated header', (table) => table.slice(0, 12)],
  ];
  for (const [name, corrupt] of malformed) {
    test(`reads no axes for ${name}`, () => {
      const table = corrupt(fvarTable([{ tag: 'wght', min: 100, default: 400, max: 900 }]));
      expect(readFontVariationAxes(withTables(staticBytes, { fvar: table }), 0)).toEqual([]);
    });
  }

  test('reads no axes when a default is outside its range', () => {
    const table = fvarTable([{ tag: 'wght', min: 400, default: 100, max: 900 }]);
    expect(readFontVariationAxes(withTables(staticBytes, { fvar: table }), 0)).toEqual([]);
  });

  test('caps the axis count', () => {
    const axes: FontVariationAxis[] = Array.from({ length: MAX_VARIATION_AXES + 1 }, (_, i) => ({
      tag: `x${String(i).padStart(3, '0')}`,
      min: 0,
      default: 0,
      max: 1,
    }));
    expect(readFontVariationAxes(withTables(staticBytes, { fvar: fvarTable(axes) }), 0)).toEqual(
      []
    );
    const capped = fvarTable(axes.slice(0, MAX_VARIATION_AXES));
    expect(readFontVariationAxes(withTables(staticBytes, { fvar: capped }), 0)).toHaveLength(
      MAX_VARIATION_AXES
    );
  });
});

describe('fontVariationCoordinates', () => {
  const axes = readFontVariationAxes(variableBytes, 0);

  test('sets the weight axis to the request weight, clamped to the axis', () => {
    expect(fontVariationCoordinates(axes, face(400))).toEqual([['wght', 400]]);
    expect(fontVariationCoordinates(axes, face(1000))).toEqual([['wght', 900]]);
    expect(fontVariationCoordinates(axes, face(1))).toEqual([['wght', 100]]);
  });

  test('a face without a weight axis keeps its defaults', () => {
    expect(fontVariationCoordinates([], face(700))).toEqual([]);
    const width: FontVariationAxis = { tag: 'wdth', min: 75, default: 100, max: 100 };
    expect(fontVariationCoordinates([width], face(700))).toEqual([]);
  });

  test('the instance is bold from weight 600', () => {
    expect(variableFaceIsBold(axes, 599)).toBe(false);
    expect(variableFaceIsBold(axes, 600)).toBe(true);
    expect(variableFaceIsBold([{ tag: 'wght', min: 100, default: 400, max: 500 }], 700)).toBe(
      false
    );
    expect(variableFaceIsBold([], 700)).toBeUndefined();
  });
});

describe('a variable face shapes at the instance of its request', () => {
  test('advances follow the request weight, not the default instance', () => {
    const shaper = createHarfBuzzTextShaper();
    const [thin, regular, bold] = resolveAll(variableBytes, [face(100), face(400), face(700)]);
    // 12 pt, fixed point 1000: one em is 12000.
    expect(width(shaper.shape(input('ab', thin!)))).toBe(2 * 6000);
    expect(width(shaper.shape(input('ab', regular!)))).toBe(2 * 7800);
    expect(width(shaper.shape(input('ab', bold!)))).toBe(2 * 9600);
    // The space has no variation.
    expect(width(shaper.shape(input(' ', bold!)))).toBe(3000);
  });

  test('instances of one face share its bytes but keep separate fonts', () => {
    const events: HarfBuzzFaceCacheEvent[] = [];
    let copies = 0;
    const shaper = createHarfBuzzTextShaper({
      instrumentation: {
        onFaceCacheEvent: (event) => events.push(event),
        onByteCopy: () => (copies += 1),
      },
    });
    const [regular, bold] = resolveAll(variableBytes, [face(400), face(700)]);
    expect(regular!.identity).toBe(bold!.identity);
    shaper.shape(input('a', regular!));
    shaper.shape(input('a', bold!));
    shaper.shape(input('b', regular!));
    expect(copies).toBe(1);
    expect(events.map((event) => event.kind)).toEqual(['created', 'created', 'hit']);
    expect(new Set(events.map((event) => event.identity)).size).toBe(2);
  });

  test('the byte budget counts the shared bytes of instances once', () => {
    const events: HarfBuzzFaceCacheEvent[] = [];
    const shaper = createHarfBuzzTextShaper({
      // Room for one copy of the face only.
      maxCachedFontBytes: variableBytes.byteLength,
      instrumentation: { onFaceCacheEvent: (event) => events.push(event) },
    });
    const [regular, bold] = resolveAll(variableBytes, [face(400), face(700)]);
    shaper.shape(input('a', regular!));
    shaper.shape(input('a', bold!));
    shaper.shape(input('b', regular!));
    shaper.shape(input('b', bold!));
    expect(events.map((event) => event.kind)).toEqual(['created', 'created', 'hit', 'hit']);
  });

  test('a static face keeps its identity as its cache key', () => {
    const events: HarfBuzzFaceCacheEvent[] = [];
    const shaper = createHarfBuzzTextShaper({
      instrumentation: { onFaceCacheEvent: (event) => events.push(event) },
    });
    const [font] = resolveAll(staticBytes, [
      { family: 'DejaVu Sans', weight: 400, style: 'normal' },
    ]);
    shaper.shape(input('a', font!));
    expect(events).toEqual([{ kind: 'created', identity: font!.identity }]);
  });

  test('bold synthesis follows the instance', () => {
    const [regular, bold] = resolveAll(variableBytes, [face(400), face(700)]);
    const boldStyle = { ...DEFAULT_RUN_STYLE, fontFamily: FAMILY, bold: true };
    // The 700 instance draws the bold itself. The 400 face standing in for bold does not.
    expect(isSyntheticBold(boldStyle, bold!)).toBe(false);
    expect(isSyntheticBold(boldStyle, regular!)).toBe(true);
  });
});

describe('browserMeasuredFaceReason', () => {
  const tables = (...tags: string[]) => new Set(['cmap', 'head', 'hhea', 'hmtx', 'maxp', ...tags]);
  const axis = (tag: string, value: number, min = value, max = value): FontVariationAxis => ({
    tag,
    min,
    default: value,
    max,
  });

  test('a face with shaping rules only in morx, kerx, or trak', () => {
    expect(browserMeasuredFaceReason(tables('morx'), [], face(400))).toBe('aatShaping');
    expect(browserMeasuredFaceReason(tables('mort'), [], face(400))).toBe('aatShaping');
    expect(browserMeasuredFaceReason(tables('kerx'), [], face(400))).toBe('aatShaping');
    expect(browserMeasuredFaceReason(tables('trak', 'GSUB'), [], face(400))).toBe('aatShaping');
  });

  test('a face whose OpenType tables answer as well shapes', () => {
    expect(browserMeasuredFaceReason(tables('morx', 'GSUB'), [], face(400))).toBeNull();
    expect(browserMeasuredFaceReason(tables('kerx', 'trak', 'GPOS'), [], face(400))).toBeNull();
    expect(browserMeasuredFaceReason(tables(), [], face(400))).toBeNull();
  });

  test('axes that the browser sets from size, width, or style', () => {
    expect(browserMeasuredFaceReason(tables(), [axis('opsz', 12, 8, 72)], face(400))).toBe(
      'opticalSizeAxis'
    );
    expect(browserMeasuredFaceReason(tables(), [axis('wdth', 75, 75, 100)], face(400))).toBe(
      'widthAxis'
    );
    expect(browserMeasuredFaceReason(tables(), [axis('slnt', -10, -10, 0)], face(400))).toBe(
      'slantAxis'
    );
    expect(browserMeasuredFaceReason(tables(), [axis('ital', 0, 0, 1)], face(400, 'italic'))).toBe(
      'slantAxis'
    );
  });

  test('axes whose defaults are what the browser sets shape', () => {
    const axes = [axis('wght', 400, 100, 900), axis('wdth', 100, 75, 100), axis('slnt', 0, -10, 0)];
    expect(browserMeasuredFaceReason(tables(), axes, face(700))).toBeNull();
    // A custom axis keeps its default in the browser too.
    expect(browserMeasuredFaceReason(tables(), [axis('GRAD', 0, -50, 50)], face(400))).toBeNull();
  });

  test('a pinned axis has one value, so the face shapes', () => {
    expect(browserMeasuredFaceReason(tables(), [axis('opsz', 12)], face(400))).toBeNull();
    expect(browserMeasuredFaceReason(tables(), [axis('wdth', 75)], face(400))).toBeNull();
    expect(
      browserMeasuredFaceReason(tables(), [axis('slnt', -10)], face(400, 'italic'))
    ).toBeNull();
  });

  test('admission metadata answers for a resolved face', () => {
    // The synthetic face has no GSUB; DejaVu Sans has one, so its morx would not count.
    const morx = new Uint8Array(8);
    const [aat] = resolveAll(withTables(variableBytes, { morx }), [face(400)]);
    expect(browserMeasuredFaceOf(aat!)).toBe('aatShaping');
    const [both] = resolveAll(withTables(staticBytes, { morx }), [face(400)]);
    expect(browserMeasuredFaceOf(both!)).toBeNull();
    const [variable] = resolveAll(variableBytes, [face(400)]);
    expect(browserMeasuredFaceOf(variable!)).toBeNull();
  });
});
