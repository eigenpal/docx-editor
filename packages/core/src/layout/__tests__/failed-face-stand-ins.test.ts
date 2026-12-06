// A face that a source declared but did not supply is missing. No other weight or style of the
// family stands in for it, or for a face behind it in CSS font matching. A family that the
// source declares only at one weight still draws its other faces from that weight.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { FontFaceRequest, FontSource } from '../../contracts/editor.ts';
import {
  applyDocumentFontSubstitutions,
  documentUnavailableFaces,
  type DocumentFontSubstitutionPlan,
} from '../document-font-substitution.ts';
import { composeFontConfiguration } from '../font-composition.ts';
import { sha256FontBytes } from '../font-resource.ts';
import { unavailableFontFaces } from '../served-font-families.ts';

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
const plan = (family: string): DocumentFontSubstitutionPlan => ({
  families: [family],
  alternates: new Map(),
  fallbacks: new Map([[family.toLowerCase(), 'Fallback']]),
  ambiguousFamilies: [],
});

function standIns(
  family: string,
  sources: readonly FontSource[],
  failed: readonly unknown[] = [],
  substitutions: { from: FontFaceRequest; to: FontFaceRequest }[] = []
) {
  const configuration = applyDocumentFontSubstitutions(
    composeFontConfiguration({ sources, substitutions }),
    plan(family),
    undefined,
    failed
  );
  return {
    configuration,
    faces: (configuration.substitutions ?? [])
      .filter(({ from }) => from.family === family)
      // A host's own substitution with no bytes behind it is not a stand-in.
      .filter(({ to }) =>
        configuration.sources.some(
          (one) =>
            one.request.family === to.family &&
            one.request.weight === to.weight &&
            one.request.style === to.style
        )
      )
      .map(({ from, to }) => `${from.weight} ${from.style} > ${to.family} ${to.weight} ${to.style}`)
      .sort(),
  };
}

test('a failed regular face takes no stand-in, and neither does the regular italic behind it', () => {
  const { faces, configuration } = standIns(
    'Brand',
    [source('Brand', 700, 'normal')],
    [face('Brand', 400, 'normal')]
  );
  expect(faces).toEqual(['700 italic > Brand 700 normal']);
  expect(documentUnavailableFaces(configuration)).toEqual([face('Brand', 400, 'normal')]);
});

test('a family declared only in bold still draws its other faces from the bold face', () => {
  expect(standIns('Brand', [source('Brand', 700, 'normal')]).faces).toEqual([
    '400 italic > Brand 700 normal',
    '400 normal > Brand 700 normal',
    '700 italic > Brand 700 normal',
  ]);
});

test('a failed regular face does not take the italic face', () => {
  const { faces } = standIns(
    'Brand',
    [source('Brand', 400, 'italic')],
    [face('Brand', 400, 'normal')]
  );
  // Bold takes the italic face only after the failed regular face in CSS font matching, so it
  // stops there too. Bold italic matches the italic face first.
  expect(faces).toEqual(['700 italic > Brand 400 italic']);
});

test('a failed bold italic face takes neither the bold nor the italic face', () => {
  const { faces } = standIns(
    'Brand',
    [
      source('Brand', 400, 'normal'),
      source('Brand', 700, 'normal'),
      source('Brand', 400, 'italic'),
    ],
    [face('Brand', 700, 'italic')]
  );
  expect(faces).toEqual([]);
});

test('a failed face of a served family takes no other face of the serving family', () => {
  // The resolver declared both faces before it fetched them; only the bold file arrived.
  const { faces, configuration } = standIns(
    'Calibri',
    [source('Carlito', 700, 'normal')],
    [{ request: face('Carlito', 400, 'normal'), reason: 'httpError', status: 404 }],
    [400, 700].map((weight) => ({
      from: face('Calibri', weight, 'normal'),
      to: face('Carlito', weight, 'normal'),
    }))
  );
  expect(faces).toEqual(['700 italic > Carlito 700 normal', '700 normal > Carlito 700 normal']);
  expect(documentUnavailableFaces(configuration)).toEqual([face('Carlito', 400, 'normal')]);
});

test('a substitution to a face that no source declares is not a failure', () => {
  // A single-weight target family: the bold substitution names a face that does not exist.
  const { faces, configuration } = standIns(
    'Symbols',
    [source('Symbols Stand In', 400, 'normal')],
    [],
    [400, 700].map((weight) => ({
      from: face('Symbols', weight, 'normal'),
      to: face('Symbols Stand In', weight, 'normal'),
    }))
  );
  expect(faces).toContain('700 normal > Symbols Stand In 400 normal');
  expect(documentUnavailableFaces(configuration)).toEqual([]);
});

test('a face that arrives later is available again', () => {
  const loaded = composeFontConfiguration({
    sources: [source('Brand', 400, 'normal'), source('Brand', 700, 'normal')],
  });
  expect(unavailableFontFaces(loaded, [face('Brand', 400, 'normal')]).size).toBe(0);
  const { faces, configuration } = standIns(
    'Brand',
    [source('Brand', 400, 'normal'), source('Brand', 700, 'normal')],
    [face('Brand', 400, 'normal')]
  );
  expect(faces).toEqual(['400 italic > Brand 400 normal', '700 italic > Brand 700 normal']);
  expect(documentUnavailableFaces(configuration)).toEqual([]);
});

test('malformed failure entries are ignored', () => {
  const configuration = composeFontConfiguration({ sources: [source('Brand', 700, 'normal')] });
  const failed = [
    null,
    'Brand',
    { family: '', weight: 400, style: 'normal' },
    { family: 'Brand', weight: 400.5, style: 'normal' },
    { family: 'Brand', weight: 400, style: 'oblique' },
    { family: 'Brand', weight: 400, style: 'normal' },
  ];
  expect([...unavailableFontFaces(configuration, failed).values()]).toEqual([
    face('Brand', 400, 'normal'),
  ]);
});
