// A face that a font source declares but fails to load draws in the fallback face of its
// family's class when the host supplies that face, as a family with no face does. Measurement
// then uses font files, not the browser, and paint draws the face that layout measured. Bold
// (`w:b`, `CT_OnOff`, ECMA-376 Part 1, §17.3.2.1) still selects the bold face only: regular text
// never draws in it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import type { EditorFontError, FontSource } from '../../contracts/editor.ts';
import { sha256FontBytes, type LayoutFontConfiguration } from '../../layout/index.ts';
import { createDocxEditor } from '../docx-editor.ts';
import * as fontConfiguration from '../font-configuration.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const fontFixture = (name: string): Uint8Array =>
  new Uint8Array(
    readFileSync(new URL(`../../layout/__tests__/fixtures/fonts/${name}`, import.meta.url))
  );
// Two distinct files, so each registered face shows which file it draws.
const fallbackBytes = fontFixture('DejaVuSans.ttf');
const boldBytes = fontFixture('DejaVuSans-Bold.ttf');

type Style = 'normal' | 'italic';
type Face = { family: string; weight: number; style: Style };
const face = (family: string, weight: number, style: Style): Face => ({ family, weight, style });
const source = (request: Face, bytes: Uint8Array): FontSource => ({
  request,
  id: `${request.family}-${request.weight}-${request.style}`,
  bytes,
  hash: sha256FontBytes(bytes),
  faceIndex: 0,
});
/** The shape of a `loadFonts` failure. */
const failure = (request: Face) => ({
  url: `https://fonts.example.test/${request.family}-${request.weight}.ttf`,
  request,
  reason: 'httpError',
  status: 404,
});

/** Regular, bold, and italic runs of one family. */
function familyDocument(family: string): Uint8Array {
  const run = (text: string, bold: boolean, italic: boolean) =>
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>${bold ? '<w:b/>' : ''}${italic ? '<w:i/>' : ''}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="r" Type="${OD}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${run('Regular text', false, false)}${run('Bold text', true, false)}${run('Italic text', false, true)}</w:body></w:document>`
    ),
  });
}

class StubFontFace {
  constructor(
    readonly family: string,
    readonly bytes: ArrayBuffer | Uint8Array,
    readonly descriptors: {
      readonly weight: string;
      readonly style: string;
      readonly unicodeRange?: string;
    }
  ) {}
  load(): Promise<unknown> {
    return Promise.resolve(this);
  }
}
class StubFontFaceSet {
  readonly faces = new Set<StubFontFace>();
  add(added: StubFontFace): void {
    this.faces.add(added);
  }
  delete(deleted: StubFontFace): boolean {
    return this.faces.delete(deleted);
  }
}

let fontSet: StubFontFaceSet;
beforeEach(() => {
  fontSet = new StubFontFaceSet();
  (document as unknown as { fonts: StubFontFaceSet }).fonts = fontSet;
  (globalThis as unknown as { FontFace: typeof StubFontFace }).FontFace = StubFontFace;
});
afterEach(() => {
  delete (document as unknown as { fonts?: StubFontFaceSet }).fonts;
  delete (globalThis as unknown as { FontFace?: typeof StubFontFace }).FontFace;
});

async function until(condition: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`never reached: ${label}`);
}

function spyConfigurations() {
  const configurations: LayoutFontConfiguration[] = [];
  const createLayoutShaping = fontConfiguration.createLayoutShaping;
  const spy = spyOn(fontConfiguration, 'createLayoutShaping').mockImplementation(
    async (configuration, instrumentation) => {
      configurations.push(configuration);
      return createLayoutShaping(configuration, instrumentation);
    }
  );
  return { configurations, spy };
}

const standInsOf = (configuration: LayoutFontConfiguration, family: string) =>
  (configuration.substitutions ?? [])
    .filter(({ from }) => from.family === family)
    .map(({ from, to }) => `${from.weight} ${from.style} > ${to.family} ${to.weight} ${to.style}`)
    .sort();

/** The file that each slot of `alias` draws: `fallback`, `bold`, or a placeholder. */
function paintSlots(alias: string | undefined): string[] {
  const length = (bytes: ArrayBuffer | Uint8Array) => bytes.byteLength;
  return [...fontSet.faces]
    .filter((one) => one.family === alias)
    .map((one) => {
      const file = one.descriptors.unicodeRange
        ? 'placeholder'
        : length(one.bytes) === fallbackBytes.byteLength
          ? 'fallback'
          : 'bold';
      return `${one.descriptors.weight} ${one.descriptors.style} ${file}`;
    })
    .sort();
}

/**
 * The paint alias that holds both files: the document family's own alias. The fallback face's
 * own family and the bold face's family each have an alias with one file.
 */
const mixedAlias = (): string | undefined => {
  const files = new Map<string, Set<number>>();
  for (const one of fontSet.faces)
    if (!one.descriptors.unicodeRange)
      files.set(one.family, (files.get(one.family) ?? new Set()).add(one.bytes.byteLength));
  return [...files].find(([, sizes]) => sizes.size === 2)?.[0];
};

async function open(family: string, fonts: Parameters<typeof createDocxEditor>[0]['fonts']) {
  const errors: EditorFontError[] = [];
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: familyDocument(family),
    fonts,
    onFontError: (error) => errors.push(error),
  });
  const diagnostics: { readonly code?: string }[] = [];
  editor.on('diagnostic', (event) => diagnostics.push(event as { readonly code?: string }));
  await until(
    () => editor.fontMeasurement().measurer === 'shaped' && !editor.fontMeasurement().resolving,
    'fonts installed'
  );
  const measurer = editor.surface?.textMeasurer?.();
  const measurable = (bold: boolean, italic: boolean) =>
    measurer?.hasMeasurableFont?.({ fontFamily: family, bold, italic } as never);
  return { editor, errors, measurable, diagnostics };
}

test('a failed regular face measures and paints in the class fallback face', async () => {
  const { configurations, spy } = spyConfigurations();
  const { editor, errors, measurable, diagnostics } = await open('Brand Sans', {
    sources: [
      source(face('Brand Sans', 700, 'normal'), boldBytes),
      source(face('Liberation Sans', 400, 'normal'), fallbackBytes),
    ],
    failures: [failure(face('Brand Sans', 400, 'normal'))],
  } as never);
  try {
    // The fallback face fills the failed slot, and regular italic reaches that slot first.
    // Bold italic reaches the bold face first, as before.
    expect(standInsOf(configurations.at(-1)!, 'Brand Sans')).toEqual([
      '400 italic > Liberation Sans 400 normal',
      '400 normal > Liberation Sans 400 normal',
      '700 italic > Brand Sans 700 normal',
    ]);
    // Font files measure every face: no browser measurement.
    expect(measurable(false, false)).toBe(true);
    expect(measurable(false, true)).toBe(true);
    expect(measurable(true, false)).toBe(true);
    // Paint draws the same faces: the family's alias holds the fallback file in the regular
    // slot and the bold file in the bold slot. Italic slants the regular slot, as layout does.
    expect(paintSlots(mixedAlias())).toEqual(['400 normal fallback', '700 normal bold']);
    // The host still hears of the failed face once. The family has font files, so it is not
    // reported as one that falls back to browser measurement (`font.missing`).
    expect(errors.map((error) => [error.code, error.request?.weight])).toEqual([
      ['loadFailed', 400],
    ]);
    expect(editor.snapshot().fontSubstitutions ?? []).not.toContain('Brand Sans');
    expect(diagnostics.map((event) => event.code)).not.toContain('font.missing');
  } finally {
    editor.destroy();
    spy.mockRestore();
  }
});

test('a face whose substitute failed to load paints in the face that it measures with', async () => {
  // The document names Calibri, and the host serves it from Carlito. The regular Carlito file
  // did not load. Bold text keeps the bold Carlito face; regular text takes the fallback face.
  const { configurations, spy } = spyConfigurations();
  const { editor, errors, measurable } = await open('Calibri', {
    sources: [
      source(face('Carlito', 700, 'normal'), boldBytes),
      source(face('Liberation Sans', 400, 'normal'), fallbackBytes),
    ],
    substitutions: [400, 700].map((weight) => ({
      from: face('Calibri', weight, 'normal'),
      to: face('Carlito', weight, 'normal'),
    })),
    failures: [failure(face('Carlito', 400, 'normal'))],
  } as never);
  try {
    // Bold italic stands in through the bold face of the family that serves Calibri, not
    // through the fallback face that fills the failed slot.
    expect(standInsOf(configurations.at(-1)!, 'Calibri')).toEqual([
      '400 italic > Liberation Sans 400 normal',
      '400 normal > Liberation Sans 400 normal',
      '700 italic > Carlito 700 normal',
      '700 normal > Carlito 700 normal',
    ]);
    expect(measurable(false, false)).toBe(true);
    expect(measurable(true, false)).toBe(true);
    // The family's alias holds the bold face of the family that serves it and the fallback
    // face in the regular slot, so CSS font matching draws what layout measured.
    expect(paintSlots(mixedAlias())).toEqual(['400 normal fallback', '700 normal bold']);
    expect(errors.map((error) => error.code)).toEqual(['loadFailed']);
  } finally {
    editor.destroy();
    spy.mockRestore();
  }
});

test('a failed bold face measures and paints in the bold fallback face', async () => {
  const { configurations, spy } = spyConfigurations();
  const { editor, measurable } = await open('Brand Sans', {
    sources: [
      source(face('Brand Sans', 400, 'normal'), fallbackBytes),
      source(face('Liberation Sans', 700, 'normal'), boldBytes),
    ],
    failures: [failure(face('Brand Sans', 700, 'normal'))],
  } as never);
  try {
    expect(standInsOf(configurations.at(-1)!, 'Brand Sans')).toEqual([
      '400 italic > Brand Sans 400 normal',
      '700 italic > Liberation Sans 700 normal',
      '700 normal > Liberation Sans 700 normal',
    ]);
    expect(measurable(true, false)).toBe(true);
    expect(paintSlots(mixedAlias())).toEqual(['400 normal fallback', '700 normal bold']);
  } finally {
    editor.destroy();
    spy.mockRestore();
  }
});

test('without the fallback face of the failed slot, the failed face keeps the font stack', async () => {
  // The host supplies the bold fallback face only. Regular text must not take it: the regular
  // slot keeps its placeholder, and the browser measures regular text through the next family.
  const { configurations, spy } = spyConfigurations();
  const { editor, measurable } = await open('Calibri', {
    sources: [
      source(face('Carlito', 700, 'normal'), boldBytes),
      source(face('Liberation Sans', 700, 'normal'), boldBytes),
    ],
    substitutions: [400, 700].map((weight) => ({
      from: face('Calibri', weight, 'normal'),
      to: face('Carlito', weight, 'normal'),
    })),
    failures: [failure(face('Carlito', 400, 'normal'))],
  } as never);
  try {
    const standIns = standInsOf(configurations.at(-1)!, 'Calibri');
    expect(standIns.filter((one) => one.includes('Liberation Sans'))).toEqual([]);
    // The host's own answer for the failed face stays.
    expect(standIns).toContain('400 normal > Carlito 400 normal');
    expect(measurable(false, false)).toBe(false);
    expect(measurable(true, false)).toBe(true);
  } finally {
    editor.destroy();
    spy.mockRestore();
  }
});
