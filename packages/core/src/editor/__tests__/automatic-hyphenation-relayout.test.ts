// The editor lays a document out again when the hyphenation patterns that its first layout asked
// for arrive. With `w:autoHyphenation` (ECMA-376 Part 1, §17.15.1.10) the words then hyphenate,
// as in an editor opened after the load. A document without it keeps its layout.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createFixedMeasurer, linesOf } from '../../layout/index.ts';
import {
  forgetHyphenationLanguageForTest,
  hyphenationPatternsLoading,
  installHyphenationProvider,
  loadHyphenationLanguages,
} from '../../layout/hyphenation/hyphenation-languages.ts';
import { testHyphenationProvider } from '../../layout/__tests__/hyphenation-test-provider.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const TEXT = 'Die Bundesverfassungsgerichtsentscheidung und die Donaudampfschifffahrt';

function document(settings: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${MAIN}.settings+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${R}/settings" Target="settings.xml"/></Relationships>`
    ),
    'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}">${settings}</w:settings>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:rPr><w:lang w:val="de-DE"/></w:rPr>` +
        `<w:t xml:space="preserve">${TEXT}</w:t></w:r></w:p>` +
        '<w:sectPr><w:pgSz w:w="3000" w:h="9000"/>' +
        '<w:pgMar w:left="400" w:right="400" w:top="200" w:bottom="200"/></w:sectPr>' +
        '</w:body></w:document>'
    ),
  });
}

beforeAll(() => installHyphenationProvider(testHyphenationProvider));
afterAll(() => installHyphenationProvider(null));

const mounted: PaginatedSurface[] = [];
afterEach(() => {
  for (const surface of mounted.splice(0)) surface.destroy();
  globalThis.document.body.replaceChildren();
});

function mount(settings: string): PaginatedSurface {
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  const result = mountPaginatedSurface(container, document(settings), {
    scale: 1,
    measurer: createFixedMeasurer(6, 14),
  });
  if (!result.ok) throw new Error(result.reason);
  mounted.push(result.surface);
  return result.surface;
}

/**
 * The queued layout flushes and the pattern loads that they start, until none is pending. A
 * flush can start a load, and a load queues a flush.
 */
async function settled(): Promise<void> {
  for (let round = 0; round < 3; round++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await hyphenationPatternsLoading();
  }
}

const shown = (surface: PaginatedSurface) =>
  linesOf(surface.layout()).map((line) => line.spans.map((span) => span.text).join(''));

test('a document that hyphenates lays out again when its patterns arrive', async () => {
  forgetHyphenationLanguageForTest('de');
  const surface = mount('<w:autoHyphenation/>');
  expect(shown(surface).some((line) => line.endsWith('-'))).toBe(false);
  await settled();
  const after = shown(surface);
  expect(after[0]).toBe('Die Bundesver-');
  expect(after).toEqual(shown(mount('<w:autoHyphenation/>')));
});

test('a document that does not hyphenate keeps its layout when patterns arrive', async () => {
  forgetHyphenationLanguageForTest('de');
  const surface = mount('');
  const before = surface.layout();
  await loadHyphenationLanguages(['de-DE']);
  await settled();
  expect(surface.layout()).toBe(before);
});

test('a document keeps its words whole without a provider and hyphenates once one is installed', async () => {
  installHyphenationProvider(null);
  const surface = mount('<w:autoHyphenation/>');
  const before = surface.layout();
  expect(shown(surface).some((line) => line.endsWith('-'))).toBe(false);
  installHyphenationProvider(testHyphenationProvider);
  await settled();
  expect(surface.layout()).not.toBe(before);
  expect(shown(surface)[0]).toBe('Die Bundesver-');
});
