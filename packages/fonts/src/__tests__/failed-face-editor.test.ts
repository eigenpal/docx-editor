// A packaged face that fails to load is missing. No other weight or style of its family
// stands in for it: bold (`w:b`, `CT_OnOff`, ECMA-376 Part 1, §17.3.2.1) selects the bold
// face, and a run without it uses the regular face. So when the regular file fails and the
// bold file loads, regular text falls back instead of measuring in the bold face.

import './dom-setup.ts';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import {
  composeFontOrigins,
  createDocxEditor,
  defineFontResolver,
  type DocxEditorConfig,
} from '@docx-editor.dev/core/editor';
import { googleFonts } from '../google-fonts.ts';
import { packagedFonts } from '../index.ts';

const assetsDir = new URL('../../assets/', import.meta.url);
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** One regular paragraph and one bold paragraph in Calibri. */
function calibriDocument(): Uint8Array {
  const run = (text: string, bold: boolean) =>
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>${bold ? '<w:b/>' : ''}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="r" Type="${OD}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${run('Regular text', false)}${run('Bold text', true)}</w:body></w:document>`
    ),
  });
}

/** The package's own files, except the regular Carlito file, which answers 404. */
const withoutRegularCarlito = ((input: RequestInfo | URL) => {
  const url = String(input);
  const file = url.slice(url.lastIndexOf('/') + 1);
  return Promise.resolve(
    file === 'Carlito-Regular.ttf'
      ? new Response('missing', { status: 404 })
      : new Response(new Uint8Array(readFileSync(new URL(file, assetsDir))))
  );
}) as typeof fetch;

const packaged = () =>
  packagedFonts({ fetcher: withoutRegularCarlito, loading: 'eager', onFailure() {} });

const SETUPS: readonly (readonly [string, () => DocxEditorConfig['fonts']])[] = [
  ['packagedFonts()', packaged],
  [
    // The composition that `useFonts(packagedFonts(), googleFonts())` builds.
    'packagedFonts() with googleFonts()',
    () =>
      defineFontResolver((request) =>
        composeFontOrigins(
          [packaged(), googleFonts({ fetcher: withoutRegularCarlito, onFailure() {} })],
          request,
          { onOriginFailure() {} }
        )
      ),
  ],
];

for (const [setup, fonts] of SETUPS) {
  test(`${setup}: a regular face that fails to load does not measure in the bold face`, async () => {
    const errors: Parameters<NonNullable<DocxEditorConfig['onFontError']>>[0][] = [];
    const container = document.createElement('div');
    const editor = createDocxEditor({
      container,
      document: calibriDocument(),
      fonts: fonts(),
      onFontError: (error) => errors.push(error),
    });
    try {
      const deadline = Date.now() + 8000;
      const settled = () =>
        editor.fontMeasurement().measurer === 'shaped' && !editor.fontMeasurement().resolving;
      while (!settled() && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(settled()).toBe(true);
      const measurer = editor.surface?.textMeasurer?.();
      const calibri = (bold: boolean) => ({ fontFamily: 'Calibri', bold, italic: false }) as never;
      expect(measurer?.hasMeasurableFont?.(calibri(true))).toBe(true);
      expect(measurer?.hasMeasurableFont?.(calibri(false))).toBe(false);
      // The failure reaches the host once, with the face under its packaged family name.
      expect(
        errors
          .filter((error) => error.code === 'loadFailed')
          .map(({ request }) => `${request?.family} ${request?.weight} ${request?.style}`)
      ).toEqual(['Carlito 400 normal']);
    } finally {
      editor.destroy();
    }
  });
}
