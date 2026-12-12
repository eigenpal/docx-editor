// `inspectHyphenationSupport`: `w:autoHyphenation` (ECMA-376 Part 1, §17.15.1.10) and the
// `w:lang` tags (§17.3.2.20, `CT_Language`; `ST_Lang`, §22.9.2.6) in the document defaults
// (§17.7.5.5), the styles, and the story parts, each checked against the installed provider.
import { afterEach, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { inspectHyphenationSupport } from '../index.ts';
import {
  hyphenationProviderInstalled,
  installHyphenationProvider,
} from '../hyphenation/hyphenation-languages.ts';
import { testHyphenationProvider } from './hyphenation-test-provider.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

interface Parts {
  readonly settings?: string;
  readonly styles?: string;
  readonly body?: string;
  readonly header?: string;
}

const run = (lang: string, text = 'Text') =>
  `<w:p><w:r><w:rPr>${lang}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;

function packageOf(parts: Parts): OoxmlPackage {
  const overrides = [
    `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>`,
    `<Override PartName="/word/settings.xml" ContentType="${MAIN}.settings+xml"/>`,
    `<Override PartName="/word/styles.xml" ContentType="${MAIN}.styles+xml"/>`,
    `<Override PartName="/word/header1.xml" ContentType="${MAIN}.header+xml"/>`,
  ];
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `${overrides.join('')}</Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId2" Type="${R}/settings" Target="settings.xml"/>` +
        `<Relationship Id="rId3" Type="${R}/styles" Target="styles.xml"/>` +
        `<Relationship Id="rId4" Type="${R}/header" Target="header1.xml"/></Relationships>`
    ),
    'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}">${parts.settings ?? ''}</w:settings>`),
    'word/styles.xml': strToU8(`<w:styles xmlns:w="${W}">${parts.styles ?? ''}</w:styles>`),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${parts.header ?? '<w:p/>'}</w:hdr>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${parts.body ?? '<w:p/>'}` +
        '<w:sectPr><w:headerReference w:type="default" r:id="rId4"/></w:sectPr></w:body></w:document>'
    ),
  });
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.package;
}

afterEach(() => installHyphenationProvider(null));

test('the settings part turns automatic hyphenation on or off', () => {
  expect(inspectHyphenationSupport(packageOf({})).autoHyphenation).toBe(false);
  expect(
    inspectHyphenationSupport(packageOf({ settings: '<w:autoHyphenation/>' })).autoHyphenation
  ).toBe(true);
  expect(
    inspectHyphenationSupport(packageOf({ settings: '<w:autoHyphenation w:val="false"/>' }))
      .autoHyphenation
  ).toBe(false);
});

test('languages come from the defaults, the styles, the body, and a header', () => {
  const report = inspectHyphenationSupport(
    packageOf({
      styles:
        '<w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="en-US" w:eastAsia="ja-JP" w:bidi="ar-SA"/>' +
        '</w:rPr></w:rPrDefault></w:docDefaults>' +
        '<w:style w:type="paragraph" w:styleId="Quote"><w:rPr><w:lang w:val="da-DK"/></w:rPr></w:style>',
      body: run('<w:lang w:val="de-DE"/>') + run('<w:lang w:val="DE-de"/>'),
      header: run('<w:lang w:val="fi-FI"/>'),
    })
  );
  // `w:eastAsia` names East Asian text, which does not hyphenate, so it is not listed.
  expect(report.languages.map((language) => language.tag)).toEqual([
    'en-US',
    'ar-SA',
    'da-DK',
    'de-DE',
    'fi-FI',
  ]);
  expect(report.complete).toBe(true);
  expect(Object.isFrozen(report)).toBe(true);
  expect(Object.isFrozen(report.languages)).toBe(true);
});

test('without a provider no language is supported', () => {
  const report = inspectHyphenationSupport(
    packageOf({ settings: '<w:autoHyphenation/>', body: run('<w:lang w:val="de-DE"/>') })
  );
  expect(hyphenationProviderInstalled()).toBe(false);
  expect(report).toEqual({
    autoHyphenation: true,
    moduleInstalled: false,
    languages: [{ tag: 'de-DE', supported: false }],
    defaultLanguage: null,
    complete: true,
  });
});

test('with a provider each language reports whether it has patterns', () => {
  installHyphenationProvider(testHyphenationProvider);
  const report = inspectHyphenationSupport(
    packageOf({
      settings: '<w:autoHyphenation/>',
      body: run('<w:lang w:val="nb-NO"/>') + run('<w:lang w:val="fr-FR"/>'),
    })
  );
  expect(report.moduleInstalled).toBe(true);
  expect(report.languages).toEqual([
    { tag: 'nb-NO', supported: true },
    { tag: 'fr-FR', supported: false },
  ]);
});

test('values that are not language tags are left out, and keys stay safe', () => {
  installHyphenationProvider(testHyphenationProvider);
  const hostile = [
    '__proto__',
    'constructor',
    'x-none',
    '0407',
    'de-DE<script>',
    `de-${'a'.repeat(40)}`,
    'de-DE-1901-aaaa-bbbb-cccc',
    '%s%s',
    '',
  ];
  const report = inspectHyphenationSupport(
    packageOf({
      body: hostile
        .map((tag) =>
          run(`<w:lang w:val="${tag.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}"/>`)
        )
        .join(''),
    })
  );
  expect(report.languages).toEqual([]);
  expect(report.complete).toBe(true);
  expect(({} as Record<string, unknown>).supported).toBeUndefined();
});

test('a document with more distinct tags than the budget reports an incomplete scan', () => {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const tags: string[] = [];
  for (const first of letters) for (const second of letters.slice(0, 4)) tags.push(first + second);
  const report = inspectHyphenationSupport(
    packageOf({ body: tags.map((tag) => run(`<w:lang w:val="${tag}"/>`)).join('') })
  );
  expect(tags.length).toBeGreaterThan(64);
  expect(report.languages).toHaveLength(64);
  expect(report.complete).toBe(false);
});

test('the default language comes from the run defaults, or else the default paragraph style', () => {
  const defaultsOf = (styles: string) =>
    inspectHyphenationSupport(packageOf({ styles })).defaultLanguage;
  const defaults =
    '<w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="de-AT"/></w:rPr></w:rPrDefault></w:docDefaults>';
  const normal = (lang: string, isDefault = '1') =>
    `<w:style w:type="paragraph" w:default="${isDefault}" w:styleId="Normal"><w:rPr><w:lang w:val="${lang}"/></w:rPr></w:style>`;
  expect(defaultsOf('')).toBeNull();
  expect(defaultsOf(defaults + normal('da-DK'))).toBe('de-AT');
  expect(defaultsOf(normal('da-DK'))).toBe('da-DK');
  expect(defaultsOf(normal('da-DK', '0'))).toBeNull();
  expect(defaultsOf(normal('x-none'))).toBeNull();
});
