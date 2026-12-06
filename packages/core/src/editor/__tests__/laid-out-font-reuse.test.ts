// A new font measurement keeps the producer of the one before, and so the layout, only when it
// measures every laid-out face the same.

import { describe, expect, test } from 'bun:test';
import type { FontConfiguration } from '../../contracts/editor.ts';
import { FontResolutionError } from '../../layout/index.ts';
import type { FontRequest, LayoutShapingOptions } from '../../layout/index.ts';
import { laidOutFontProducer } from '../laid-out-font-reuse.ts';
import { createGlyphFallbackDemand } from '../shared-fallback-fonts.ts';
import type { UsedFontFace } from '../font-face-usage.ts';

const producer = (config: string, install: number, algorithm = 'a') =>
  `shaped:font-config:sha256:${config}+algorithm:shaping:sha256:${algorithm}+producer:1` +
  `+fallback:fixed-measurer@scale:1+fonts:${install}`;

/** A shaping whose faces are `faces`, by family: the face hash, or no face. */
function shapingOf(faces: Record<string, string>): LayoutShapingOptions {
  const raw = {
    fonts: {
      resolve(request: FontRequest) {
        const hash = faces[request.family];
        if (hash === undefined) return new FontResolutionError('missing', request);
        return { hash, faceIndex: 0, substitution: null, request };
      },
    },
    shaper: { shape: () => ({ glyphs: [] }) },
  } as unknown as LayoutShapingOptions;
  return createGlyphFallbackDemand(() => undefined).shaping(raw, false);
}

const fonts = (defaultFamily = 'Base Face'): FontConfiguration => ({
  epoch: 1,
  maxFontBytes: 1024,
  sources: [],
  defaultFont: { family: defaultFamily, sizeHalfPoints: 22 },
});

const laidOut: readonly UsedFontFace[] = [
  { family: 'Base Face', weight: 400, style: 'normal' },
  { family: null, weight: 700, style: 'normal' },
];

describe('laidOutFontProducer', () => {
  const before = {
    shaping: shapingOf({ 'Base Face': 'base' }),
    fonts: fonts(),
    producer: producer('one', 1),
  };

  test('a face for text not laid out yet keeps the producer', () => {
    const next = {
      shaping: shapingOf({ 'Base Face': 'base', 'Late Face': 'late' }),
      fonts: fonts(),
      producer: producer('two', 2),
    };
    expect(laidOutFontProducer(before, next, laidOut)).toBe(before.producer);
  });

  test('a new face for laid-out text, or for its default family, takes the new producer', () => {
    const changed = {
      shaping: shapingOf({ 'Base Face': 'other' }),
      fonts: fonts(),
      producer: producer('two', 2),
    };
    expect(laidOutFontProducer(before, changed, laidOut)).toBe(changed.producer);
    const otherDefault = { ...changed, shaping: before.shaping, fonts: fonts('Other Face') };
    expect(laidOutFontProducer(before, otherDefault, laidOut)).toBe(changed.producer);
  });

  test('another shaper, unknown laid-out faces, or no previous install take the new producer', () => {
    const algorithm = {
      shaping: before.shaping,
      fonts: fonts(),
      producer: producer('one', 2, 'b'),
    };
    expect(laidOutFontProducer(before, algorithm, laidOut)).toBe(algorithm.producer);
    const next = { ...before, producer: producer('one', 2) };
    expect(laidOutFontProducer(before, next, undefined)).toBe(next.producer);
    expect(laidOutFontProducer(undefined, next, laidOut)).toBe(next.producer);
  });
});
