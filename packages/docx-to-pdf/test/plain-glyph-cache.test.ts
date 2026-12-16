/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import type { FixedPoint, ShapedRun } from '@docx-editor.dev/core/layout';
import type { EmbeddedFace } from '../src/fonts.ts';
import { PlainGlyphCache } from '../src/plain-glyph-cache.ts';
import { createGlyphBatch, missingClusters } from '../src/glyph-batch.ts';
import { MAX_OPERATIONS, PdfWorkLimitError, Work } from '../src/context.ts';

function frozenItems<T extends object>(items: T[]) {
  return Object.freeze(items.map((item) => Object.freeze(item)));
}

const run = Object.freeze({
  text: 'AB',
  glyphs: frozenItems(
    [1, 2].map((id) => ({ id, originX: id - 1, originY: 0, offsetX: 0, offsetY: 0 }))
  ),
  clusters: frozenItems(
    [0, 1].map((i) => ({ glyphStart: i, glyphEnd: i + 1, textStart: i, textEnd: i + 1 }))
  ),
  exactAdvancesX: Object.freeze([6.125, 6]),
}) as unknown as ShapedRun;

function fixture() {
  const controller = new AbortController();
  const work = new Work(controller.signal);
  const cache = new PlainGlyphCache(work);
  let encodes = 0;
  const face = {
    name: 'F1',
    encode(id: number) {
      encodes++;
      return id.toString().padStart(4, '0');
    },
    declaredWidth: () => 500,
  } as unknown as EmbeddedFace;
  const paint = (x: number, y: number, scale = 1, horizontal = 1, size = 12, font = face) =>
    cache.paint(run, font, size, scale, horizontal, horizontal, x, y);
  return { cache, controller, work, face, paint, encodes: () => encodes };
}

test('reuse glyph codes across positions and keep the current baseline and face', () => {
  const { paint, face, encodes } = fixture();
  const first = paint(40, 100)!;
  expect(first).toContain('40 100 Tm [<0001>-10.416667<0002>] TJ');
  expect(paint(40, 200)).toBe(first.replace('40 100 Tm', '40 200 Tm'));
  expect(paint(83.25, 300)).toBe(fixture().paint(83.25, 300));
  expect(paint(40, 100)).toBe(first);
  expect(encodes()).toBe(2);
  expect(paint(40, 100, 0.75)).toBe(fixture().paint(40, 100, 0.75));
  expect(paint(40, 100, 0.75, 0.8)).toBe(fixture().paint(40, 100, 0.75, 0.8));
  expect(paint(40, 100, 0.75, 0.8, 10)).toBe(fixture().paint(40, 100, 0.75, 0.8, 10));
  const other = Object.assign(Object.create(face), { name: 'F2', encode: () => '0009' });
  expect(paint(40, 100, 0.75, 0.8, 10, other)).toContain('/F2 10 Tf');
  expect(paint(40, 120, 0.75, 0.8, 10, other)).toContain('<0009>');
});

test('changing one run’s size does not evict other words or accumulate command lengths', () => {
  const { cache, face, paint, encodes } = fixture();
  const word = Object.freeze({
    ...run,
    text: 'A'.repeat(48),
    glyphs: Object.freeze(Array.from({ length: 48 }, () => run.glyphs[0]!)),
    clusters: frozenItems(
      Array.from({ length: 48 }, (_, i) => ({
        ...run.clusters[0]!,
        glyphStart: i,
        glyphEnd: i + 1,
        textStart: i,
        textEnd: i + 1,
        fontSpan: 0,
      }))
    ),
    exactAdvancesX: Object.freeze(Array.from({ length: 48 }, () => 6.125)),
  });
  paint(40, 100);
  for (let i = 0; i < 4100; i++) {
    cache.paint(word, face, 12 + (i % 2), 1, 1, 1, 0, 100);
    if (i === 3600 || i === 4099) {
      const before = encodes();
      paint(40, 100);
      expect(encodes()).toBe(before);
    }
  }
});

test('a refused draw does not change the font subset', () => {
  const { paint, work, encodes } = fixture();
  work.tick(MAX_OPERATIONS - 1);
  expect(() => paint(40, 100)).toThrow(PdfWorkLimitError);
  expect(encodes()).toBe(0);
});

test('cached draws still charge all glyphs and honor cancellation', () => {
  const { paint, work, controller } = fixture();
  paint(40, 100);
  work.tick(MAX_OPERATIONS - 4);
  paint(40, 120);
  expect(() => paint(40, 140)).toThrow(PdfWorkLimitError);
  controller.abort();
  expect(() => paint(40, 160)).toThrow('aborted');
});

test('a mutable glyph never supplies a cached code or a cached coverage check', () => {
  const { cache, face } = fixture();
  const glyph = { ...run.glyphs[0]! };
  const mutable = Object.freeze({ ...run, glyphs: Object.freeze([glyph, run.glyphs[1]!]) });
  expect(missingClusters(mutable)).toBeUndefined();
  expect(cache.paint(mutable, face, 12, 1, 1, 1, 40, 100)).toBeUndefined();
  glyph.id = 0;
  expect(missingClusters(mutable)?.has(run.clusters[0]!)).toBe(true);
});

test('unusual clusters and vertical offsets stay with the general writer', () => {
  const { cache, face, encodes } = fixture();
  for (const other of [
    { ...run },
    Object.freeze({ ...run, exactAdvancesX: [1, 2] }),
    Object.freeze({ ...run, clusters: Object.freeze([...run.clusters].reverse()) }),
    Object.freeze({
      ...run,
      glyphs: frozenItems(run.glyphs.map((g) => ({ ...g, offsetY: 1 as FixedPoint }))),
    }),
    Object.freeze({
      ...run,
      glyphs: frozenItems(run.glyphs.map((g) => ({ ...g, drawScale: 0.8 }))),
    }),
  ])
    expect(cache.paint(other, face, 12, 1, 1, 1, 40, 100)).toBeUndefined();
  expect(encodes()).toBe(0);
});

test('a large adjustment still splits the matrix on repeated draws', () => {
  const { paint } = fixture();
  for (const y of [100, 120]) {
    const ops = paint(10, y, 2000)!;
    expect(ops.match(/ Tm /g)).toHaveLength(2);
    expect(ops).toContain(`12260 ${y} Tm`);
  }
});

test('a change of origin can turn an explicit zero into an omitted adjustment', () => {
  const { cache, face, encodes } = fixture();
  const shifted = Object.freeze({ ...run, exactAdvancesX: Object.freeze([6 + 1e-14, 6]) });
  const draw = (x: number) => cache.paint(shifted, face, 12, 1, 1, 1, x, 100);
  expect(draw(0)).toContain('Tm [<0001>0<0002>] TJ');
  expect(draw(500)).toContain('Tm [<0001><0002>] TJ');
  expect(draw(0)).toContain('Tm [<0001>0<0002>] TJ');
  expect(encodes()).toBe(2);
});

test('cached and uncached positions follow the same pen after rounding', () => {
  const { cache, face } = fixture();
  const positioned = Object.freeze({ ...run, exactAdvancesX: undefined });
  // Change the origin on each draw, then repeat the same positions on another line.
  for (const baseline of [200.3, 186.1]) {
    for (let i = 0; i < 80; i++) {
      const x = 20 + i / 3;
      const out: string[] = [];
      const batch = createGlyphBatch(out, 0.83);
      batch.add(face, 11.04, x, baseline, '0001');
      batch.add(face, 11.04, x + 5.7654321 * 0.8, baseline, '0002');
      batch.flush();
      expect(cache.paint(positioned, face, 11.04, 5.7654321, 0.8, 0.83, x, baseline)).toBe(
        '/F1 11.04 Tf\n' + out.join('\n')
      );
    }
  }
});
