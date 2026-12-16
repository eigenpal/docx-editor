/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The output keeps the original's document defaults (§17.7.5.1). When the two documents show
// other defaults, the difference goes into the default paragraph style (§17.7.4.17) with a
// record of the original style's properties: `w:pPrChange` (§17.13.5.29) and `w:rPrChange`
// (§17.13.5.31). Each test reads the look through the engine's own style cascade and run and
// paragraph resolvers, so it checks what the editor paints.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import {
  applyTreeOp,
  readOoxmlPackage,
  readOoxmlPart,
  serializeOoxmlPart,
  stylesPartOf,
  type OoxmlElement,
  type OoxmlPackage,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import {
  buildStyleCascadeTable,
  cascadeParagraphFormatting,
  cascadeRunProperties,
  cascadeTableFormatting,
  tableCellStyleFormatting,
} from '../../../../core/src/layout/style-cascade.ts';
import { resolveRunStyle } from '../../../../core/src/layout/run-style.ts';
import { isRunKerningEnabled } from '../../../../core/src/layout/run-kerning.ts';
import {
  cascadedParagraphBorders,
  paragraphLineSpacing,
  paragraphSpacing,
} from '../../../../core/src/layout/paragraph-style.ts';
import { cascadedTabStops } from '../../../../core/src/layout/paragraph-tabs.ts';
import { compareDocuments } from '../index.ts';
import { selfCheck } from '../self-check.ts';
import { reviewModule } from '../../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const DATE = new Date('2026-01-10T12:00:00Z');
const SAME = '<w:p><w:r><w:t>Same text.</w:t></w:r></w:p>';

/** A package with `styles` as the content of `w:styles`, or no styles part when null. */
function docx(styles: string | null, body = SAME): Uint8Array {
  const files: Record<string, string> = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${CT}.document.main+xml"/>${styles === null ? '' : `<Override PartName="/word/styles.xml" ContentType="${CT}.styles+xml"/>`}</Types>`,
    '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${styles === null ? '' : `<Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/>`}</Relationships>`,
    'word/document.xml': `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`,
  };
  if (styles !== null) files['word/styles.xml'] = `<w:styles xmlns:w="${W}">${styles}</w:styles>`;
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

const defaults = (rPr: string | null, pPr: string | null) =>
  `<w:docDefaults>${rPr === null ? '' : `<w:rPrDefault><w:rPr>${rPr}</w:rPr></w:rPrDefault>`}${pPr === null ? '' : `<w:pPrDefault><w:pPr>${pPr}</w:pPr></w:pPrDefault>`}</w:docDefaults>`;
const style = (type: string, id: string, inner = '', isDefault = false) =>
  `<w:style w:type="${type}"${isDefault ? ' w:default="1"' : ''} w:styleId="${id}"><w:name w:val="${id}"/>${inner}</w:style>`;
const normal = (inner = '', id = 'Normal') => style('paragraph', id, inner, true);
/** A revised default style whose own formatting differs, with no effect on the look read here. */
const edited = () => normal('<w:pPr><w:keepLines w:val="0"/></w:pPr>');

const CALIBRI = defaults(
  '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="SimSun"/><w:color w:val="FF0000"/><w:sz w:val="22"/><w:lang w:val="en-US"/>',
  '<w:spacing w:after="160" w:line="259" w:lineRule="auto"/>'
);
const APTOS = defaults(
  '<w:rFonts w:ascii="Aptos" w:hAnsi="Aptos"/><w:sz w:val="24"/>',
  '<w:spacing w:after="200" w:line="276" w:lineRule="auto"/>'
);
const GRID = style(
  'table',
  'TableGrid',
  '<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="18"/></w:rPr>'
);
const TITLE = style('paragraph', 'Title', '<w:rPr><w:sz w:val="56"/></w:rPr>');
const heading = (size: number) =>
  style(
    'paragraph',
    'Heading1',
    `<w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="${size}"/></w:rPr>`
  );

function readPackage(bytes: Uint8Array): OoxmlPackage {
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

function compare(
  base: string | null,
  revised: string | null,
  options: { body?: [string, string]; detect?: boolean } = {}
) {
  const [baseBody, revisedBody] = options.body ?? [SAME, SAME];
  const result = compareDocuments(docx(base, baseBody), docx(revised, revisedBody), {
    authorName: 'Reviewer',
    date: DATE,
    detectFormatChanges: options.detect ?? true,
  });
  if (!result.ok) throw new Error(result.message);
  return result;
}

const stylesRoot = (bytes: Uint8Array) =>
  (stylesPartOf(readPackage(bytes))?.root as OoxmlElement | undefined) ?? null;

function decided(part: OoxmlPart, op: 'acceptAllRevisions' | 'rejectAllRevisions'): OoxmlPart {
  const result = applyTreeOp(part, { op });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** Where a paragraph sits: its direct `w:pPr`, and the table style of its cell. */
type Place = { readonly pPr?: string; readonly table?: string };
const PLACES: Readonly<Record<string, Place>> = {
  body: {},
  title: { pPr: '<w:pStyle w:val="Title"/>' },
  heading: { pPr: '<w:pStyle w:val="Heading1"/>' },
  cell: { table: 'TableGrid' },
};

/** The theme faces a document shows. */
const THEME = { major: 'Heading Face', minor: 'Body Face', minorEastAsia: 'Body East Asian Face' };

/** What a paragraph at `place` paints, as the engine's style cascade resolves it. */
function look(root: OoxmlElement | null, place: Place = {}) {
  const table = buildStyleCascadeTable(root, THEME);
  const pPr = place.pPr
    ? (
        readOoxmlPart(`<w:pPr xmlns:w="${W}">${place.pPr}</w:pPr>`, {
          name: '/p.xml',
          contentType: 'application/xml',
        }) as { ok: true; part: OoxmlPart }
      ).part.root
    : undefined;
  const cell = place.table
    ? tableCellStyleFormatting(cascadeTableFormatting(table, place.table), [])
    : undefined;
  const cascaded = cascadeParagraphFormatting(table, pPr, cell);
  const run = resolveRunStyle(cascaded.runProperties, THEME);
  const jc = [...cascaded.paragraphProperties]
    .reverse()
    .find((property) => property.localName === 'jc')?.attributes?.val;
  return {
    font: run.fontFamily,
    size: run.fontSizePt,
    bold: run.bold,
    italic: run.italic,
    color: run.color,
    kerning: isRunKerningEnabled(run),
    ...paragraphSpacing(cascaded.paragraphProperties),
    line: paragraphLineSpacing(cascaded.paragraphProperties),
    jc: jc === undefined || jc === 'left' ? 'start' : jc === 'right' ? 'end' : jc,
  };
}

/** Accept and reject of the output's styles part show the revised and the original look. */
function expectBothLooks(
  bytes: Uint8Array,
  base: string | null,
  revised: string | null,
  places: readonly string[] = ['body'],
  reject = true
) {
  const styles = stylesPartOf(readPackage(bytes))!;
  const accepted = decided(styles, 'acceptAllRevisions').root as OoxmlElement;
  const rejected = decided(styles, 'rejectAllRevisions').root as OoxmlElement;
  for (const name of places) {
    const place = PLACES[name]!;
    expect({ name, look: look(accepted, place) }).toEqual({
      name,
      look: look(stylesRoot(docx(revised)), place),
    });
    if (reject)
      expect({ name, look: look(rejected, place) }).toEqual({
        name,
        look: look(stylesRoot(docx(base)), place),
      });
  }
}

test('a table style keeps its properties in cells, and the rest moves into the default style', () => {
  const base = CALIBRI + normal() + GRID + TITLE + heading(48);
  const revised = APTOS + normal('<w:rPr><w:b/></w:rPr>') + GRID + TITLE + heading(48);
  const table =
    '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/></w:tblPr><w:tr><w:tc><w:p><w:r><w:t>Cell.</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const result = compare(base, revised, { body: [SAME + table, SAME + table] });
  const xml = strFromU8(unzipSync(result.bytes)['word/styles.xml']!);
  // The original's document defaults stay as they are.
  const docDefaultsOf = (text: string) => /<w:docDefaults>[\s\S]*?<\/w:docDefaults>/.exec(text)![0];
  expect(docDefaultsOf(xml)).toBe(
    docDefaultsOf(serializeOoxmlPart(stylesPartOf(readPackage(docx(base)))!))
  );
  // The record sits in the default paragraph style.
  expect(xml).toMatch(/w:styleId="Normal"[\s\S]*<w:rPrChange/);
  // The cells show the revised look after accept and the original look after reject.
  expectBothLooks(result.bytes, base, revised, ['cell']);
  const styles = stylesPartOf(readPackage(result.bytes))!;
  const accepted = decided(styles, 'acceptAllRevisions').root as OoxmlElement;
  // The table style states the size and the spacing (§17.7.2), so the default style does not
  // take them: the body keeps the original's size and spacing, and takes the rest.
  const body = look(accepted);
  const original = look(stylesRoot(docx(base)));
  expect(body).toMatchObject({ font: 'Aptos', bold: true, color: null });
  expect(body).toMatchObject({ size: original.size, after: original.after, line: original.line });
  expect(result.revisionCount).toBe(1);
});

test('accept shows the revised defaults, and a property only the original states is reset', () => {
  const base = CALIBRI + normal() + heading(48);
  const revised = APTOS + edited() + heading(48);
  const result = compare(base, revised);
  expectBothLooks(result.bytes, base, revised, ['body', 'heading']);
  const accepted = look(
    decided(stylesPartOf(readPackage(result.bytes))!, 'acceptAllRevisions').root as OoxmlElement
  );
  expect(accepted).toMatchObject({ font: 'Aptos', size: 12, color: null, after: 10 });
  const xml = strFromU8(unzipSync(result.bytes)['word/styles.xml']!);
  expect(xml).toContain('<w:color w:val="auto"/>');
  expect(result.revisionCount).toBe(2);
});

test('an omitted half of the defaults takes the properties the application supplies', () => {
  const cases: [string, string][] = [
    // The revised document omits each half in turn, then both.
    [CALIBRI, defaults('<w:sz w:val="24"/>', null)],
    [CALIBRI, defaults(null, '<w:spacing w:after="200"/>')],
    [CALIBRI, ''],
    // The original omits them.
    [defaults(null, '<w:spacing w:after="200"/>'), APTOS],
    ['', APTOS],
  ];
  for (const [baseDefaults, revisedDefaults] of cases) {
    const base = baseDefaults + normal() + heading(48);
    const revised = revisedDefaults + edited() + heading(48);
    expectBothLooks(compare(base, revised).bytes, base, revised, ['body', 'heading']);
  }
  // Without paragraph defaults the revised document shows 8 pt after and 278/240 lines.
  const revised = defaults('<w:sz w:val="24"/>', null) + edited();
  const accepted = decided(
    stylesPartOf(readPackage(compare(CALIBRI + normal(), revised).bytes))!,
    'acceptAllRevisions'
  );
  expect(look(accepted.root as OoxmlElement)).toMatchObject({ after: 8, size: 12 });
});

test('an empty original paragraph default keeps deleted original-only paragraphs as they were', () => {
  const legacy = style('paragraph', 'Legacy', '<w:rPr><w:i/></w:rPr>');
  const base = defaults('', '') + normal() + legacy;
  const revised =
    defaults('', '<w:spacing w:after="200" w:line="276" w:lineRule="auto"/>') + edited();
  const old =
    '<w:p><w:pPr><w:pStyle w:val="Legacy"/></w:pPr><w:r><w:t>Old words.</w:t></w:r></w:p>';
  const result = compare(base, revised, { body: [SAME + old, SAME] });
  const document = strFromU8(unzipSync(result.bytes)['word/document.xml']!);
  expect(document).toContain('<w:delText>Old words.</w:delText>');
  // The output as it opens: the deleted paragraphs keep no spacing, and paragraphs in the
  // default style show the revised spacing.
  const shown = stylesRoot(result.bytes);
  expect(look(shown, { pPr: '<w:pStyle w:val="Legacy"/>' })).toMatchObject({
    before: 0,
    after: 0,
    line: look(stylesRoot(docx(base))).line,
  });
  expect(look(shown)).toMatchObject({ after: 10 });
  expect(look(shown)).toEqual(look(stylesRoot(docx(revised))));
  expect(look(shown).line).not.toEqual(look(shown, { pPr: '<w:pStyle w:val="Legacy"/>' }).line);
});

test('a paragraph style without a parent style keeps the original defaults', () => {
  const base = CALIBRI + normal() + TITLE;
  const revised = APTOS + edited() + TITLE;
  const result = compare(base, revised);
  const accepted = decided(stylesPartOf(readPackage(result.bytes))!, 'acceptAllRevisions')
    .root as OoxmlElement;
  // A style without `w:basedOn` does not inherit from the default paragraph style.
  expect(look(accepted, PLACES.title)).toEqual(look(stylesRoot(docx(base)), PLACES.title));
  expect(look(accepted, PLACES.title)).not.toEqual(look(stylesRoot(docx(revised)), PLACES.title));
  expect(look(accepted)).toEqual(look(stylesRoot(docx(revised))));
});

test('a document without a styles part writes no default records', () => {
  const base = CALIBRI + normal();
  // Without a revised default paragraph style the output keeps the original look throughout.
  const kept = compare(base, null);
  expect(kept.changed).toBe(false);
  expect(look(stylesRoot(kept.bytes))).toEqual(look(stylesRoot(docx(base))));
  // Without an original default paragraph style nothing takes the revised defaults.
  const result = compare(null, APTOS + edited());
  expect(look(stylesRoot(result.bytes))).toEqual(look(null));
});

test('different defaults under the same default style keep the original look throughout', () => {
  const base = CALIBRI + normal() + heading(48);
  const revised = APTOS + normal() + heading(48);
  const result = compare(base, revised);
  expect(result.changed).toBe(false);
  const output = stylesRoot(result.bytes);
  expect(look(output)).toEqual(look(stylesRoot(docx(base))));
  expect(look(output, PLACES.heading)).toEqual(look(stylesRoot(docx(base)), PLACES.heading));
});

test('the same shown defaults write no record', () => {
  // The revised document states what the application supplies to the original.
  const base = defaults(null, null) + normal();
  const revised =
    defaults(
      '<w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi" w:eastAsiaTheme="minorEastAsia"/><w:kern w:val="2"/><w:sz w:val="24"/><w:szCs w:val="24"/>',
      '<w:spacing w:after="160" w:line="278" w:lineRule="auto"/>'
    ) + normal();
  const result = compare(base, revised);
  expect(result.changed).toBe(false);
  // Identical styles also stay as they are.
  const same = CALIBRI + normal() + heading(48);
  expect(compare(same, same).changed).toBe(false);
});

test('styles that differ above equal defaults are not a reason to record', () => {
  const result = compare(CALIBRI + normal(), CALIBRI + normal('<w:rPr><w:b/></w:rPr>'));
  const xml = strFromU8(unzipSync(result.bytes)['word/styles.xml']!);
  expect(xml).not.toContain('PrChange');
  expect(result.revisionCount).toBe(0);
});

test('different defaults under different default styles record the original style', () => {
  const base = CALIBRI + normal('<w:rPr><w:color w:val="00FF00"/></w:rPr>') + heading(48);
  const revised = APTOS + normal('<w:pPr><w:jc w:val="center"/></w:pPr>') + heading(56);
  const result = compare(base, revised);
  // Reject gives the original default style back; the revised heading is a definition.
  expectBothLooks(result.bytes, base, revised, ['body', 'heading'], false);
  expectBothLooks(result.bytes, base, revised, ['body'], true);
});

test('a default paragraph style with another style id records the revised look', () => {
  const base = CALIBRI + normal();
  const revised = APTOS + normal('<w:rPr><w:b/></w:rPr>', 'Standard');
  const result = compare(base, revised);
  expectBothLooks(result.bytes, base, revised, ['body']);
  const xml = strFromU8(unzipSync(result.bytes)['word/styles.xml']!);
  // The original's default style keeps its id and name.
  expect(xml).toMatch(/w:styleId="Normal"[^>]*><w:name w:val="Normal"\/>/);
  // One record for each property set of the default style.
  expect(result.revisionCount).toBe(2);
});

/** Whether `name` is on where it applies last in the cascade of a body paragraph. */
function isOn(root: OoxmlElement | null, half: 'pPr' | 'rPr', name: string): boolean {
  const cascaded = cascadeParagraphFormatting(buildStyleCascadeTable(root, THEME), undefined);
  const list = half === 'pPr' ? cascaded.paragraphProperties : cascaded.runProperties;
  const property = [...list].reverse().find((candidate) => candidate.localName === name);
  const value = property?.attributes?.val;
  // `CT_OnOff`: an element without `w:val` is on.
  return property !== undefined && !['0', 'false', 'off'].includes(value ?? '');
}

/** The attributes of `w:shd` where it applies last in the cascade of a body paragraph. */
function shadingOf(root: OoxmlElement | null, half: 'pPr' | 'rPr') {
  const cascaded = cascadeParagraphFormatting(buildStyleCascadeTable(root, THEME), undefined);
  const list = half === 'pPr' ? cascaded.paragraphProperties : cascaded.runProperties;
  return [...list].reverse().find((property) => property.localName === 'shd')?.attributes?.fill;
}

const acceptedAndRejected = (bytes: Uint8Array) => {
  const styles = stylesPartOf(readPackage(bytes))!;
  return {
    accepted: decided(styles, 'acceptAllRevisions').root as OoxmlElement,
    rejected: decided(styles, 'rejectAllRevisions').root as OoxmlElement,
  };
};
const normalOf = (bytes: Uint8Array) =>
  /<w:style [^>]*w:styleId="Normal"[\s\S]*?<\/w:style>/.exec(
    strFromU8(unzipSync(bytes)['word/styles.xml']!)
  )![0];

test('a parent style of the revised default style keeps its values after accept', () => {
  const parent = style('paragraph', 'Base', '<w:rPr><w:i/><w:color w:val="0000FF"/></w:rPr>');
  const base = CALIBRI + normal() + parent + heading(48);
  const revised = APTOS + normal('<w:basedOn w:val="Base"/>') + parent + heading(48);
  const result = compare(base, revised);
  // The default style takes the revised parent style, which a record cannot hold, so only
  // accept is checked here.
  expectBothLooks(result.bytes, base, revised, ['body', 'heading'], false);
  expect(look(acceptedAndRejected(result.bytes).accepted)).toMatchObject({
    font: 'Aptos',
    italic: true,
    color: '0000FF',
  });
  expect(normalOf(result.bytes)).not.toContain('w:val="auto"');
});

test('a change of only the parent style is a reason to record the revised defaults', () => {
  const parent = style('paragraph', 'Base');
  const base = CALIBRI + normal() + parent;
  const revised = APTOS + normal('<w:basedOn w:val="Base"/>') + parent;
  const result = compare(base, revised);
  expect(normalOf(result.bytes)).toContain('<w:rPrChange');
  expectBothLooks(result.bytes, base, revised, ['body', 'heading']);
});

test('a default style that differs only in what is not formatting writes no record', () => {
  const base = CALIBRI + normal('<w:qFormat/>');
  const revised = APTOS + normal('<w:uiPriority w:val="1"/><w:qFormat/>');
  const result = compare(base, revised);
  expect(strFromU8(unzipSync(result.bytes)['word/styles.xml']!)).not.toContain('PrChange');
  expect(result.revisionCount).toBe(0);
  expect(look(stylesRoot(result.bytes))).toEqual(look(stylesRoot(docx(base))));
});

test('a toggle that a character style in use also states stays in the original defaults', () => {
  const strong = style('character', 'Strong', '<w:rPr><w:b/></w:rPr>');
  const base = defaults('<w:sz w:val="22"/>', null) + normal() + strong;
  const revised = defaults('<w:sz w:val="24"/><w:b/>', null) + edited() + strong;
  const body =
    SAME + '<w:p><w:r><w:rPr><w:rStyle w:val="Strong"/></w:rPr><w:t>Strong.</w:t></w:r></w:p>';
  const result = compare(base, revised, { body: [body, body] });
  // In a paragraph style the toggle would combine with the character style (§17.7.3), and
  // a run in that style would lose its bold face.
  expect(normalOf(result.bytes)).not.toContain('<w:b/>');
  const strongBold = (root: OoxmlElement | null) => {
    const table = buildStyleCascadeTable(root, THEME);
    const cascaded = cascadeParagraphFormatting(table, undefined);
    const run = cascadeRunProperties(
      cascaded.runProperties,
      [{ localName: 'rStyle', attributes: { val: 'Strong' } }],
      table
    );
    return resolveRunStyle(run, THEME).bold;
  };
  const { accepted, rejected } = acceptedAndRejected(result.bytes);
  expect(strongBold(accepted)).toBe(strongBold(stylesRoot(docx(revised))));
  expect(strongBold(rejected)).toBe(strongBold(stylesRoot(docx(base))));
  expect(look(accepted).size).toBe(12);
});

test('a toggle that only an unused character style states moves into the default style', () => {
  const em = style('character', 'Em', '<w:rPr><w:b/></w:rPr>');
  const base = defaults('<w:sz w:val="22"/>', null) + normal() + em;
  const revised = defaults('<w:sz w:val="24"/><w:b/>', null) + edited() + em;
  const result = compare(base, revised);
  const { accepted, rejected } = acceptedAndRejected(result.bytes);
  expect(look(accepted)).toMatchObject({ bold: true, size: 12 });
  expect(look(rejected)).toMatchObject({ bold: false, size: 11 });
  expectBothLooks(result.bytes, base, revised);
});

test('tab stops and paragraph borders take the revised values after accept', () => {
  const base =
    defaults(
      '<w:sz w:val="22"/>',
      '<w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:pBdr><w:top w:val="single" w:sz="4"/></w:pBdr>'
    ) + normal();
  const revised =
    defaults(
      '<w:sz w:val="24"/>',
      '<w:tabs><w:tab w:val="left" w:pos="1440"/></w:tabs><w:pBdr><w:top w:val="double" w:sz="8"/></w:pBdr>'
    ) + edited();
  const result = compare(base, revised);
  // A tab stop with `w:val="clear"` removes an inherited stop (§17.3.1.37).
  expect(normalOf(result.bytes)).toContain('<w:tab w:pos="720" w:val="clear"/>');
  const tabsAndBorders = (root: OoxmlElement | null) => {
    const nodes = cascadeParagraphFormatting(
      buildStyleCascadeTable(root, THEME),
      undefined
    ).paragraphPropertyNodes;
    return {
      tabs: cascadedTabStops(nodes).stops.map((stop) => stop.positionPt),
      top: cascadedParagraphBorders(nodes).top?.val,
    };
  };
  const { accepted, rejected } = acceptedAndRejected(result.bytes);
  expect(tabsAndBorders(accepted)).toEqual({ tabs: [72], top: 'double' });
  expect(tabsAndBorders(rejected)).toEqual({ tabs: [36], top: 'single' });
  expect(tabsAndBorders(accepted)).toEqual(tabsAndBorders(stylesRoot(docx(revised))));
  expect(tabsAndBorders(rejected)).toEqual(tabsAndBorders(stylesRoot(docx(base))));
  // The revised default style's own stops and borders win, key by key.
  const own =
    '<w:pPr><w:tabs><w:tab w:val="left" w:pos="2160"/></w:tabs><w:pBdr><w:bottom w:val="single" w:sz="4"/></w:pBdr></w:pPr>';
  const withOwn = compare(base, revised.replace(edited(), normal(own)));
  const decidedOwn = acceptedAndRejected(withOwn.bytes);
  expect(tabsAndBorders(decidedOwn.accepted)).toEqual({ tabs: [72, 108], top: 'double' });
  expect(tabsAndBorders(decidedOwn.rejected)).toEqual({ tabs: [36], top: 'single' });
});

test('right-to-left properties that only the original defaults state are off after accept', () => {
  const base = defaults('<w:sz w:val="22"/><w:rtl/><w:cs/>', '<w:bidi/>') + normal();
  const revised = defaults('<w:sz w:val="24"/>', null) + edited();
  const result = compare(base, revised);
  const { accepted, rejected } = acceptedAndRejected(result.bytes);
  for (const [half, name] of [
    ['rPr', 'rtl'],
    ['rPr', 'cs'],
    ['pPr', 'bidi'],
  ] as const) {
    expect({ name, on: isOn(accepted, half, name) }).toEqual({ name, on: false });
    expect({ name, on: isOn(rejected, half, name) }).toEqual({ name, on: true });
  }
  expectBothLooks(result.bytes, base, revised);
});

test('shading that only the original defaults state is cleared after accept', () => {
  const base =
    defaults(
      '<w:sz w:val="22"/><w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>',
      '<w:pBdr><w:top w:val="single" w:sz="4"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="00FF00"/><w:widowControl w:val="0"/>'
    ) + normal();
  const revised = defaults('<w:sz w:val="24"/>', null) + edited();
  const result = compare(base, revised);
  const { accepted, rejected } = acceptedAndRejected(result.bytes);
  expect([shadingOf(accepted, 'rPr'), shadingOf(accepted, 'pPr')]).toEqual(['auto', 'auto']);
  expect([shadingOf(rejected, 'rPr'), shadingOf(rejected, 'pPr')]).toEqual(['FFFF00', '00FF00']);
  // Widow control is on when nothing states it (§17.3.1.44).
  expect(isOn(accepted, 'pPr', 'widowControl')).toBe(true);
  expect(isOn(rejected, 'pPr', 'widowControl')).toBe(false);
  // A border with `w:val="nil"` removes the inherited border (§17.18.2).
  expect(normalOf(result.bytes)).toContain('<w:top w:val="nil"/>');
  expectBothLooks(result.bytes, base, revised);
});

test('a default style that names only the hAnsi theme keeps the ascii face of the defaults', () => {
  const base =
    defaults('<w:rFonts w:ascii="Source Face" w:hAnsi="Source Face"/>', null) +
    normal('<w:rPr><w:rFonts w:hAnsiTheme="majorHAnsi"/></w:rPr>') +
    heading(48);
  const revised =
    defaults('<w:rFonts w:ascii="Revised Face"/>', null) +
    normal(
      '<w:pPr><w:keepLines w:val="0"/></w:pPr><w:rPr><w:rFonts w:hAnsiTheme="majorHAnsi"/></w:rPr>'
    ) +
    heading(48);
  const result = compare(base, revised);
  // `hAnsiTheme` sets the hAnsi slot only; Latin text keeps the ascii face (§17.3.2.26).
  expect(look(acceptedAndRejected(result.bytes).accepted).font).toBe('Revised Face');
  expectBothLooks(result.bytes, base, revised, ['body', 'heading']);
});

/** The default style `Normal` in green, and a style based on it only in the original. */
const GREEN_BASE = CALIBRI + normal('<w:rPr><w:color w:val="00FF00"/></w:rPr>') + heading(48);
const PLACES_WITH_HEADING = ['body', 'heading', 'title'];

test('reject of a default style with another style id restores the look of every style', () => {
  for (const sameDefaults of [true, false]) {
    const base = (sameDefaults ? CALIBRI : APTOS) + GREEN_BASE.slice(CALIBRI.length);
    const revised =
      CALIBRI + normal('<w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/></w:rPr>', 'Standard');
    const result = compare(base, revised);
    const styles = stylesPartOf(readPackage(result.bytes))!;
    const xml = serializeOoxmlPart(styles);
    expect(xml).toMatch(/<w:style\b[^>]*w:styleId="Normal"[\s\S]*<w:rPrChange/);
    expect(xml).toMatch(/<w:style\b[^>]*w:styleId="Normal"[\s\S]*<w:pPrChange/);
    const accepted = decided(styles, 'acceptAllRevisions').root as OoxmlElement;
    const rejected = decided(styles, 'rejectAllRevisions').root as OoxmlElement;
    // Unchanged original paragraphs show the revised look after accept.
    expect(look(accepted)).toEqual(look(stylesRoot(docx(revised))));
    expect(look(accepted).bold).toBe(true);
    expect(look(accepted).color).not.toBe('00FF00');
    // Reject gives the original look, also to the style based on the default style.
    for (const name of PLACES_WITH_HEADING)
      expect({ name, look: look(rejected, PLACES[name]) }).toEqual({
        name,
        look: look(stylesRoot(docx(base)), PLACES[name]),
      });
    expect(look(rejected, PLACES.heading).color).toBe('00FF00');
    expect(look(rejected).bold).toBe(false);
  }
});

test('a self reference to the default style is the same reference under either id', () => {
  const base = CALIBRI + normal('<w:next w:val="Normal"/>');
  const revised = CALIBRI + normal('<w:next w:val="Standard"/><w:rPr><w:b/></w:rPr>', 'Standard');
  const result = compare(base, revised);
  expectBothLooks(result.bytes, base, revised, ['body']);
  expect(result.revisionCount).toBe(1);
});

test('a default style that differs in what a record cannot hold stays the original', () => {
  for (const reference of ['<w:basedOn w:val="Title"/>', '<w:link w:val="Title"/>']) {
    const base = CALIBRI + normal('<w:rPr><w:color w:val="00FF00"/></w:rPr>') + TITLE;
    const revised = CALIBRI + normal(`${reference}<w:rPr><w:b/></w:rPr>`, 'Standard') + TITLE;
    const result = compare(base, revised);
    const xml = strFromU8(unzipSync(result.bytes)['word/styles.xml']!);
    expect(xml).not.toContain('PrChange');
    expect(look(stylesRoot(result.bytes))).toEqual(look(stylesRoot(docx(base))));
  }
});

test('with format detection off a default style with another style id takes the revised look', () => {
  const base = GREEN_BASE;
  const revised = CALIBRI + normal('<w:rPr><w:b/></w:rPr>', 'Standard');
  const result = compare(base, revised, { detect: false });
  expect(strFromU8(unzipSync(result.bytes)['word/styles.xml']!)).not.toContain('PrChange');
  expect(look(stylesRoot(result.bytes))).toEqual(look(stylesRoot(docx(revised))));
});

test('with format detection off the output takes the revised defaults without a record', () => {
  const base = CALIBRI + normal();
  const revised = APTOS + edited();
  const result = compare(base, revised, { detect: false });
  const root = stylesRoot(result.bytes)!;
  expect(serializeOoxmlPart(stylesPartOf(readPackage(result.bytes))!)).not.toContain('PrChange');
  expect(look(root)).toEqual(look(stylesRoot(docx(revised))));
  expect(result.revisionCount).toBe(0);
});

test('the default records and the copied styles repeat no namespace declaration', () => {
  const xml = strFromU8(
    unzipSync(compare(CALIBRI + normal(), APTOS + edited()).bytes)['word/styles.xml']!
  );
  expect(xml.match(/xmlns:w=/g)).toHaveLength(1);
});

test('default records and body revisions take distinct ids', () => {
  const result = compare(CALIBRI + normal(), APTOS + edited(), {
    body: [
      '<w:p><w:r><w:t>Old text.</w:t></w:r></w:p>',
      '<w:p><w:r><w:t>New text.</w:t></w:r></w:p>',
    ],
  });
  const files = unzipSync(result.bytes);
  const ids = ['word/document.xml', 'word/styles.xml'].flatMap((name) =>
    [
      ...strFromU8(files[name]!).matchAll(
        /<w:(?:ins|del|rPrChange|pPrChange)\b[^>]*\sw:id="(\d+)"/g
      ),
    ].map((match) => match[1])
  );
  expect(ids.length).toBeGreaterThanOrEqual(4);
  expect(new Set(ids).size).toBe(ids.length);
});

test('the self-check refuses a default style record that rejects to another style', () => {
  const base = CALIBRI + normal('<w:rPr><w:color w:val="00FF00"/></w:rPr>');
  const revised = APTOS + normal('<w:rPr><w:b/></w:rPr>');
  const output = readPackage(compare(base, revised).bytes);
  const original = readPackage(docx(base));
  const revisedPackage = readPackage(docx(revised));
  expect(selfCheck(output, original, revisedPackage).guard).toBeUndefined();
  // The same stories with the two documents swapped: only the default style disagrees.
  expect(selfCheck(output, revisedPackage, original).guard).toContain('default-style');
});

/** The stories outside the body that name styles, as part name, root, and relationship. */
const STORIES = {
  header: ['header1', 'hdr', 'header'],
  footnote: ['footnotes', 'footnotes', 'footnotes'],
  comment: ['comments', 'comments', 'comments'],
} as const;

/** A package whose one story outside the body holds `paragraph`. */
function docxWithStory(styles: string, story: keyof typeof STORIES, paragraph: string) {
  const [part, root, type] = STORIES[story];
  const content =
    story === 'header'
      ? paragraph
      : story === 'footnote'
        ? `<w:footnote w:id="1">${paragraph}</w:footnote>`
        : `<w:comment w:id="0" w:author="A">${paragraph}</w:comment>`;
  const files = unzipSync(docx(styles));
  const text = (name: string) => strFromU8(files[name]!);
  const put = (name: string, value: string) => (files[name] = strToU8(value));
  put(
    '[Content_Types].xml',
    text('[Content_Types].xml').replace(
      '</Types>',
      `<Override PartName="/word/${part}.xml" ContentType="${CT}.${type}+xml"/></Types>`
    )
  );
  put(
    'word/_rels/document.xml.rels',
    text('word/_rels/document.xml.rels').replace(
      '</Relationships>',
      `<Relationship Id="rId9" Type="${R}/${type}" Target="${part}.xml"/></Relationships>`
    )
  );
  if (story === 'header')
    put(
      'word/document.xml',
      text('word/document.xml')
        .replace('<w:document ', `<w:document xmlns:r="${R}" `)
        .replace(
          '<w:sectPr/>',
          '<w:sectPr><w:headerReference w:type="default" r:id="rId9"/></w:sectPr>'
        )
    );
  put(`word/${part}.xml`, `<w:${root} xmlns:w="${W}">${content}</w:${root}>`);
  return zipSync(files);
}

const STRONG_RUN = '<w:p><w:r><w:rPr><w:rStyle w:val="Strong"/></w:rPr><w:t>Run.</w:t></w:r></w:p>';
const boldBase = (styles: string) => defaults('<w:sz w:val="22"/>', null) + normal() + styles;
const boldRevised = (styles: string) =>
  defaults('<w:sz w:val="24"/><w:b/>', null) + edited() + styles;
const cellTable = (styleId?: string) =>
  `<w:tbl><w:tblPr>${styleId ? `<w:tblStyle w:val="${styleId}"/>` : ''}</w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>`;

/** Whether a run in character style `rStyle` of a body paragraph is bold. */
function runBold(root: OoxmlElement | null, rStyle: string) {
  const table = buildStyleCascadeTable(root, THEME);
  const cascaded = cascadeParagraphFormatting(table, undefined);
  const run = cascadeRunProperties(
    cascaded.runProperties,
    [{ localName: 'rStyle', attributes: { val: rStyle } }],
    table
  );
  return resolveRunStyle(run, THEME).bold;
}

/**
 * A toggle kept in the original defaults (§17.7.3): accept gives the revised look except the
 * toggle, reject gives the original look, and a run in `rStyle` keeps its look both ways.
 */
function expectToggleKept(bytes: Uint8Array, base: string, revised: string, rStyle?: string) {
  expect(normalOf(bytes)).not.toContain('<w:b/>');
  const { accepted, rejected } = acceptedAndRejected(bytes);
  expect(look(accepted)).toEqual({ ...look(stylesRoot(docx(revised))), bold: false });
  expect(look(rejected)).toEqual(look(stylesRoot(docx(base))));
  if (rStyle === undefined) return;
  expect(runBold(accepted, rStyle)).toBe(runBold(stylesRoot(docx(revised)), rStyle));
  expect(runBold(rejected, rStyle)).toBe(runBold(stylesRoot(docx(base)), rStyle));
}

for (const story of Object.keys(STORIES) as (keyof typeof STORIES)[])
  test(`a toggle that a character style in a ${story} states stays in the original defaults`, () => {
    const strong = style('character', 'Strong', '<w:rPr><w:b/></w:rPr>');
    const [base, revised] = [boldBase(strong), boldRevised(strong)];
    const result = compareDocuments(
      docxWithStory(base, story, STRONG_RUN),
      docxWithStory(revised, story, STRONG_RUN),
      { authorName: 'Reviewer', date: DATE, detectFormatChanges: true }
    );
    if (!result.ok) throw new Error(result.message);
    expectToggleKept(result.bytes, base, revised, 'Strong');
  });

test('a toggle that the parent of a character style in use states stays in the original defaults', () => {
  // `w:rStyle` (§17.3.2.29) names a style whose `w:basedOn` parent (§17.7.4.3) states the toggle.
  const styles =
    style('character', 'Parent', '<w:rPr><w:b/></w:rPr>') +
    style('character', 'Strong', '<w:basedOn w:val="Parent"/>');
  const [base, revised] = [boldBase(styles), boldRevised(styles)];
  const body = SAME + STRONG_RUN;
  const result = compare(base, revised, { body: [body, body] });
  expectToggleKept(result.bytes, base, revised, 'Strong');
});

test('a toggle that the default table style states stays out when a table names no style', () => {
  // A table without `w:tblStyle` (§17.4.62) takes the default table style.
  const styles = style('table', 'Plain', '<w:rPr><w:b/></w:rPr>', true);
  const [base, revised] = [boldBase(styles), boldRevised(styles)];
  const body = cellTable() + SAME;
  const result = compare(base, revised, { body: [body, body] });
  expectToggleKept(result.bytes, base, revised);
});

test('a toggle in the conditional formatting of a parent table style stays out', () => {
  // `w:tblStylePr` (§17.7.6.6) of the parent style of the table style in use states the toggle.
  const styles =
    style(
      'table',
      'Parent',
      '<w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr></w:tblStylePr>'
    ) + style('table', 'Grid', '<w:basedOn w:val="Parent"/>');
  const [base, revised] = [boldBase(styles), boldRevised(styles)];
  const body = cellTable('Grid') + SAME;
  const result = compare(base, revised, { body: [body, body] });
  expectToggleKept(result.bytes, base, revised);
});

test('tab stops whose position has no whole number of twips stay in the original defaults', () => {
  // `w:pos` of `w:tab` (§17.3.1.37) with a unit gives no key to clear the stop by.
  const base = defaults(
    '<w:sz w:val="22"/>',
    '<w:tabs><w:tab w:val="left" w:pos="0.5in"/></w:tabs>'
  );
  const revised = defaults(
    '<w:sz w:val="24"/>',
    '<w:tabs><w:tab w:val="left" w:pos="1440"/></w:tabs>'
  );
  const result = compare(base + normal(), revised + edited());
  expect(normalOf(result.bytes)).not.toContain('<w:tabs');
  expect(normalOf(result.bytes)).toContain('<w:sz w:val="24"/>');
  expectBothLooks(result.bytes, base + normal(), revised + edited());
});

test('a border side and its alias in the revised defaults move as the side the engine reads', () => {
  // `w:pBdr` (§17.3.1.24): the engine reads `w:left` before its alias `w:start`.
  const base = defaults('<w:sz w:val="22"/>', null) + normal();
  const revised =
    defaults(
      '<w:sz w:val="24"/>',
      '<w:pBdr><w:left w:val="single" w:sz="4"/><w:start w:val="double" w:sz="4"/></w:pBdr>'
    ) + edited();
  const result = compare(base, revised);
  const left = (root: OoxmlElement | null) =>
    cascadedParagraphBorders(
      cascadeParagraphFormatting(buildStyleCascadeTable(root, THEME), undefined)
        .paragraphPropertyNodes
    ).left?.val;
  const { accepted, rejected } = acceptedAndRejected(result.bytes);
  expect(left(stylesRoot(docx(revised)))).toBe('single');
  expect(left(accepted)).toBe('single');
  expect(left(rejected)).toBe(left(stylesRoot(docx(base))));
});

let editor: DocxEditorInstance | undefined;
let container: HTMLElement | undefined;
afterEach(() => {
  editor?.destroy();
  container?.remove();
  editor = container = undefined;
});

for (const action of ['accept', 'reject'] as const)
  test(`the review queue lists the default records, and ${action} all decides them`, async () => {
    const base = CALIBRI + normal();
    const revised = APTOS + edited();
    const body: [string, string] = [SAME, `${SAME}<w:p><w:r><w:t>Added text.</w:t></w:r></w:p>`];
    const { revisionCount } = compare(base, revised, { body });
    container = document.createElement('div');
    document.body.append(container);
    editor = createDocxEditor({
      container,
      document: docx(base, body[0]),
      author: 'Reviewer',
      modules: [reviewModule()],
    });
    expect(
      editor.exec({ type: 'compareDocuments', revised: docx(revised, body[1]) })
    ).toMatchObject({ ok: true, changed: true });
    // One body change and the two default records.
    expect(editor.getReviewItems()).toHaveLength(revisionCount);
    expect(revisionCount).toBe(3);
    expect(
      editor.exec({ type: 'resolveAllReviewChanges', action, scope: 'document' })
    ).toMatchObject({ ok: true, revisions: { remaining: 0 } });
    expect(editor.getReviewItems()).toHaveLength(0);
    const saved = unzipSync(new Uint8Array(await editor.save()));
    const xml = strFromU8(saved['word/styles.xml']!);
    expect(xml).not.toContain('PrChange');
    const root = readOoxmlPart(xml, { name: '/word/styles.xml', contentType: 'application/xml' });
    if (!root.ok) throw new Error('styles');
    expect(look(root.part.root as OoxmlElement)).toEqual(
      look(stylesRoot(docx(action === 'accept' ? revised : base)))
    );
  });
