// The `substitute` option of `customFonts()` in Markdown conversion: the font source's `match`
// decides the strict font policy, as it decides the editor's font notice.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { customFonts, type FontSubstituteTarget } from '@docx-editor.dev/core/editor';
import { exportMarkdown } from '../src/index.ts';
import { docx } from './fixture.ts';

const regular = new Uint8Array(
  readFileSync(
    new URL('../../core/src/layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url)
  )
);
const fetcher = (() => Promise.resolve(new Response(regular.slice()))) as unknown as typeof fetch;
// All four faces, so that no face of a substituted family is a synthesized style.
const brand = (substitute: Record<string, FontSubstituteTarget>) =>
  customFonts({
    sources: (
      [
        [400, 'normal'],
        [700, 'normal'],
        [400, 'italic'],
        [700, 'italic'],
      ] as const
    ).map(([weight, style]) => ({
      url: `https://fonts.test/Brand-${weight}-${style}.ttf`,
      family: 'Brand Sans',
      weight,
      style,
    })),
    substitute,
    fetcher,
  });
const document = docx(
  '<w:p><w:r><w:rPr><w:rFonts w:ascii="Acme Sans Legacy" w:hAnsi="Acme Sans Legacy"/></w:rPr>' +
    '<w:t>Brand text</w:t></w:r></w:p>'
);

test('a metric substitute passes the strict font policy', async () => {
  const result = await exportMarkdown(document, {
    fonts: brand({ 'Acme Sans Legacy': 'Brand Sans' }),
    fontPolicy: 'strict',
  });
  const family = result.fontResolution!.families.find((one) => one.family === 'Acme Sans Legacy')!;
  expect(family.coverage).toBe('complete');
});

test('a similar substitute is incomplete coverage, so the strict font policy refuses it', async () => {
  const fonts = brand({ 'Acme Sans Legacy': { family: 'Brand Sans', match: 'similar' } });
  await expect(exportMarkdown(document, { fonts, fontPolicy: 'strict' })).rejects.toThrow(
    /incomplete families: Acme Sans Legacy/
  );
  const result = await exportMarkdown(document, { fonts, fontPolicy: 'best-effort' });
  const family = result.fontResolution!.families.find((one) => one.family === 'Acme Sans Legacy')!;
  expect(family.coverage).toBe('none');
  expect(family.faces.every((face) => face.substitution?.match === 'similar')).toBe(true);
});
