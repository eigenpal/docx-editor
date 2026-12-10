// Text whose `w:lang` (ECMA-376 Part 1, §17.3.2.20) names no language at any level of the style
// hierarchy. The standard lets the application choose its language, so the host can name one
// with `defaultLanguage`. A language that the run, its style, or the document defaults name
// always wins over it.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { forEachSemanticSpan } from '../../layout/export-traversal.ts';
import { installHyphenationProvider } from '../../layout/hyphenation/hyphenation-languages.ts';
import { testHyphenationProvider } from '../../layout/__tests__/hyphenation-test-provider.ts';
import { openDocumentForExport } from '../export-session.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const GERMAN = 'Die Bundesverfassungsgerichtsentscheidung und die Donaudampfschifffahrt';

beforeAll(() => installHyphenationProvider(testHyphenationProvider));
afterAll(() => installHyphenationProvider(null));

/** A document with hyphenation on, one paragraph, and an optional run or default language. */
function document(options: { run?: string; defaults?: string } = {}): Uint8Array {
  const rPr = options.run ? `<w:rPr><w:lang w:val="${options.run}"/></w:rPr>` : '';
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${MAIN}.settings+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="${MAIN}.styles+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${R}/settings" Target="settings.xml"/>` +
        `<Relationship Id="rId3" Type="${R}/styles" Target="styles.xml"/></Relationships>`
    ),
    'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}"><w:autoHyphenation/></w:settings>`),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
        (options.defaults ? `<w:lang w:val="${options.defaults}"/>` : '') +
        '</w:rPr></w:rPrDefault></w:docDefaults></w:styles>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:r>${rPr}<w:t xml:space="preserve">${GERMAN}</w:t></w:r></w:p>` +
        '<w:sectPr><w:pgSz w:w="3000" w:h="9000"/><w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="400"/></w:sectPr>' +
        '</w:body></w:document>'
    ),
  };
  return zipSync(files);
}

async function hyphenates(bytes: Uint8Array, defaultLanguage?: string): Promise<boolean> {
  const opened = openDocumentForExport(bytes, defaultLanguage ? { defaultLanguage } : {});
  if (!opened.ok) throw new Error('The document did not open');
  try {
    const spans: string[] = [];
    forEachSemanticSpan(await opened.session.layout(), ({ span }) => spans.push(span.text));
    return spans.includes('-');
  } finally {
    opened.session.dispose();
  }
}

test('text that names no language keeps its words whole without a default language', async () => {
  expect(await hyphenates(document())).toBe(false);
});

test('text that names no language hyphenates in the default language', async () => {
  expect(await hyphenates(document(), 'de-DE')).toBe(true);
  expect(await hyphenates(document(), 'not a tag')).toBe(false);
});

test('a language that the run or the document defaults name wins over the default', async () => {
  expect(await hyphenates(document({ run: 'en-US' }), 'de-DE')).toBe(false);
  expect(await hyphenates(document({ defaults: 'en-US' }), 'de-DE')).toBe(false);
  expect(await hyphenates(document({ defaults: 'de-DE' }), 'en-US')).toBe(true);
});
