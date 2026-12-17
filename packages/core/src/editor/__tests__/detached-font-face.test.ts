import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  boundedStructuralFontValidator,
  createFontResourceSnapshot,
  sha256FontBytes,
} from '../../layout/font-resource.ts';
import {
  admittedFontSources,
  fontFaceEnvironmentOf,
  registerEmbeddedFontFaces,
} from '../embedded-font-faces.ts';

const bytes = new Uint8Array(
  readFileSync(new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url))
);
const source = {
  request: { family: 'Body', style: 'normal' as const, weight: 400 },
  id: 'regular',
  bytes,
  hash: sha256FontBytes(bytes),
  faceIndex: 0,
};
const fonts = createFontResourceSnapshot({
  epoch: 1,
  maxFontBytes: 2_000_000,
  resources: [source],
  validateFont: boundedStructuralFontValidator,
});

function host() {
  const set = new Set<Face>();
  class Face {
    status = 'loaded';
    constructor(public family: string) {}
    async load() {
      return this;
    }
  }
  const doc = { fonts: set, defaultView: { FontFace: Face } } as unknown as Document;
  return {
    set,
    register: (verified = true) =>
      registerEmbeddedFontFaces(
        verified ? admittedFontSources([source], fonts) : [source],
        fontFaceEnvironmentOf(doc)
      ),
  };
}

test('only a released face in the same window can be used again', async () => {
  const a = host(),
    b = host();
  const first = await a.register();
  expect(first.installed).toBe(1);
  const [original] = a.set;
  first.dispose();
  expect(a.set.size).toBe(0);
  const other = await b.register();
  expect(b.set.has(original)).toBe(false);
  const [left, right] = await Promise.all([a.register(), a.register()]);
  expect(a.set.has(original)).toBe(true);
  expect(a.set.size).toBe(2);
  left.dispose();
  expect(a.set.size).toBe(1);
  right.dispose();
  expect(a.set.size).toBe(0);
  expect(b.set.size).toBe(1);
  other.dispose();
});

test('a later font batch can reuse the released face while its replacement is active', async () => {
  const a = host();
  const first = await a.register();
  const [original] = a.set;
  const second = await a.register();
  expect(a.set.size).toBe(2);
  first.dispose();
  const [replacement] = a.set;
  const third = await a.register();
  expect(a.set.has(original)).toBe(true);
  expect(a.set.has(replacement)).toBe(true);
  second.dispose();
  expect([...a.set]).toEqual([original]);
  third.dispose();
  expect(a.set.size).toBe(0);
});

test('a declared hash cannot claim a face, and a host change discards it', async () => {
  const a = host();
  const first = await a.register();
  const [original] = a.set;
  first.dispose();
  const raw = await a.register(false);
  expect(a.set.has(original)).toBe(false);
  raw.dispose();
  original.family = 'Host';
  const opened = await a.register();
  expect(a.set.has(original)).toBe(false);
  expect([...a.set][0].family).toBe(opened.alias('Body')!);
  opened.dispose();
});

test('a host that added a detached face back keeps it after the next disposal', async () => {
  const a = host();
  const first = await a.register();
  const [original] = a.set;
  first.dispose();
  a.set.add(original);
  const next = await a.register();
  expect(a.set.size).toBe(2);
  next.dispose();
  expect([...a.set]).toEqual([original]);
});
