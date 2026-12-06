// A face that a font source declares but fails to load is missing, not a gap that another
// weight or style of the family fills. Regular text never measures or paints in the bold face
// of a family whose regular file failed, and the failure still reaches `onFontError` once.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import type { EditorFontError, FontSource } from '../../contracts/editor.ts';
import { sha256FontBytes, type LayoutFontConfiguration } from '../../layout/index.ts';
import { createDocxEditor } from '../docx-editor.ts';
import * as fontConfiguration from '../font-configuration.ts';
import { customFonts } from '../custom-fonts.ts';
import { loadFonts } from '../load-fonts.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const fontFixture = (name: string): Uint8Array =>
  new Uint8Array(
    readFileSync(new URL(`../../layout/__tests__/fixtures/fonts/${name}`, import.meta.url))
  );
const regularBytes = fontFixture('DejaVuSans.ttf');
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

/** Regular, bold, italic, and bold italic runs of one family. */
function familyDocument(family = 'Brand Sans'): Uint8Array {
  const run = (text: string, bold: boolean, italic: boolean) =>
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>${bold ? '<w:b/>' : ''}${italic ? '<w:i/>' : ''}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="r" Type="${OD}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="f" Type="${OD}/fontTable" Target="fontTable.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${run('Regular text', false, false)}${run('Bold text', true, false)}${run('Italic text', false, true)}${run('Both text', true, true)}</w:body></w:document>`
    ),
    'word/fontTable.xml': strToU8(
      `<w:fonts xmlns:w="${W}"><w:font w:name="${family}"><w:family w:val="swiss"/></w:font></w:fonts>`
    ),
  });
}

class StubFontFace {
  constructor(
    readonly family: string,
    readonly bytes: ArrayBuffer,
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

/** A fetcher that serves the bold file and answers 404 for every other URL. */
const boldOnlyFetcher = (async (url: string | URL | Request) =>
  String(url).endsWith('Bold.ttf')
    ? new Response(boldBytes.slice())
    : new Response('missing', { status: 404 })) as typeof fetch;

const BRAND_FILES = [
  { url: '/fonts/BrandSans-Regular.ttf', ...face('Brand Sans', 400, 'normal') },
  { url: '/fonts/BrandSans-Bold.ttf', ...face('Brand Sans', 700, 'normal') },
];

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

const regular = { fontFamily: 'Brand Sans', bold: false, italic: false } as never;
const bold = { fontFamily: 'Brand Sans', bold: true, italic: false } as never;

test('a failed regular file does not make regular text measure or paint in the bold face', async () => {
  const { configurations, spy } = spyConfigurations();
  const errors: EditorFontError[] = [];
  const fonts = await loadFonts({ sources: BRAND_FILES, fetcher: boldOnlyFetcher, cacheName: '' });
  expect(fonts.sources.map((one) => one.request.weight)).toEqual([700]);
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: familyDocument(),
    fonts,
    onFontError: (error) => errors.push(error),
  });
  const measurer = () => editor.surface?.textMeasurer?.();
  try {
    await until(
      () => editor.fontMeasurement().measurer === 'shaped' && !editor.fontMeasurement().resolving,
      'fonts installed'
    );
    const final = configurations.at(-1)!;
    // The regular face and the faces behind it in CSS font matching stand in through nothing:
    // they fall back. Only bold italic, which the source never declared, takes the bold face.
    expect(standInsOf(final, 'Brand Sans')).toEqual(['700 italic > Brand Sans 700 normal']);
    expect(measurer()?.hasMeasurableFont?.(regular)).toBe(false);
    expect(measurer()?.hasMeasurableFont?.(bold)).toBe(true);

    // Paint: the family's alias holds the bold face and a placeholder for the regular face that
    // covers no character, so CSS font matching moves on to the next family for regular text.
    const faces = [...fontSet.faces];
    const alias = faces.find((one) => one.descriptors.weight === '700')!.family;
    const placeholder = faces.find(
      (one) => one.family === alias && one.descriptors.weight === '400'
    );
    expect(placeholder?.descriptors.style).toBe('normal');
    expect(placeholder?.descriptors.unicodeRange).toBe('U+10FFFF');

    // The failed regular face reaches `onFontError` once, with its face.
    const failed = errors.filter((error) => error.request?.weight === 400);
    expect(
      failed.map((error) => [error.code, error.request?.family, error.request?.style])
    ).toEqual([['loadFailed', 'Brand Sans', 'normal']]);
  } finally {
    editor.destroy();
    spy.mockRestore();
  }
});

test('a regular source that admission refuses does not make regular text use the bold face', async () => {
  const { configurations, spy } = spyConfigurations();
  const errors: EditorFontError[] = [];
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: familyDocument(),
    fonts: {
      sources: [
        source(face('Brand Sans', 400, 'normal'), new Uint8Array(64)),
        source(face('Brand Sans', 700, 'normal'), boldBytes),
      ],
    },
    onFontError: (error) => errors.push(error),
  });
  try {
    await until(
      () => editor.fontMeasurement().measurer === 'shaped' && !editor.fontMeasurement().resolving,
      'fonts installed'
    );
    expect(standInsOf(configurations.at(-1)!, 'Brand Sans')).toEqual([
      '700 italic > Brand Sans 700 normal',
    ]);
    expect(errors.filter((error) => error.request?.weight === 400)).toHaveLength(1);
  } finally {
    editor.destroy();
    spy.mockRestore();
  }
});

test('a retry that loads the regular face takes over, and each load reports only its failures', async () => {
  const { configurations, spy } = spyConfigurations();
  const errors: EditorFontError[] = [];
  let regularServed = false;
  const fetcher = (async (url: string | URL | Request) =>
    String(url).endsWith('Bold.ttf')
      ? new Response(boldBytes.slice())
      : regularServed
        ? new Response(regularBytes.slice())
        : new Response('missing', { status: 404 })) as typeof fetch;
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: familyDocument(),
    fonts: customFonts({ sources: BRAND_FILES, fetcher, cacheName: '', onFailure: () => {} }),
    onFontError: (error) => errors.push(error),
  });
  const measurer = () => editor.surface?.textMeasurer?.();
  const settled = () =>
    editor.fontMeasurement().measurer === 'shaped' && !editor.fontMeasurement().resolving;
  try {
    await until(settled, 'first load installed');
    expect(measurer()?.hasMeasurableFont?.(regular)).toBe(false);
    expect(errors.filter((error) => error.request?.weight === 400)).toHaveLength(1);

    regularServed = true;
    const before = configurations.length;
    editor.load(familyDocument());
    await until(() => configurations.length > before && settled(), 'second load installed');
    expect(standInsOf(configurations.at(-1)!, 'Brand Sans')).toEqual([
      '400 italic > Brand Sans 400 normal',
      '700 italic > Brand Sans 700 normal',
    ]);
    expect(measurer()?.hasMeasurableFont?.(regular)).toBe(true);
    // The face loaded on the second load, so that load reports no failure for it.
    expect(errors.filter((error) => error.request?.weight === 400)).toHaveLength(1);
  } finally {
    editor.destroy();
    spy.mockRestore();
  }
});

test('a later font request in the same load reports the failed face once and keeps it missing', async () => {
  const { configurations, spy } = spyConfigurations();
  const errors: EditorFontError[] = [];
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: familyDocument(),
    fonts: customFonts({
      sources: [
        ...BRAND_FILES,
        { url: '/fonts/OtherSans-Bold.ttf', ...face('Other Sans', 400, 'normal') },
      ],
      fetcher: boldOnlyFetcher,
      cacheName: '',
      onFailure: () => {},
    }),
    onFontError: (error) => errors.push(error),
  });
  const settled = () =>
    editor.fontMeasurement().measurer === 'shaped' && !editor.fontMeasurement().resolving;
  const failedRegular = () =>
    errors.filter((error) => error.code === 'loadFailed' && error.request?.family === 'Brand Sans');
  try {
    await until(settled, 'first request installed');
    expect(failedRegular()).toHaveLength(1);

    // Text in a new family makes the editor ask its font sources again in the same load. That
    // request composes the first answer again, with its failure, and fetches the file again.
    const before = configurations.length;
    const family = { type: 'setMarkAttr', mark: 'fontFamily', attr: 'family', value: 'Other Sans' };
    expect(editor.exec(family as never).ok).toBe(true);
    expect(editor.exec({ type: 'insertText', text: 'Other' }).ok).toBe(true);
    await until(() => configurations.length > before && settled(), 'second request installed');
    expect(failedRegular()).toHaveLength(1);
    expect(standInsOf(configurations.at(-1)!, 'Brand Sans')).toEqual([
      '700 italic > Brand Sans 700 normal',
    ]);
    expect(editor.surface?.textMeasurer?.()?.hasMeasurableFont?.(regular)).toBe(false);
  } finally {
    editor.destroy();
    spy.mockRestore();
  }
});
