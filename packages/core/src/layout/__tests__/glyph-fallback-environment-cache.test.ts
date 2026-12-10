// A run that falls back shapes clusters in several faces. Each face, and the fallback order
// the run states, needs a shaping environment derived from the run's own. A frozen run
// environment and a frozen face or order give the same derived environment each time; an
// environment or order that can still change gives a new one.

import { afterAll, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as shapedRun from '../shaped-run.ts';
import type { ShapeInput, ShapingEnvironment, TextShaper } from '../shaped-run.ts';
import type { ResolvedFont } from '../index.ts';
import type { LayoutShapingOptions } from '../shaped-measurer.ts';

// The run does not keep its environment, so record the environment each run is built with.
// Captured before mocking: the namespace bindings are live and would point at the wrapper.
const original = { ...shapedRun };
const runEnvironments: shapedRun.ShapingEnvironmentInput[] = [];
// The mock stays for later files of a single-process run; they record nothing.
let recording = true;
afterAll(() => {
  recording = false;
  runEnvironments.length = 0;
});
mock.module('../shaped-run.ts', () => ({
  ...original,
  createShapedRun: (
    input: Parameters<typeof original.createShapedRun>[0],
    environment: Parameters<typeof original.createShapedRun>[1]
  ) => {
    if (recording) runEnvironments.push(environment);
    return original.createShapedRun(input, environment);
  },
}));

const {
  createFontResourceSnapshot,
  createHarfBuzzTextShaper,
  initializeHarfBuzz,
  harfBuzzFontValidator,
  sha256FontBytes,
  FontResolutionError,
  HARFBUZZ_SHAPING_LIBRARY,
} = await import('../index.ts');
const { createShapingEnvironment } = original;
const { shapeClusterGlyphFallback } = await import('../glyph-cluster-fallback.ts');
const { withGlyphFallbacks } = await import('../glyph-fallback-shaper.ts');

await initializeHarfBuzz();
const bytes = new Uint8Array(
  readFileSync(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url))
);
const request = (family: string, weight = 400) => ({
  family,
  weight,
  style: 'normal' as const,
});
// B is another face, so a bold run's face order holds it once beside the regular face of A.
const boldBytes = new Uint8Array(
  readFileSync(new URL('./fixtures/fonts/DejaVuSans-Bold.ttf', import.meta.url))
);
const fonts = createFontResourceSnapshot({
  epoch: 1,
  maxFontBytes: 2_000_000,
  resources: [request('A'), request('A', 700), request('B'), request('C')].map((wanted) => ({
    request: wanted,
    id: `${wanted.family}${wanted.weight}`,
    bytes: wanted.family === 'B' ? boldBytes : bytes,
    hash: sha256FontBytes(wanted.family === 'B' ? boldBytes : bytes),
    faceIndex: 0,
  })),
  validateFont: harfBuzzFontValidator,
});
function resolved(family: string, weight = 400): ResolvedFont {
  const font = fonts.resolve(request(family, weight));
  if (font instanceof FontResolutionError) throw font;
  return font;
}
const primary = resolved('A');
const actual = createHarfBuzzTextShaper();

/** A face draws only the letters of its own family name; shaping records each environment. */
function recordingShaper(): { shaper: TextShaper; environments: ShapingEnvironment[] } {
  const environments: ShapingEnvironment[] = [];
  const shaper: TextShaper = {
    shape(input) {
      environments.push(input.environment);
      const result = actual.shape(input);
      return {
        ...result,
        glyphs: result.glyphs.map((glyph) => ({
          ...glyph,
          id: input.text[glyph.cluster] === input.environment.font.request.family ? glyph.id : 0,
        })),
      };
    },
  };
  return { shaper, environments };
}

function environmentOf(font: ResolvedFont): ShapingEnvironment {
  return createShapingEnvironment({
    font,
    variationAxes: {},
    shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
    unicodeDataVersion: '15.1',
    normalization: 'none',
    script: 'Latn',
    language: 'en',
    direction: 'ltr',
    features: { kern: 0 },
    fallbackOrder: [],
    fixedPointScale: 1000,
    roundingMode: 'halfAwayFromZero',
  });
}

const inputOf = (environment: ShapingEnvironment, text = 'ABBC'): ShapeInput => ({
  text,
  fontSizeHalfPoints: 22,
  bidiLevel: 0,
  environment,
});

/** The environment of the last run built with a fallback order since `from`. */
function lastFallbackRunEnvironment(from: number): shapedRun.ShapingEnvironmentInput {
  const found = runEnvironments
    .slice(from)
    .filter((environment) => environment.fallbackOrder.length > 0)
    .at(-1);
  if (!found) throw new Error('No run stated a fallback order');
  return found;
}

/**
 * Shape `input` with fallback to `order`. Return the environment the run was built with and
 * the environment each face shaped in. `sameWithinRun` requires one environment per face.
 */
function fallBack(input: ShapeInput, order: readonly ResolvedFont[], sameWithinRun = true) {
  const { shaper, environments } = recordingShaper();
  const primaryRun = shaper.shape(input);
  environments.length = 0;
  const from = runEnvironments.length;
  const run = shapeClusterGlyphFallback(shaper, input, primaryRun, order);
  if (!run) throw new Error('The fallback did not cover the run');
  const byFamily = new Map<string, ShapingEnvironment>();
  for (const environment of environments) {
    const family = environment.font.request.family;
    const known = byFamily.get(family);
    if (!known) byFamily.set(family, environment);
    else if (sameWithinRun) expect(environment).toBe(known);
  }
  return { run, runEnvironment: lastFallbackRunEnvironment(from), byFamily };
}

test('a frozen environment and face order give the same derived environments', () => {
  const environment = environmentOf(primary);
  expect(Object.isFrozen(environment)).toBe(true);
  const order = Object.freeze([resolved('B'), resolved('C')]);
  const first = fallBack(inputOf(environment), order);
  const second = fallBack(inputOf(environment), order);
  expect([...first.byFamily.keys()].sort()).toEqual(['A', 'B', 'C']);
  for (const family of ['A', 'B', 'C']) {
    expect(second.byFamily.get(family)).toBe(first.byFamily.get(family));
  }
  expect(second.runEnvironment).toBe(first.runEnvironment);
  expect(first.runEnvironment.fallbackOrder.map((font) => font.request.family)).toEqual(['B', 'C']);
  // Another frozen run environment derives its own.
  const other = fallBack(inputOf(environmentOf(primary)), order);
  expect(other.byFamily.get('B')).not.toBe(first.byFamily.get('B'));
  expect(other.runEnvironment).not.toBe(first.runEnvironment);
});

test('an order that can change gives a new run environment each time', () => {
  const environment = environmentOf(primary);
  const order = [resolved('B'), resolved('C')];
  const first = fallBack(inputOf(environment), order);
  const second = fallBack(inputOf(environment), order);
  expect(second.runEnvironment).not.toBe(first.runEnvironment);
  expect(second.runEnvironment).toEqual(first.runEnvironment);
  // The faces are frozen, so their environments still come from the cache.
  expect(second.byFamily.get('B')).toBe(first.byFamily.get('B'));
});

test('an environment that can change gives new derived environments each time', () => {
  const environment = { ...environmentOf(primary) } as ShapingEnvironment;
  expect(Object.isFrozen(environment)).toBe(false);
  const order = Object.freeze([resolved('B'), resolved('C')]);
  const first = fallBack(inputOf(environment), order, false);
  const second = fallBack(inputOf(environment), order, false);
  expect(second.byFamily.get('B')).not.toBe(first.byFamily.get('B'));
  expect(second.byFamily.get('B')).toEqual(first.byFamily.get('B'));
  expect(second.runEnvironment).not.toBe(first.runEnvironment);
  expect(second.runEnvironment).toEqual(first.runEnvironment);
});

test('the glyph fallback shaper hands frozen face orders to the cluster fallback', () => {
  const { shaper } = recordingShaper();
  const fallback = withGlyphFallbacks({ fonts, shaper } as LayoutShapingOptions, [
    request('B'),
  ]).shaper;
  // A regular run takes the regular order, and a bold run the order of its weight.
  for (const font of [primary, resolved('A', 700)]) {
    const environment = environmentOf(font);
    const firstFrom = runEnvironments.length;
    const first = fallback.shape(inputOf(environment, 'ABBA'));
    const firstEnvironment = lastFallbackRunEnvironment(firstFrom);
    const secondFrom = runEnvironments.length;
    fallback.shape(inputOf(environment, 'ABBA'));
    expect(first.glyphs.every((glyph) => glyph.id !== 0)).toBe(true);
    expect(lastFallbackRunEnvironment(secondFrom)).toBe(firstEnvironment);
  }
});
