import { expect, spyOn, test } from 'bun:test';
import { defineFontResolver } from '@docx-editor.dev/core/editor';
import * as layout from '@docx-editor.dev/core/layout';
import { demoFonts } from './demo-fonts';

const request = { defaultFamily: 'Body', families: ['Body'] };
const face = (family: string) => ({ family, weight: 400, style: 'normal' as const });
const substitution = { from: face('Body'), to: face('Substitute') };
const catalog = { supportedFamilies: ['Body', 'Other'] };

test('a prompt font answer is available for the first layout, with later faces still pending', async () => {
  // Keep the test independent of the time the runner takes to compile the shaper.
  await layout.initializeHarfBuzz();
  const extra = { from: face('Later'), to: face('Other') };
  const fonts = demoFonts(
    defineFontResolver(({ families }) =>
      families.length
        ? { substitutions: [substitution], deferred: Promise.resolve({ substitutions: [extra] }) }
        : catalog
    )
  );
  const first = await fonts(request);
  expect(first?.substitutions).toContainEqual(substitution);
  expect(first?.supportedFamilies).toEqual(catalog.supportedFamilies);
  const late = first && 'deferred' in first ? await first.deferred : undefined;
  expect(late?.substitutions).toContainEqual(extra);
});

test('a stalled request leaves the picker usable and delivers its faces without a second fetch', async () => {
  let fetches = 0;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const fonts = demoFonts(
    defineFontResolver(async ({ families }) => {
      if (!families.length) return catalog;
      fetches++;
      await gate;
      return { substitutions: [substitution] };
    })
  );
  const first = await fonts(request);
  expect(first?.supportedFamilies).toEqual(catalog.supportedFamilies);
  expect(first?.sources).toEqual([]);
  finish();
  const late = first && 'deferred' in first ? await first.deferred : undefined;
  expect(late?.substitutions).toContainEqual(substitution);
  expect(fetches).toBe(1);
});

test('an edit with a known face keeps the background path', async () => {
  const fonts = demoFonts(
    defineFontResolver(() => ({ ...catalog, substitutions: [substitution] }))
  );
  const answer = await fonts({ ...request, faces: [face('Body')] });
  expect(answer?.sources).toEqual([]);
  const late = answer && 'deferred' in answer ? await answer.deferred : undefined;
  expect(late?.substitutions).toContainEqual(substitution);
});

for (const outcome of ['stalls', 'fails']) {
  test(`cached faces remain available if the shaper download ${outcome}`, async () => {
    const shaper = spyOn(layout, 'initializeHarfBuzz').mockImplementation(() =>
      outcome === 'stalls' ? new Promise<void>(() => {}) : Promise.reject(new Error('offline'))
    );
    try {
      const fonts = demoFonts(
        defineFontResolver(({ families }) =>
          families.length ? { substitutions: [substitution] } : catalog
        )
      );
      const first = await fonts(request);
      expect(first?.substitutions).toBeUndefined();
      expect(first?.supportedFamilies).toEqual(catalog.supportedFamilies);
      const late = first && 'deferred' in first ? await first.deferred : undefined;
      expect(late?.substitutions).toContainEqual(substitution);
    } finally {
      shaper.mockRestore();
    }
  });
}
