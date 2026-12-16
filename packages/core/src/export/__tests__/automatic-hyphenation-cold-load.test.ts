// An export of a document with `w:autoHyphenation` (ECMA-376 Part 1, §17.15.1.10) in a process
// that has not loaded the patterns yet. The first pass starts the loads; the export waits for
// them and lays out again, so the body, a table cell, and the header all hyphenate the first
// time, as they do in a process with the patterns already loaded.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { forEachSemanticSpan } from '../../layout/export-traversal.ts';
import {
  forgetHyphenationLanguageForTest,
  hyphenationPatternsLoading,
  installHyphenationProvider,
  loadHyphenationLanguages,
} from '../../layout/hyphenation/hyphenation-languages.ts';
import { testHyphenationProvider } from '../../layout/__tests__/hyphenation-test-provider.ts';
import { openDocumentForExport } from '../export-session.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

beforeAll(() => installHyphenationProvider(testHyphenationProvider));
afterAll(() => installHyphenationProvider(null));

const run = (text: string, lang: string) =>
  `<w:r><w:rPr><w:lang w:val="${lang}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

type NoteStory = 'footnote' | 'endnote';

function document(settings = '<w:autoHyphenation/>', note?: NoteStory): Uint8Array {
  const body =
    `<w:p>${run('Die Bundesverfassungsgerichtsentscheidung und die Donaudampfschifffahrt', 'de-DE')}</w:p>` +
    '<w:tbl><w:tblPr><w:tblW w:w="2200" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2200"/></w:tblGrid>' +
    `<w:tr><w:tc><w:p>${run('Et stort forsikringsselskap og arbeidsmarkedsdepartementet', 'nb-NO')}</w:p></w:tc></w:tr></w:tbl>` +
    (note ? `<w:p><w:r><w:${note}Reference w:id="1"/></w:r></w:p>` : '<w:p/>');
  const header = `<w:p>${run('Et forsikringsselskab og arbejdsmarkedet', 'da-DK')}</w:p>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${MAIN}.settings+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${MAIN}.header+xml"/>` +
        (note
          ? `<Override PartName="/word/${note}s.xml" ContentType="${MAIN}.${note}s+xml"/>`
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rId2" Type="${R}/settings" Target="settings.xml"/>` +
        (note ? `<Relationship Id="rId3" Type="${R}/${note}s" Target="${note}s.xml"/>` : '') +
        '</Relationships>'
    ),
    ...(note
      ? {
          [`word/${note}s.xml`]: strToU8(
            `<w:${note}s xmlns:w="${W}"><w:${note} w:id="1"><w:p>` +
              run(
                'Die Bundesverfassungsgerichtsentscheidung und die Donaudampfschifffahrt',
                'de-DE'
              ) +
              `</w:p></w:${note}></w:${note}s>`
          ),
        }
      : {}),
    'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}">${settings}</w:settings>`),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${header}</w:hdr>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}` +
        '<w:sectPr><w:headerReference w:type="default" r:id="rId1"/><w:pgSz w:w="3000" w:h="9000"/>' +
        '<w:pgMar w:left="400" w:right="400" w:top="1000" w:bottom="200" w:header="100"/></w:sectPr>' +
        '</w:body></w:document>'
    ),
  });
}

async function exportedLines(note?: NoteStory): Promise<string> {
  const opened = openDocumentForExport(document(undefined, note));
  if (!opened.ok) throw new Error('The document did not open');
  try {
    const layout = await opened.session.layout();
    const spans: string[] = [];
    forEachSemanticSpan(layout, ({ story, span }) => {
      if (!note || story === note) spans.push(span.text);
    });
    return spans.join('|');
  } finally {
    opened.session.dispose();
  }
}

test('the first export in a process hyphenates the body, a table cell, and the header', async () => {
  for (const language of ['de', 'nb', 'da']) forgetHyphenationLanguageForTest(language);
  const cold = await exportedLines();
  expect(hyphenationPatternsLoading()).toBeNull();
  const warm = await exportedLines();
  expect(cold).toBe(warm);
  // German in the body, Norwegian in the cell, Danish in the header.
  expect(cold).toContain('Bundesver|-');
  expect(cold).toContain('arbeidsmarkeds|-');
  expect(cold).toContain('forsikrings|-');
});

for (const story of ['footnote', 'endnote'] as const) {
  test(`the first export hyphenates ${story} text when its patterns arrive`, async () => {
    forgetHyphenationLanguageForTest('de');
    const cold = await exportedLines(story);
    const warm = await exportedLines(story);
    expect(warm).toContain('Bundesver|-');
    expect(cold).toBe(warm);
  });
}

// A provider whose loads never settle, as a host loader that waits on a network fetch that hangs.
const hangingProvider = {
  patternSetOf: (tag: string) => (tag.toLowerCase().startsWith('de') ? 'de' : undefined),
  load: () => new Promise<never>(() => {}),
};

test('a pattern load that hangs does not hold an export without automatic hyphenation', async () => {
  installHyphenationProvider(hangingProvider);
  try {
    const opened = openDocumentForExport(document(''), { resourceTimeoutMs: 60_000 });
    if (!opened.ok) throw new Error('The document did not open');
    try {
      const layout = await opened.session.layout();
      expect(layout.pages.length).toBeGreaterThan(0);
    } finally {
      opened.session.dispose();
    }
  } finally {
    installHyphenationProvider(testHyphenationProvider);
  }
});

test('an export stops waiting for a pattern load at the resource time limit and says so', async () => {
  installHyphenationProvider(hangingProvider);
  try {
    const opened = openDocumentForExport(document(), { resourceTimeoutMs: 100 });
    if (!opened.ok) throw new Error('The document did not open');
    try {
      const started = Date.now();
      const layout = await opened.session.layout();
      expect(Date.now() - started).toBeLessThan(5_000);
      const spans: string[] = [];
      forEachSemanticSpan(layout, ({ span }) => spans.push(span.text));
      // No automatic hyphens, and a warning that the patterns did not arrive.
      expect(spans.join('|')).not.toContain('|-');
      expect(layout.contentWarnings).toContainEqual({
        code: 'hyphenation-patterns-unavailable',
        partName: '/word/settings.xml',
      });
    } finally {
      opened.session.dispose();
    }
    // The load goes on for other sessions and editors.
    expect(hyphenationPatternsLoading()).not.toBeNull();
  } finally {
    installHyphenationProvider(testHyphenationProvider);
  }
});

// A provider whose loads reject at once, as a runner that cannot run a dynamic `import()`.
const failingProvider = {
  patternSetOf: (tag: string) => (tag.toLowerCase().startsWith('de') ? 'de' : undefined),
  load: () => Promise.reject(new Error('A dynamic import is not available')),
};

test('a pattern load that fails does not hold an export, and the export says so', async () => {
  installHyphenationProvider(failingProvider);
  try {
    const opened = openDocumentForExport(document(), { resourceTimeoutMs: 60_000 });
    if (!opened.ok) throw new Error('The document did not open');
    try {
      const started = Date.now();
      const layout = await opened.session.layout();
      // Far below half of the 60 s limit: the export does not wait for a failed load.
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(layout.contentWarnings).toContainEqual({
        code: 'hyphenation-patterns-unavailable',
        partName: '/word/settings.xml',
      });
    } finally {
      opened.session.dispose();
    }
  } finally {
    installHyphenationProvider(testHyphenationProvider);
  }
});

test('a stuck load for another language does not hold an export', async () => {
  // German never loads; Danish and Norwegian load from the test dictionary.
  installHyphenationProvider({
    patternSetOf: (tag) =>
      tag.toLowerCase().startsWith('de') ? 'de' : testHyphenationProvider.patternSetOf(tag),
    load: (set) =>
      set === 'de' ? new Promise<never>(() => {}) : testHyphenationProvider.load(set),
  });
  try {
    void loadHyphenationLanguages(['de-DE']);
    const header = '<w:p><w:r><w:rPr><w:lang w:val="da-DK"/></w:rPr><w:t>x</w:t></w:r></w:p>';
    const bytes = zipSync({
      ...unzipSync(document()),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body>` +
          `<w:p>${run('Et forsikringsselskab og arbejdsmarkedet', 'da-DK')}</w:p>` +
          '<w:sectPr><w:pgSz w:w="3000" w:h="9000"/>' +
          '<w:pgMar w:left="400" w:right="400" w:top="200" w:bottom="200"/></w:sectPr>' +
          '</w:body></w:document>'
      ),
      'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${header}</w:hdr>`),
    });
    const opened = openDocumentForExport(bytes, { resourceTimeoutMs: 60_000 });
    if (!opened.ok) throw new Error('The document did not open');
    try {
      const started = Date.now();
      const layout = await opened.session.layout();
      expect(Date.now() - started).toBeLessThan(5_000);
      const spans: string[] = [];
      forEachSemanticSpan(layout, ({ span }) => spans.push(span.text));
      expect(spans.join('|')).toContain('forsikrings|-');
      expect(layout.contentWarnings ?? []).not.toContainEqual(
        expect.objectContaining({ code: 'hyphenation-patterns-unavailable' })
      );
    } finally {
      opened.session.dispose();
    }
  } finally {
    installHyphenationProvider(testHyphenationProvider);
  }
});
