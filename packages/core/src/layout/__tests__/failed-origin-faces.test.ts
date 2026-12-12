// A font origin that fills the gaps of a family must not point a face that failed to load at
// another weight or style of the family. Bold (`w:b`, `CT_OnOff`, ECMA-376 Part 1, §17.3.2.1)
// selects the bold face, and a run without it uses the regular face. The composition tells
// each origin which faces failed before it, and the stand-in origin gives such a face the
// fallback face of the family's class.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { FontFaceRequest, FontSource } from '../../contracts/editor.ts';
import { standInFontResolver } from '../font-fallback-resolvers.ts';
import { sha256FontBytes } from '../font-resource.ts';
import { composeFontOrigins } from '../font-resolver.ts';

type Style = 'normal' | 'italic';
const bytes = new Uint8Array(
  readFileSync(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url))
);
const face = (family: string, weight: number, style: Style): FontFaceRequest => ({
  family,
  weight,
  style,
});
const source = (family: string, weight: number, style: Style): FontSource => ({
  request: face(family, weight, style),
  id: `${family}-${weight}-${style}`,
  bytes,
  hash: sha256FontBytes(bytes),
  faceIndex: 0,
});
/** A reader that has every face of every fallback family. */
const standIns = standInFontResolver(async (families) =>
  [...families].flatMap((family) =>
    ([400, 700] as const).flatMap((weight) =>
      (['normal', 'italic'] as const).map((style) => source(family, weight, style))
    )
  )
);
const failure = (request: FontFaceRequest) => ({ request, reason: 'httpError', status: 404 });

async function standInsOf(family: string, origin: object) {
  const composed = await composeFontOrigins(
    [origin, standIns],
    { families: [family], defaultFamily: family },
    { onOriginFailure() {} }
  );
  return (composed?.substitutions ?? [])
    .filter(({ from, to }) => from.family === family && to.family !== 'Carlito')
    .map(({ from, to }) => `${from.weight} ${from.style} > ${to.family} ${to.weight} ${to.style}`)
    .sort();
}

test('a failed regular face takes the class fallback, and so does the italic behind it', async () => {
  // The fallback face fills the failed slot. Regular italic reaches that slot first in CSS font
  // matching, so it draws in the same face, slanted, as the editor paints it.
  const faces = await standInsOf('Brand Sans', {
    sources: [source('Brand Sans', 700, 'normal')],
    failures: [failure(face('Brand Sans', 400, 'normal'))],
  });
  expect(faces).toEqual([
    '400 italic > Liberation Sans 400 normal',
    '400 normal > Liberation Sans 400 normal',
    '700 italic > Brand Sans 700 normal',
  ]);
});

test('a family that declares only its bold face keeps its nearest face', async () => {
  const faces = await standInsOf('Brand Sans', { sources: [source('Brand Sans', 700, 'normal')] });
  expect(faces).toEqual([
    '400 italic > Brand Sans 700 normal',
    '400 normal > Brand Sans 700 normal',
    '700 italic > Brand Sans 700 normal',
  ]);
});

test('a face whose substitute failed to load takes the class fallback', async () => {
  // The document names Calibri. The file that did not load is the regular Carlito file.
  const faces = await standInsOf('Calibri', {
    sources: [source('Carlito', 700, 'normal')],
    substitutions: [400, 700].map((weight) => ({
      from: face('Calibri', weight, 'normal'),
      to: face('Carlito', weight, 'normal'),
    })),
    failures: [failure(face('Carlito', 400, 'normal'))],
  });
  expect(faces).toEqual([
    '400 italic > Liberation Sans 400 normal',
    '400 normal > Liberation Sans 400 normal',
    '700 italic > Calibri 700 normal',
  ]);
});

test('a failed face that a later origin supplies is not failed', async () => {
  const composed = await composeFontOrigins(
    [
      {
        sources: [source('Brand Sans', 700, 'normal')],
        failures: [failure(face('Brand Sans', 400, 'normal'))],
      },
      { sources: [source('Brand Sans', 400, 'normal')] },
      standIns,
    ],
    { families: ['Brand Sans'], defaultFamily: 'Brand Sans' },
    { onOriginFailure() {} }
  );
  expect(
    (composed?.substitutions ?? []).map(
      ({ from, to }) => `${from.weight} ${from.style} > ${to.family}`
    )
  ).toEqual(['400 italic > Brand Sans', '700 italic > Brand Sans']);
});

test('a supplied semibold face serves bold text before the regular face', async () => {
  const sources = [source('Brand', 400, 'normal'), source('Brand', 600, 'normal')];
  expect(await standInsOf('Brand', { sources })).toEqual([
    '400 italic > Brand 400 normal',
    '700 italic > Brand 600 normal',
    '700 normal > Brand 600 normal',
  ]);
  const failures = [failure(face('Brand', 700, 'normal'))];
  expect(await standInsOf('Brand', { sources, failures })).not.toContain(
    '700 normal > Brand 600 normal'
  );
});
