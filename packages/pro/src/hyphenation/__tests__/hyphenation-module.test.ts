/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The hyphenation module in an editor. `w:autoHyphenation` (ECMA-376 Part 1, §17.15.1.10) turns
// hyphenation on and the run language `w:lang` (§17.3.2.20) selects the patterns. Without the
// module the engine keeps words whole. With `preload`, the first layout already hyphenates.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  createDocxEditor,
  languageChoices,
  type DocxEditorInstance,
} from '@docx-editor.dev/core/editor';
import { installHyphenationProvider } from '@docx-editor.dev/core/layout';
import { zipDocument } from '../../collaboration/__tests__/document-peer-support.ts';
import { hyphenationModule, installHyphenation } from '../index.ts';
import { ALL_PACKAGE_PATTERNS, PACKAGE_PATTERNS } from './package-patterns.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const SETTINGS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

const paragraph = (lang: string, text: string) =>
  `<w:p><w:r>${lang ? `<w:rPr><w:lang w:val="${lang}"/></w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

function document(lang: string, text: string, ...more: [string, string][]): Uint8Array {
  return zipDocument(
    paragraph(lang, text) +
      more.map(([moreLang, moreText]) => paragraph(moreLang, moreText)).join('') +
      '<w:sectPr><w:pgSz w:w="3600" w:h="9000"/>' +
      '<w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="400"/></w:sectPr>',
    {
      overrides:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${SETTINGS}" Target="settings.xml"/></Relationships>`,
      extraXml: {
        'word/settings.xml': `<w:settings xmlns:w="${W}"><w:autoHyphenation/></w:settings>`,
      },
    }
  );
}

const editors: DocxEditorInstance[] = [];
beforeEach(() => installHyphenationProvider(null));
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  globalThis.document.body.replaceChildren();
  installHyphenationProvider(null);
});

function open(bytes: Uint8Array, modules: Parameters<typeof createDocxEditor>[0]['modules'] = []) {
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  const editor = createDocxEditor({ container, document: bytes, modules, fonts: [] });
  editors.push(editor);
  return editor;
}

const shown = (editor: DocxEditorInstance) =>
  editor
    .surface!.layout()
    .pages.flatMap((page) =>
      page.fragments.flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
    )
    .map((line) =>
      line.spans
        .map((span) => span.text)
        .join('')
        .trimEnd()
    );
const hyphenates = (editor: DocxEditorInstance) => shown(editor).some((line) => line.endsWith('-'));

const GERMAN = 'Die Bundesverfassungsgerichtsentscheidung und die Donaudampfschifffahrt';

test('without the module a document keeps its words whole', async () => {
  const editor = open(document('de-DE', GERMAN));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(hyphenates(editor)).toBe(false);
});

test('with preloaded languages the first layout already hyphenates', async () => {
  await installHyphenation({ patterns: PACKAGE_PATTERNS, preload: ['de-DE'] });
  const editor = open(document('de-DE', GERMAN), [
    hyphenationModule({ patterns: PACKAGE_PATTERNS }),
  ]);
  expect(hyphenates(editor)).toBe(true);
});

test('the module hyphenates Norwegian after its patterns load, and leaves Italian whole', async () => {
  const norwegian = open(
    document('nb-NO', 'Et stort forsikringsselskap og arbeidsmarkedsdepartementet'),
    [hyphenationModule({ patterns: PACKAGE_PATTERNS, licenseKey: 'test-key' })]
  );
  for (let i = 0; i < 100 && !hyphenates(norwegian); i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(hyphenates(norwegian)).toBe(true);
  const italian = open(
    document('it-IT', 'La costituzionalizzazione delle istituzioni internazionali'),
    [hyphenationModule({ patterns: PACKAGE_PATTERNS })]
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(hyphenates(italian)).toBe(false);
});

// `w:autoHyphenation` (ECMA-376 Part 1, 17.15.1.10, `CT_OnOff`) is on in both documents, and
// `w:lang` (ECMA-376 Part 1, 17.3.2.20, `CT_Language`) selects the patterns.
test('English and Spanish hyphenate with their patterns, and stay whole without them', async () => {
  const texts = [
    [
      'en-US',
      'The internationalization representatives and their telecommunications responsibilities',
    ],
    ['es-ES', 'La internacionalización y las responsabilidades gubernamentales administrativas'],
  ] as const;
  await installHyphenation({ patterns: PACKAGE_PATTERNS, preload: ['en-US', 'es-ES'] });
  for (const [tag, text] of texts) {
    const editor = open(document(tag, text), [hyphenationModule({ patterns: PACKAGE_PATTERNS })]);
    expect(shown(editor).join('')).toContain(text.split(' ')[1]!);
    expect(hyphenates(editor)).toBe(false);
  }
  await installHyphenation({ patterns: ALL_PACKAGE_PATTERNS, preload: ['en-US', 'es-ES'] });
  for (const [tag, text] of texts) {
    const editor = open(document(tag, text), [
      hyphenationModule({ patterns: ALL_PACKAGE_PATTERNS }),
    ]);
    expect(hyphenates(editor)).toBe(true);
  }
});

test('a language that the host supplies hyphenates in the editor', async () => {
  const patterns = {
    sv: () => ({ leftMin: 2, rightMin: 2, patterns: 's1b g1s', exceptions: '' }),
  };
  await installHyphenation({ patterns, preload: ['sv-SE'] });
  const editor = open(
    document('sv-SE', 'Det stora försäkringsbolaget och arbetsmarknadsdepartementet'),
    [hyphenationModule({ patterns })]
  );
  expect(hyphenates(editor)).toBe(true);
});

// `w:lang` (ECMA-376 Part 1, 17.3.2.20, `CT_Language`) holds the full `ST_Lang` tag (22.9.2.6), so
// two regions of one language can use different patterns in one document.
test('regional patterns break words at their own points, and other regions use the language', async () => {
  const word = 'abcdefghijklmnopqrstuvwxyz';
  const patterns = {
    en: () => ({ leftMin: 2, rightMin: 2, patterns: 'h1i', exceptions: '' }),
    'en-GB': () => ({ leftMin: 2, rightMin: 2, patterns: 'k1l', exceptions: '' }),
  };
  await installHyphenation({ patterns, preload: ['en-US', 'en-GB'] });
  const modules = [hyphenationModule({ patterns })];
  const editor = open(document('en-US', word, ['en-GB', word], ['en-AU', word]), modules);
  expect(shown(editor).filter((line) => line.endsWith('-'))).toEqual([
    'abcdefgh-',
    'abcdefghijk-',
    'abcdefgh-',
  ]);
  // The picker marks a language only when a key serves it.
  const british = { 'en-GB': patterns['en-GB'] };
  await installHyphenation({ patterns: british, preload: ['en-GB'] });
  const marked = languageChoices(null, 'en', [{ tag: 'en-GB' }, { tag: 'en-US' }]);
  expect(marked.map((choice) => choice.hyphenates)).toEqual([true, false]);
  const alone = open(document('en-US', word, ['en-GB', word]), [
    hyphenationModule({ patterns: british }),
  ]);
  expect(shown(alone).filter((line) => line.endsWith('-'))).toEqual(['abcdefghijk-']);
});

test('languages from a pattern package and from the host hyphenate side by side', async () => {
  const patterns = {
    ...PACKAGE_PATTERNS,
    sv: () => ({ leftMin: 2, rightMin: 2, patterns: 's1b g1s', exceptions: '' }),
  };
  await installHyphenation({ patterns, preload: ['de-DE', 'sv-SE'] });
  const editor = open(
    document('de-DE', GERMAN, [
      'sv-SE',
      'Det stora försäkringsbolaget och arbetsmarknadsdepartementet',
    ]),
    [hyphenationModule({ patterns })]
  );
  const lines = shown(editor);
  const swedishStart = lines.findIndex((line) => line.startsWith('Det'));
  expect(lines.slice(0, swedishStart).some((line) => line.endsWith('-'))).toBe(true);
  expect(lines.slice(swedishStart).some((line) => line.endsWith('-'))).toBe(true);
  const marked = languageChoices(null, 'en', [
    { tag: 'de-DE' },
    { tag: 'sv-SE' },
    { tag: 'it-IT' },
  ]);
  expect(marked.map((choice) => [choice.tag, choice.hyphenates])).toEqual([
    ['de-DE', true],
    ['sv-SE', true],
    ['it-IT', false],
  ]);
});

test('an editor hyphenates text that names no language in its default language', async () => {
  await installHyphenation({ patterns: PACKAGE_PATTERNS, preload: ['de-DE'] });
  const untagged = document('', GERMAN);
  expect(hyphenates(open(untagged, [hyphenationModule({ patterns: PACKAGE_PATTERNS })]))).toBe(
    false
  );
  expect(
    hyphenates(
      open(untagged, [hyphenationModule({ patterns: PACKAGE_PATTERNS, defaultLanguage: 'de-DE' })])
    )
  ).toBe(true);
  // A language that the text names wins over the default.
  const english = document('en-US', GERMAN);
  expect(
    hyphenates(
      open(english, [hyphenationModule({ patterns: PACKAGE_PATTERNS, defaultLanguage: 'de-DE' })])
    )
  ).toBe(false);
  expect(() =>
    hyphenationModule({ patterns: PACKAGE_PATTERNS, defaultLanguage: 'de' })
  ).not.toThrow();
  expect(() => hyphenationModule({ patterns: PACKAGE_PATTERNS, defaultLanguage: 'de DE' })).toThrow(
    /language tag/
  );
});

test('the module and the install refuse options without a language', () => {
  for (const options of [undefined, {}, { patterns: {} }, { patterns: null }] as never[]) {
    expect(() => hyphenationModule(options)).toThrow(/patterns option/);
    expect(() => installHyphenation(options)).toThrow(/patterns option/);
  }
});
