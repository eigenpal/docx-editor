// A shaper shared by many documents caches runs of w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31).
// A cached run must not keep the font file that one document resolved for w:rFonts (CT_Fonts,
// ECMA-376 Part 1 §17.3.2.26), and another document must not receive that document's font.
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
  type DeclaredFontSubstitution,
  type FontRequest,
  type FontResourceSnapshot,
  type HarfBuzzShapeCacheEvent,
  type ResolvedFont,
  type ShapeInput,
} from '../index.ts';
import { trustedFontBytes } from '../font-resource.ts';

await initializeHarfBuzz();

const file = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`./fixtures/fonts/${name}`, import.meta.url)));
const REGULAR: FontRequest = { family: 'DejaVu Sans', weight: 400, style: 'normal' };
const BOLD: FontRequest = { family: 'DejaVu Sans', weight: 700, style: 'normal' };
const ALIAS: FontRequest = { family: 'Named Face', weight: 400, style: 'normal' };
const files = [
  { request: REGULAR, id: 'regular', bytes: file('DejaVuSans.ttf') },
  { request: BOLD, id: 'bold', bytes: file('DejaVuSans-Bold.ttf') },
].map((face) => ({ ...face, hash: sha256FontBytes(face.bytes), faceIndex: 0 }));

/** The fonts of one document: a snapshot copies each file it admits. */
const documentFonts = (substitution?: Partial<DeclaredFontSubstitution>): FontResourceSnapshot =>
  createFontResourceSnapshot({
    epoch: 1,
    maxFontBytes: 2_000_000,
    resources: files,
    substitutions: [{ from: ALIAS, to: REGULAR, ...substitution }],
    validateFont: harfBuzzFontValidator,
  });

const resolve = (fonts: FontResourceSnapshot, request = REGULAR): ResolvedFont => {
  const font = fonts.resolve(request);
  if (font instanceof FontResolutionError) throw font;
  return font;
};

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
    features: { kern: 1 },
    fallbackOrder: [],
    fixedPointScale: 64,
    roundingMode: 'halfAwayFromZero',
  }),
});

const countingShaper = () => {
  const events: HarfBuzzShapeCacheEvent[] = [];
  let shapeCalls = 0;
  const shaper = createHarfBuzzTextShaper({
    instrumentation: {
      onShapeCall: () => (shapeCalls += 1),
      onShapeCacheEvent: (event) => events.push(event),
    },
  });
  return { shaper, events, shapeCalls: () => shapeCalls };
};

describe('cached runs and font ownership', () => {
  test('a document that hits the cache receives its own font and the cached glyphs', () => {
    const { shaper, events, shapeCalls } = countingShaper();
    const first = resolve(documentFonts());
    const second = resolve(documentFonts());
    const firstRun = shaper.shape(input('office', first));
    const secondRun = shaper.shape(input('office', second));

    expect(shapeCalls()).toBe(1);
    expect(events.map(({ kind }) => kind)).toEqual(['miss', 'stored', 'hit']);
    expect(events[2]!.retainedBytes).toBe(events[1]!.retainedBytes);
    expect(firstRun.fontSpans[0]!.font).toBe(first);
    expect(secondRun.fontSpans[0]!.font).toBe(second);
    // The documents share the shaping work, not the font.
    expect(secondRun.glyphs).toBe(firstRun.glyphs);
    expect(secondRun.clusters).toBe(firstRun.clusters);
    expect(secondRun.exactAdvancesX).toBe(firstRun.exactAdvancesX);
    expect(secondRun.metrics).toBe(firstRun.metrics);
    expect(Object.keys(secondRun)).toEqual(Object.keys(firstRun));
    for (const value of [secondRun, secondRun.fontSpans, ...secondRun.fontSpans])
      expect(Object.isFrozen(value)).toBe(true);
    shaper.dispose();
  });

  test('documents that take turns each keep one frozen run', () => {
    const { shaper, shapeCalls } = countingShaper();
    const inputs = [documentFonts(), documentFonts()].map((fonts) => input('Turn', resolve(fonts)));
    const runs = inputs.map((request) => shaper.shape(request));
    expect(runs[0]).not.toBe(runs[1]);
    for (let turn = 0; turn < 3; turn += 1)
      inputs.forEach((request, index) => expect(shaper.shape(request)).toBe(runs[index]!));
    expect(shapeCalls()).toBe(1);
    shaper.dispose();
  });

  test('one document keeps one run when it resolves its substitute again', () => {
    const { shaper, shapeCalls } = countingShaper();
    const fonts = documentFonts();
    const inLayout = resolve(fonts, ALIAS);
    const inPaint = resolve(fonts, ALIAS);
    expect(inPaint).not.toBe(inLayout);
    const run = shaper.shape(input('Again', inLayout));
    expect(shaper.shape(input('Again', inPaint))).toBe(run);
    expect(shapeCalls()).toBe(1);
    // The face asked for by its own name has its own provenance, so it is not that run.
    const direct = shaper.shape(input('Again', resolve(fonts)));
    expect(direct.fontSpans[0]!.font.substitution).toBeNull();
    expect(run.fontSpans[0]!.font.substitution?.requested).toEqual(ALIAS);
    shaper.dispose();
  });

  test('a cached run reports the substitution of the document that asked', () => {
    const { shaper, shapeCalls } = countingShaper();
    const substitutionOf = (fonts: FontResourceSnapshot) =>
      shaper.shape(input('Match', resolve(fonts, ALIAS))).fontSpans[0]!.font.substitution;
    expect(substitutionOf(documentFonts({ match: 'similar' }))?.match).toBe('similar');
    expect(substitutionOf(documentFonts())?.match).toBeUndefined();
    expect(shapeCalls()).toBe(1);
    shaper.dispose();
  });

  test('a write to one document font reaches no other document', () => {
    const { shaper } = countingShaper();
    const owner = resolve(documentFonts());
    const expected = shaper.shape(input('Mutate', owner));
    // An export session publishes these bytes and asks its host not to write to them.
    trustedFontBytes(owner).fill(0);
    const other = shaper.shape(input('Mutate', resolve(documentFonts())));
    expect(sha256FontBytes(other.fontSpans[0]!.font.bytes)).toBe(files[0]!.hash);
    expect(other.glyphs).toEqual(expected.glyphs);
    shaper.dispose();
  });

  test('a run evicted from the cache is shaped again for a font that is still in use', () => {
    let shapeCalls = 0;
    const shaper = createHarfBuzzTextShaper({
      maxCachedShapes: 1,
      instrumentation: { onShapeCall: () => (shapeCalls += 1) },
    });
    const font = resolve(documentFonts());
    const run = shaper.shape(input('one', font));
    shaper.shape(input('two', font));
    const again = shaper.shape(input('one', font));
    expect(shapeCalls).toBe(3);
    expect(again).not.toBe(run);
    expect(again).toEqual(run);
    shaper.dispose();
  });

  test('empty text caches a run with no span', () => {
    const { shaper, shapeCalls } = countingShaper();
    const font = resolve(documentFonts());
    const run = shaper.shape(input('', font));
    expect(run.fontSpans).toEqual([]);
    expect(shaper.shape(input('', font))).toBe(run);
    expect(shapeCalls()).toBe(1);
    shaper.dispose();
  });
});

describe('cached runs and font lifetime', () => {
  const DOCUMENTS = 12;

  /** Collect until at most `allowed` groups keep a target, or until a bounded number of turns. */
  const survivors = async (
    groups: readonly (readonly WeakRef<object>[])[],
    allowed: number
  ): Promise<number> => {
    let alive = groups.length;
    for (let turn = 0; turn < 40 && alive > allowed; turn += 1) {
      // A WeakRef keeps its target until the current job ends, so each turn is a new job.
      await new Promise((done) => setTimeout(done, 0));
      Bun.gc(true);
      await new Promise((done) => setTimeout(done, 0));
      alive = groups.filter((group) => group.some((target) => target.deref() !== undefined)).length;
    }
    return alive;
  };

  /** Shape one text in each face of each document. Returns each document's distinct font files. */
  const shapeDocuments = (
    shape: (request: ShapeInput) => unknown,
    text: (index: number) => string
  ): WeakRef<Uint8Array>[][] =>
    Array.from({ length: DOCUMENTS }, (_, index) => {
      const fonts = documentFonts();
      const owned = new Set<Uint8Array>();
      for (const request of [REGULAR, BOLD, ALIAS]) {
        const font = resolve(fonts, request);
        shape(input(text(index), font));
        owned.add(trustedFontBytes(font));
      }
      // The substitute draws from the regular file, so three fonts own two files.
      expect(owned.size).toBe(2);
      return [...owned].map((bytes) => new WeakRef(bytes));
    });

  // A cache that keeps the font of the document it shaped for keeps every document in the first
  // case, and the first document of each pair in the second.
  for (const [name, text, texts] of [
    ['different', (index: number) => `Document ${index}`, DOCUMENTS],
    ['repeated', (index: number) => `Pair ${index >> 1}`, DOCUMENTS / 2],
  ] as const) {
    test(`${name} text of finished documents keeps no font file`, async () => {
      const { shaper, events, shapeCalls } = countingShaper();
      const documents = shapeDocuments((request) => shaper.shape(request), text);
      expect(shapeCalls()).toBe(3 * texts);
      // A conservative stack scan can hold the last document, never one for each text.
      expect(await survivors(documents, 1)).toBeLessThanOrEqual(1);
      // The glyphs stay cached: collection released the files and nothing else.
      const last = resolve(documentFonts());
      const run = shaper.shape(input(text(0), last));
      expect(shapeCalls()).toBe(3 * texts);
      expect(events.at(-1)!.kind).toBe('hit');
      expect(run.fontSpans[0]!.font).toBe(last);
      shaper.dispose();
    });
  }

  test('runs evicted from the cache are released while their font is in use', async () => {
    const cached = 4;
    const shaper = createHarfBuzzTextShaper({ maxCachedShapes: cached });
    const font = resolve(documentFonts());
    const runs = Array.from({ length: 64 }, (_, index) => [
      new WeakRef(shaper.shape(input(`Evicted ${index}`, font))),
    ]);
    // The cached runs stay, and a conservative stack scan can hold a few more.
    expect(await survivors(runs, cached)).toBeLessThanOrEqual(2 * cached);
    const latest = shaper.shape(input('Evicted 63', font));
    expect(runs[63]![0]!.deref()).toBe(latest);
    expect(latest.fontSpans[0]!.font).toBe(font);
    shaper.dispose();
  });

  test('a run that a caller still holds keeps its font', async () => {
    const { shaper } = countingShaper();
    const held = shaper.shape(input('Held', resolve(documentFonts())));
    await survivors(
      shapeDocuments((request) => shaper.shape(request), String),
      1
    );
    expect(sha256FontBytes(held.fontSpans[0]!.font.bytes)).toBe(files[0]!.hash);
    shaper.dispose();
  });
});
