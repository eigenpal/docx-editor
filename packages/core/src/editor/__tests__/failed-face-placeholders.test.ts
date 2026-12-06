// Paint holds the slot of a failed face with a placeholder that covers no character, so CSS
// font matching does not draw that face in another weight or style of the family.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { FontSource } from '../../contracts/editor.ts';
import {
  registerEmbeddedFontFaces,
  type FontFaceLike,
  type FontFaceSetLike,
} from '../embedded-font-faces.ts';

const boldFace = new Uint8Array(
  readFileSync(
    new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans-Bold.ttf', import.meta.url)
  )
);

type Style = 'normal' | 'italic';
const source = (family: string, weight: number, style: Style = 'normal'): FontSource => ({
  request: { family, weight, style },
  id: `${family}#${weight}#${style}`,
  bytes: boldFace,
  hash: `sha256:${family}-${weight}-${style}`,
  faceIndex: 0,
});

type Descriptors = { readonly weight: string; readonly style: string; unicodeRange?: string };
class FakeFace implements FontFaceLike {
  constructor(
    readonly family: string,
    readonly descriptors: Descriptors,
    private readonly fail: boolean
  ) {}
  load(): Promise<unknown> {
    return this.fail ? Promise.reject(new Error('parse failure')) : Promise.resolve(this);
  }
}

/** `refuse` lists the weight and style (`400 normal`) of real faces the browser refuses. */
function environment(refuse: readonly string[] = []) {
  const added: FakeFace[] = [];
  const fontSet: FontFaceSetLike = {
    add: (face) => added.push(face as FakeFace),
    delete: (face) => added.splice(added.indexOf(face as FakeFace), 1),
  };
  return {
    added,
    environment: {
      fontSet,
      createFontFace: (family: string, _bytes: Uint8Array, descriptors: Descriptors) =>
        new FakeFace(
          family,
          descriptors,
          !descriptors.unicodeRange && refuse.includes(`${descriptors.weight} ${descriptors.style}`)
        ),
    },
  };
}

const slots = (faces: readonly FakeFace[]) =>
  faces
    .map(
      ({ descriptors }) =>
        `${descriptors.weight} ${descriptors.style}${descriptors.unicodeRange ? ` ${descriptors.unicodeRange}` : ''}`
    )
    .sort();

test('a failed regular face holds its slot with a placeholder', async () => {
  const { added, environment: env } = environment();
  const registration = await registerEmbeddedFontFaces(
    [source('Brand', 700)],
    env,
    [],
    [{ family: 'brand', weight: 400, style: 'normal' }]
  );
  expect(slots(added)).toEqual(['400 normal U+10FFFF', '700 normal']);
  expect(new Set(added.map((face) => face.family))).toEqual(
    new Set([registration.alias('Brand')!])
  );
  // The placeholder is not a face that paints.
  expect(registration.installed).toBe(1);
  registration.dispose();
  expect(added).toEqual([]);
});

test('a slot that the alias fills keeps its face', async () => {
  const { added, environment: env } = environment();
  await registerEmbeddedFontFaces(
    [source('Brand', 400), source('Brand', 700)],
    env,
    [],
    [{ family: 'Brand', weight: 400, style: 'normal' }]
  );
  expect(slots(added)).toEqual(['400 normal', '700 normal']);
});

test('a family that borrows an alias holds its failed slot in that alias', async () => {
  const { added, environment: env } = environment();
  const registration = await registerEmbeddedFontFaces(
    [source('Carlito', 700)],
    env,
    [400, 700].map((weight) => ({
      from: { family: 'Calibri', weight, style: 'normal' as const },
      to: { family: 'Carlito', weight, style: 'normal' as const },
    })),
    [{ family: 'Calibri', weight: 400, style: 'normal' }]
  );
  expect(registration.alias('Calibri')).toBe(registration.alias('Carlito'));
  expect(slots(added)).toEqual(['400 normal U+10FFFF', '700 normal']);
});

test('a face that the browser refuses holds its slot too', async () => {
  const { added, environment: env } = environment(['400 normal']);
  const registration = await registerEmbeddedFontFaces(
    [source('Brand', 400), source('Brand', 700)],
    env
  );
  expect(slots(added)).toEqual(['400 normal U+10FFFF', '700 normal']);
  expect(registration.installed).toBe(1);
});

test('another document gets the placeholder with the faces', async () => {
  const { environment: env } = environment();
  const registration = await registerEmbeddedFontFaces(
    [source('Brand', 700)],
    env,
    [],
    [{ family: 'Brand', weight: 400, style: 'normal' }]
  );
  const other = environment();
  const fakeDocument = {
    fonts: other.environment.fontSet,
    defaultView: {
      FontFace: function (family: string, _bytes: ArrayBuffer, descriptors: Descriptors) {
        return new FakeFace(family, descriptors, false);
      },
    },
  } as unknown as Document;
  registration.showIn(fakeDocument);
  expect(slots(other.added)).toEqual(['400 normal U+10FFFF', '700 normal']);
});
