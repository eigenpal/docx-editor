import { expect, spyOn, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { openHeadlessDocument } from '../../store/headless-document-view.ts';
import { openTreeSessionView } from '../../binding/tree-session.ts';
import { resolverGlyphFontFamilies } from '../../editor/resolver-glyph-font-families.ts';
import { createDocumentStyleDependencies } from '../document-style-deps.ts';
import * as numberingIndex from '../numbering-index.ts';
import { buildStyleCascadeTable, cascadeParagraphFormatting } from '../style-cascade.ts';
import * as definitions from '../style-definition-reader.ts';
import { createStyleBuildScope, styleBuildScopeOf } from '../style-build-scope.ts';
import { usedNumberingFontFamilies } from '../synthesized-font-families.ts';
import { eastAsianLanguageFontFamilies } from '../east-asian-font-families.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';

// Opening reads one w:styles (CT_Styles, ECMA-376 Part 1 §17.7.4.18) and one w:numbering
// (CT_Numbering, §17.9.16) in layout, font discovery and list marker faces. The scope of one
// view keeps only the last table, which also reads w:settings (CT_Settings, §17.15.1.78).
// Public builders stay independent.

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const STYLE_COUNT = 40;

function stylesXml(): string {
  const styles: string[] = [
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="MS Mincho"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>',
    '<w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault></w:docDefaults>',
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>',
    '<w:style w:type="numbering" w:styleId="Outline"><w:name w:val="Outline"/><w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr></w:style>',
  ];
  for (let i = 0; i < STYLE_COUNT - 2; i += 1) {
    // Every fifth definition repeats the previous id: the last duplicate wins.
    const id = i % 5 === 4 ? `S${i - 1}` : `S${i}`;
    const basedOn = i % 3 === 0 ? 'Normal' : `S${i - 1}`;
    const list = i % 4 === 1 ? '<w:numPr><w:numId w:val="1"/></w:numPr>' : '';
    styles.push(
      `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="Imported ${i}"/><w:basedOn w:val="${basedOn}"/>` +
        `<w:pPr>${list}<w:ind w:left="${i * 20}"/></w:pPr><w:rPr>${i % 2 ? '<w:b/>' : ''}<w:rFonts w:ascii="Face ${i % 3}"/></w:rPr></w:style>`
    );
  }
  return `<w:styles ${W}>${styles.join('')}</w:styles>`;
}

function level(ilvl: number, font: string): string {
  return (
    `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/>` +
    `<w:pPr><w:ind w:left="${720 * (ilvl + 1)}" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/></w:rPr></w:lvl>`
  );
}

function numberingXml(): string {
  return (
    `<w:numbering ${W}>` +
    `<w:abstractNum w:abstractNumId="0">${level(0, 'Marker A')}${level(1, 'Marker B')}</w:abstractNum>` +
    // A duplicate abstract id: the first definition is kept.
    `<w:abstractNum w:abstractNumId="0">${level(0, 'Ignored')}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1"><w:styleLink w:val="Outline"/>${level(0, 'Marker C')}</w:abstractNum>` +
    '<w:abstractNum w:abstractNumId="2"><w:numStyleLink w:val="Outline"/></w:abstractNum>' +
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
    '<w:num w:numId="1"><w:abstractNumId w:val="2"/></w:num>' +
    '<w:num w:numId="2"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="3"/></w:lvlOverride></w:num>' +
    '<w:num w:numId="3"><w:abstractNumId w:val="1"/></w:num>' +
    '</w:numbering>'
  );
}

function documentXml(): string {
  const paragraphs: string[] = [];
  for (let p = 0; p < 60; p += 1) {
    const list =
      p % 3 === 0
        ? `<w:numPr><w:ilvl w:val="${p % 2}"/><w:numId w:val="${(Math.floor(p / 3) % 3) + 1}"/></w:numPr>`
        : '';
    paragraphs.push(
      `<w:p><w:pPr><w:pStyle w:val="S${p % (STYLE_COUNT - 2)}"/>${list}</w:pPr><w:r><w:t>Paragraph ${p} text</w:t></w:r></w:p>`
    );
  }
  return `<w:document ${W}><w:body>${paragraphs.join('')}<w:sectPr/></w:body></w:document>`;
}

const SETTINGS = `<w:settings ${W}><w:defaultTabStop w:val="720"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;

function docx(settings = SETTINGS): Uint8Array {
  const rel = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const override = (part: string, type: string) =>
    `<Override PartName="/word/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        override('document', 'document.main') +
        override('styles', 'styles') +
        override('numbering', 'numbering') +
        override('settings', 'settings') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel('rId1', 'officeDocument', 'word/document.xml')}</Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        rel('rId1', 'styles', 'styles.xml') +
        rel('rId2', 'numbering', 'numbering.xml') +
        rel('rId3', 'settings', 'settings.xml') +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(documentXml()),
    'word/styles.xml': strToU8(stylesXml()),
    'word/numbering.xml': strToU8(numberingXml()),
    'word/settings.xml': strToU8(settings),
  });
}

function open(settings?: string) {
  const opened = openHeadlessDocument(docx(settings));
  if (!opened.ok) throw new Error(opened.reason);
  return opened.view;
}

type View = ReturnType<typeof open>;
const measurer = createFixedMeasurer(6, 14);

/** What opening reads: font discovery, list marker faces, then layout, each in its own view scope. */
function openingReads(fonts: View, markers: View, laid: View) {
  const eastAsian = eastAsianLanguageFontFamilies(
    [fonts.part().root],
    fonts.stylesRoot(),
    fonts.documentThemeFonts(),
    styleBuildScopeOf(fonts)
  );
  const markerFaces = usedNumberingFontFamilies(
    [markers.part().root],
    markers.numberingRoot(),
    markers.stylesRoot(),
    markers.documentThemeFonts(),
    { scope: styleBuildScopeOf(markers) }
  );
  const deps = createDocumentStyleDependencies(laid);
  const layout = layoutSemanticDocument(laid.part(), laid.packageRevision(), {
    measurer,
    session: createLayoutSession(),
    styleCascade: deps.styleCascade(),
    numberingIndex: deps.numberingIndex(),
    defaultTabStopPt: deps.defaultTabStopPt(),
  });
  return {
    eastAsian,
    markerFaces,
    pages: layout.pages,
    cascade: deps.styleCascade(),
    numbering: deps.numberingIndex(),
  };
}

function countBuilds<T>(read: () => T): { styleReads: number; numberingParses: number } {
  const styleReads = spyOn(definitions, 'readStyleDefinition');
  const numberingParses = spyOn(numberingIndex, 'parseNumberingDefinitions');
  try {
    read();
    return {
      styleReads: styleReads.mock.calls.length,
      numberingParses: numberingParses.mock.calls.length,
    };
  } finally {
    styleReads.mockRestore();
    numberingParses.mockRestore();
  }
}

test('one view builds each style table and numbering parse once on opening', () => {
  const view = open();
  expect(countBuilds(() => openingReads(view, view, view))).toEqual({
    styleReads: STYLE_COUNT,
    numberingParses: 1,
  });
});

test('an editor session shares its builds between font discovery, marker faces and layout', () => {
  const opened = openTreeSessionView(docx());
  if (!opened.ok) throw new Error(opened.reason);
  const session = opened.session;
  const counts = countBuilds(() => {
    resolverGlyphFontFamilies(session);
    const deps = createDocumentStyleDependencies(session);
    deps.styleCascade();
    deps.numberingIndex();
  });
  expect(counts).toEqual({ styleReads: STYLE_COUNT, numberingParses: 1 });
});

test('scoped builds answer as separate builds do', () => {
  const shared = open();
  const together = openingReads(shared, shared, shared);
  const apart = openingReads(open(), open(), open());
  expect(together.eastAsian).toEqual(apart.eastAsian);
  expect(together.markerFaces).toEqual(apart.markerFaces);
  expect(together.markerFaces).toEqual(['Marker A', 'Marker B', 'Marker C']);
  expect(together.pages).toEqual(apart.pages);
  expect(together.cascade).toEqual(apart.cascade);
  expect(together.numbering).toEqual(apart.numbering);
  // The last duplicate id wins: the first S3 is based on S2, the repeated one on itself.
  expect(together.cascade.styles.get('S3')?.basedOn).toBe('S3');
  // Inherited defaults reach every paragraph style.
  for (const id of together.cascade.styles.keys()) {
    const pPr = readOoxmlPart(`<w:pPr ${W}><w:pStyle w:val="${id}"/></w:pPr>`, {
      name: '/word/document.xml',
      contentType: 'application/xml',
    });
    if (!pPr.ok) throw new Error(pPr.reason);
    const root = pPr.part.root as OoxmlElement;
    expect(cascadeParagraphFormatting(together.cascade, root)).toEqual(
      cascadeParagraphFormatting(apart.cascade, root)
    );
  }
});

test('public builders return independent results', () => {
  const view = open();
  const root = view.stylesRoot();
  const theme = view.documentThemeFonts();
  const first = buildStyleCascadeTable(root, theme);
  const second = buildStyleCascadeTable(root, theme);
  expect(second).not.toBe(first);
  expect(second).toEqual(first);
  (first.styles as Map<string, unknown>).delete('S3');
  expect(buildStyleCascadeTable(root, theme).styles.has('S3')).toBe(true);
  const index = numberingIndex.buildNumberingIndex(view.numberingRoot());
  const again = numberingIndex.buildNumberingIndex(view.numberingRoot());
  expect(again.nums).not.toBe(index.nums);
  expect(again.abstractNums).not.toBe(index.abstractNums);
  (index.nums as Map<string, unknown>).delete('1');
  expect(numberingIndex.buildNumberingIndex(view.numberingRoot()).nums.has('1')).toBe(true);
  // A scope never hands its builds to public callers.
  const scoped = styleBuildScopeOf(view).styleCascade(root, theme);
  expect(buildStyleCascadeTable(root, theme)).not.toBe(scoped);
});

test('font reads keep only the latest theme and style definitions', () => {
  const view = open();
  const root = view.stylesRoot();
  const theme = view.documentThemeFonts();
  const otherTheme = { ...theme, minor: 'Alternate' };
  const settings = view.settingsRoot();
  const scope = createStyleBuildScope(view);
  const first = scope.styleCascade(root, theme);
  expect(scope.styleCascade(root, theme)).toBe(first);
  const changed = scope.styleCascade(root, otherTheme);
  expect(changed).not.toBe(first);
  expect(changed).toEqual(buildStyleCascadeTable(root, otherTheme, settings));
  const rebuilt = scope.styleCascade(root, theme);
  expect(rebuilt).not.toBe(first);
  expect(rebuilt).toEqual(first);
  const replaced = scope.styleCascade(open().stylesRoot(), theme);
  expect(scope.styleCascade(root, theme)).not.toBe(rebuilt);
  expect(replaced).toEqual(buildStyleCascadeTable(root, theme, settings));
});

test('font discovery reads the table of the layout, whatever its language', () => {
  for (const settings of [
    SETTINGS,
    // The table holds the default language only with w:autoHyphenation (§17.15.1.10).
    SETTINGS.replace('<w:compat>', '<w:autoHyphenation/><w:compat>'),
  ]) {
    const view = open(settings);
    const root = view.stylesRoot();
    const theme = view.documentThemeFonts();
    const scope = styleBuildScopeOf(view);
    scope.styleCascade(root, theme);
    for (const defaultLanguage of ['en-US', 'de-DE']) {
      const table = createDocumentStyleDependencies(view, { defaultLanguage }).styleCascade();
      expect(table).toEqual(
        buildStyleCascadeTable(root, theme, view.settingsRoot(), defaultLanguage)
      );
      expect(scope.styleCascade(root, theme)).toBe(table!);
    }
  }
});

test('a change of w:settings replaces the shared table', () => {
  const view = open();
  const other = open(SETTINGS.replace('w:val="15"', 'w:val="12"'));
  let settings = view.settingsRoot();
  const scope = createStyleBuildScope({ settingsRoot: () => settings });
  const first = scope.styleCascade(view.stylesRoot(), view.documentThemeFonts());
  settings = other.settingsRoot();
  const next = scope.styleCascade(view.stylesRoot(), view.documentThemeFonts());
  expect(next).not.toBe(first);
  expect(next).toEqual(
    buildStyleCascadeTable(view.stylesRoot(), view.documentThemeFonts(), settings)
  );
});

test('scoped numbering keeps each index object and picture bullet heights', () => {
  const view = open();
  const root = view.numberingRoot();
  const scope = createStyleBuildScope(view);
  const first = scope.numberingIndex(root);
  const second = scope.numberingIndex(root, () => 12);
  expect(second).not.toBe(first);
  expect(second.abstractNums).toBe(first.abstractNums);
  expect(second.nums).toBe(first.nums);
  expect(first).toEqual(numberingIndex.buildNumberingIndex(root));
  // Duplicate ids keep the first definition.
  expect(first.nums.get('1')?.abstractNumId).toBe('0');
  expect(first.abstractNums.get('0')?.levels.size).toBe(2);
  expect(first.nums.get('2')?.overrides.get(0)?.startOverride).toBe(3);
  expect(scope.numberingIndex(null)).not.toBe(scope.numberingIndex(null));
  // Another numbering root replaces the shared definitions.
  scope.numberingIndex(open().numberingRoot());
  expect(scope.numberingIndex(root).nums).not.toBe(first.nums);
});

test('a later index retains the shared definitions after the first index goes away', async () => {
  const view = open();
  const scope = createStyleBuildScope(view);
  const root = view.numberingRoot();
  const kept = (() => {
    const first = scope.numberingIndex(root);
    const second = scope.numberingIndex(root);
    expect(second.nums).toBe(first.nums);
    return second;
  })();
  // WeakRef targets survive until the end of the job that read them.
  await new Promise((resolve) => setTimeout(resolve, 0));
  Bun.gc(true);
  const next = scope.numberingIndex(root);
  expect(next.abstractNums).toBe(kept.abstractNums);
  expect(next.nums).toBe(kept.nums);
});
