/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The output takes the revised document defaults (§17.7.5.1) as a tracked change that keeps the
// original's: `w:rPrChange` (§17.13.5.31) in the default run properties and `w:pPrChange`
// (§17.13.5.29) in the default paragraph properties. Each test reads the look through the
// engine's own style cascade, so it checks what the editor paints.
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
  type OoxmlProperty,
} from '@docx-editor.dev/core/store';
import {
  buildStyleCascadeTable,
  cascadeParagraphFormatting,
  cascadeTableFormatting,
  tableCellStyleFormatting,
} from '../../../../core/src/layout/style-cascade.ts';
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

const merged = (properties: readonly OoxmlProperty[], names: readonly string[]) => {
  const out: Record<string, Record<string, string>> = {};
  for (const property of properties)
    if (names.includes(property.localName))
      out[property.localName] = { ...out[property.localName], ...property.attributes };
  return out;
};

/** What a paragraph at `place` shows, as the engine's style cascade resolves it. */
function look(root: OoxmlElement | null, place: Place = {}) {
  const table = buildStyleCascadeTable(root);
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
  return {
    paragraph: merged(cascaded.paragraphProperties, ['spacing', 'ind', 'jc']),
    run: merged(cascaded.runProperties, ['rFonts', 'sz', 'szCs', 'color', 'lang', 'b', 'kern']),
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

test('accept shows the revised defaults and reject the original, in every style and in tables', () => {
  const base = CALIBRI + normal() + GRID + TITLE + heading(48);
  const revised = APTOS + normal('<w:rPr><w:b/></w:rPr>') + GRID + TITLE + heading(48);
  const result = compare(base, revised);
  const xml = strFromU8(unzipSync(result.bytes)['word/styles.xml']!);
  expect(xml).toContain('<w:rPrChange');
  expect(xml).toContain('<w:pPrChange');
  // The records sit in the document defaults, not in a style.
  expect(/<w:style\b[\s\S]*PrChange/.test(xml)).toBe(false);
  // The paragraph style is above the table style (§17.7.2), so the table keeps its spacing.
  expect(look(stylesRoot(docx(revised)), PLACES.cell).paragraph.spacing).toMatchObject({
    after: '0',
    line: '240',
  });
  // The revised Normal style is a style definition, which reject keeps; compare the rest.
  expectBothLooks(result.bytes, base, revised, ['body', 'title', 'heading', 'cell'], false);
  const rejected = decided(stylesPartOf(readPackage(result.bytes))!, 'rejectAllRevisions')
    .root as OoxmlElement;
  expect(look(rejected, PLACES.title)).toEqual(look(stylesRoot(docx(base)), PLACES.title));
  expect(result.revisionCount).toBe(2);
});

test('a property only the original defaults state is gone after accept', () => {
  const base = CALIBRI + normal();
  const revised = APTOS + normal();
  const result = compare(base, revised);
  expectBothLooks(result.bytes, base, revised, ['body', 'title']);
  const accepted = decided(stylesPartOf(readPackage(result.bytes))!, 'acceptAllRevisions');
  const run = look(accepted.root as OoxmlElement).run;
  expect(run.color).toBeUndefined();
  expect(run.lang).toBeUndefined();
  expect(run.rFonts).toEqual({ ascii: 'Aptos', hAnsi: 'Aptos' });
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
    const base = baseDefaults + normal();
    const revised = revisedDefaults + normal();
    expectBothLooks(compare(base, revised).bytes, base, revised, ['body', 'title', 'cell']);
  }
  // Without paragraph defaults the revised document shows 8 pt after and 278/240 lines.
  const revised = defaults('<w:sz w:val="24"/>', null) + normal();
  const accepted = decided(
    stylesPartOf(readPackage(compare(CALIBRI + normal(), revised).bytes))!,
    'acceptAllRevisions'
  );
  expect(look(accepted.root as OoxmlElement).paragraph.spacing).toMatchObject({
    after: '160',
    line: '278',
  });
});

test('a document without a styles part keeps the application defaults on its side', () => {
  for (const [base, revised] of [
    [null, APTOS + normal()],
    [CALIBRI + normal(), null],
  ] as const)
    expectBothLooks(compare(base, revised).bytes, base, revised, ['body']);
});

test('the same shown defaults write no record', () => {
  // The revised document states what the application supplies to the original.
  const base = defaults(null, null) + normal();
  const revised =
    defaults(
      '<w:kern w:val="2"/><w:sz w:val="24"/><w:szCs w:val="24"/>',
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

test('different defaults under equal default styles still give the revised look', () => {
  const base = CALIBRI + normal() + heading(48);
  const revised = APTOS + normal() + heading(56);
  const result = compare(base, revised);
  expectBothLooks(result.bytes, base, revised, ['body', 'heading', 'title'], false);
  expectBothLooks(result.bytes, base, revised, ['body', 'title'], true);
});

test('a default paragraph style with another style id records the revised look', () => {
  const base = CALIBRI + normal();
  const revised = APTOS + normal('<w:rPr><w:b/></w:rPr>', 'Standard');
  const result = compare(base, revised);
  expectBothLooks(result.bytes, base, revised, ['body']);
  const xml = strFromU8(unzipSync(result.bytes)['word/styles.xml']!);
  // The original's default style keeps its id and name.
  expect(xml).toMatch(/w:styleId="Normal"[^>]*><w:name w:val="Normal"\/>/);
  // Two default records and the record in the default style.
  expect(result.revisionCount).toBe(3);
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
    expect(look(accepted).run.b).toBeDefined();
    expect(look(accepted).run.color).not.toEqual({ val: '00FF00' });
    // Reject gives the original look, also to the style based on the default style.
    for (const name of PLACES_WITH_HEADING)
      expect({ name, look: look(rejected, PLACES[name]) }).toEqual({
        name,
        look: look(stylesRoot(docx(base)), PLACES[name]),
      });
    expect(look(rejected, PLACES.heading).run.color).toEqual({ val: '00FF00' });
    expect(look(rejected).run.b).toBeUndefined();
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
  const revised = APTOS + normal();
  const result = compare(base, revised, { detect: false });
  const root = stylesRoot(result.bytes)!;
  expect(serializeOoxmlPart(stylesPartOf(readPackage(result.bytes))!)).not.toContain('PrChange');
  expect(look(root)).toEqual(look(stylesRoot(docx(revised))));
  expect(result.revisionCount).toBe(0);
});

test('the default records and the copied styles repeat no namespace declaration', () => {
  const xml = strFromU8(
    unzipSync(compare(CALIBRI + normal(), APTOS + normal()).bytes)['word/styles.xml']!
  );
  expect(xml.match(/xmlns:w=/g)).toHaveLength(1);
});

test('default records and body revisions take distinct ids', () => {
  const result = compare(CALIBRI + normal(), APTOS + normal(), {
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

test('the self-check refuses default records that resolve to other defaults', () => {
  const base = CALIBRI + normal();
  const revised = APTOS + normal();
  const output = readPackage(compare(base, revised).bytes);
  const original = readPackage(docx(base));
  const revisedPackage = readPackage(docx(revised));
  expect(selfCheck(output, original, revisedPackage).guard).toBeUndefined();
  // The same stories with the two documents swapped: only the defaults disagree.
  expect(selfCheck(output, revisedPackage, original).guard).toContain('defaults');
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
    const revised = APTOS + normal();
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
