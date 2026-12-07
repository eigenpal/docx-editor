/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The output keeps the original's document defaults (§17.7.5.1) under the revised styles. When
// the default paragraph styles differ, that style takes the revised default look as a tracked
// style change (§17.13.5.29, §17.13.5.31), so accept shows the revised look and reject the
// original's.
import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import {
  applyTreeOp,
  readOoxmlPackage,
  serializeOoxmlPart,
  stylesPartOf,
  type OoxmlPackage,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { compareDocuments } from '../index.ts';
import { childNamed, elementChildren, type ElementNode } from '../xml-fragments.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const DATE = new Date('2026-01-10T12:00:00Z');

interface Input {
  readonly rPrDefault?: string;
  readonly pPrDefault?: string;
  readonly normal?: string;
  readonly text?: string;
}

function docx({ rPrDefault, pPrDefault, normal = '', text = 'Same text.' }: Input): Uint8Array {
  const defaults =
    (rPrDefault === undefined ? '' : `<w:rPrDefault><w:rPr>${rPrDefault}</w:rPr></w:rPrDefault>`) +
    (pPrDefault === undefined ? '' : `<w:pPrDefault><w:pPr>${pPrDefault}</w:pPr></w:pPrDefault>`);
  const files: Record<string, string> = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${CT}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT}.styles+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/></Relationships>`,
    'word/document.xml': `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`,
    'word/styles.xml': `<w:styles xmlns:w="${W}"><w:docDefaults>${defaults}</w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>${normal}</w:style></w:styles>`,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

function compare(base: Input, revised: Input, detectFormatChanges = true) {
  const result = compareDocuments(docx(base), docx(revised), {
    authorName: 'Reviewer',
    date: DATE,
    detectFormatChanges,
  });
  if (!result.ok) throw new Error(result.message);
  return result;
}

function stylesOf(input: Input | OoxmlPackage): OoxmlPart {
  const pkg = 'parts' in input ? input : readPackage(docx(input as Input));
  return stylesPartOf(pkg)!;
}

function readPackage(bytes: Uint8Array): OoxmlPackage {
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

function decided(part: OoxmlPart, op: 'acceptAllRevisions' | 'rejectAllRevisions'): OoxmlPart {
  const result = applyTreeOp(part, { op });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const attrs = (node: ElementNode | undefined) =>
  Object.fromEntries((node?.attributes ?? []).map((a) => [a.localName, a.value]));

/**
 * What a paragraph in the default style shows: the document defaults, then the style, with
 * the values that apply when no level states one (§17.3.1.33, §17.3.2.38).
 */
function look(part: OoxmlPart) {
  const root = part.root as ElementNode;
  const defaults = childNamed(root, 'docDefaults');
  const level = (container: ElementNode | undefined, kind: 'rPr' | 'pPr') =>
    container ? childNamed(container, kind) : undefined;
  const rDefault = level(defaults && childNamed(defaults, 'rPrDefault'), 'rPr');
  const pDefault = level(defaults && childNamed(defaults, 'pPrDefault'), 'pPr');
  const style = elementChildren(root).find((child) => attrs(child).default === '1')!;
  const rStyle = childNamed(style, 'rPr');
  const pStyle = childNamed(style, 'pPr');
  const prop = (kind: ElementNode | undefined, name: string) =>
    kind ? childNamed(kind, name) : undefined;
  // A theme font supersedes the explicit font of its slot (§17.3.2.26); a style that states
  // either replaces both.
  const slot = (explicit: string, theme: string) => {
    const own = attrs(prop(rStyle, 'rFonts'));
    const source = explicit in own || theme in own ? own : attrs(prop(rDefault, 'rFonts'));
    return source[theme] ? `theme:${source[theme]}` : source[explicit];
  };
  const spacing = { ...attrs(prop(pDefault, 'spacing')), ...attrs(prop(pStyle, 'spacing')) };
  const value = (name: string, fallback: string) =>
    attrs(prop(rStyle, name)).val ?? attrs(prop(rDefault, name)).val ?? fallback;
  return {
    ascii: slot('ascii', 'asciiTheme'),
    hAnsi: slot('hAnsi', 'hAnsiTheme'),
    size: value('sz', '20'),
    color: value('color', 'auto'),
    after: spacing.after ?? '0',
    before: spacing.before ?? '0',
    line: `${spacing.line ?? '240'}/${spacing.lineRule ?? 'auto'}`,
    jc: attrs(prop(pStyle, 'jc')).val ?? attrs(prop(pDefault, 'jc')).val ?? 'start',
  };
}

const CALIBRI_11: Input = {
  rPrDefault:
    '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/>',
  pPrDefault: '<w:spacing w:after="160" w:line="259" w:lineRule="auto"/>',
};
const APTOS_12: Input = {
  rPrDefault: '<w:rFonts w:ascii="Aptos" w:hAnsi="Aptos"/><w:sz w:val="24"/><w:szCs w:val="24"/>',
  normal: '<w:rPr><w:color w:val="333333"/></w:rPr>',
};

test('different defaults: accept shows the revised look and reject the original look', () => {
  const result = compare(CALIBRI_11, APTOS_12);
  const styles = stylesOf(readPackage(result.bytes));
  const xml = serializeOoxmlPart(styles);
  expect(xml).toContain('<w:rPrChange');
  expect(xml).toContain('<w:pPrChange');
  // The original's document defaults stay.
  expect(xml).toContain('w:ascii="Calibri"');
  expect(look(decided(styles, 'acceptAllRevisions'))).toEqual(look(stylesOf(APTOS_12)));
  expect(look(decided(styles, 'rejectAllRevisions'))).toEqual(look(stylesOf(CALIBRI_11)));
  // The style record is a tracked change a reviewer decides.
  expect(result.revisionCount).toBe(2);
  expect(result.changed).toBe(true);
});

test('the revised document without paragraph defaults shows no added spacing', () => {
  const styles = stylesOf(readPackage(compare(CALIBRI_11, APTOS_12).bytes));
  const accepted = look(decided(styles, 'acceptAllRevisions'));
  expect(accepted).toMatchObject({ after: '0', before: '0', line: '240/auto', size: '24' });
  // Only the slots the original's defaults state are written back to their standard values.
  const normal = serializeOoxmlPart(styles).match(/<w:style\b[\s\S]*?<\/w:style>/)![0];
  const spacing = /<w:pPr><w:spacing [^>]*\/>/.exec(normal)![0];
  expect(spacing).toContain('w:after="0"');
  expect(spacing).toContain('w:line="240"');
  expect(spacing).not.toContain('w:before');
});

test('the same defaults leave the default paragraph style without a record', () => {
  const revised = { ...CALIBRI_11, normal: APTOS_12.normal };
  const xml = serializeOoxmlPart(stylesOf(readPackage(compare(CALIBRI_11, revised).bytes)));
  expect(xml).not.toContain('PrChange');
  expect(xml).toContain('w:val="333333"');
});

test('a default paragraph style that differs only in non-formatting parts keeps its look', () => {
  const revised: Input = {
    ...APTOS_12,
    normal: '<w:uiPriority w:val="1"/><w:qFormat/>',
  };
  const xml = serializeOoxmlPart(stylesOf(readPackage(compare(CALIBRI_11, revised).bytes)));
  expect(xml).not.toContain('PrChange');
  expect(xml).not.toContain('Aptos');
});

test('without paragraph defaults on both sides no paragraph properties are written', () => {
  const base: Input = { rPrDefault: CALIBRI_11.rPrDefault };
  const xml = serializeOoxmlPart(stylesOf(readPackage(compare(base, APTOS_12).bytes)));
  expect(xml).toContain('<w:rPrChange');
  expect(xml).not.toContain('<w:pPrChange');
  expect(xml).not.toContain('<w:spacing');
});

test('an explicit font in the style beats a theme font of the same slot', () => {
  const base: Input = {
    rPrDefault: '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/>',
  };
  const revised: Input = {
    rPrDefault: '<w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/><w:sz w:val="22"/>',
    normal: '<w:rPr><w:rFonts w:ascii="Georgia"/></w:rPr>',
  };
  const styles = stylesOf(readPackage(compare(base, revised).bytes));
  const accepted = look(decided(styles, 'acceptAllRevisions'));
  expect(accepted).toEqual(look(stylesOf(revised)));
  expect(accepted).toMatchObject({ ascii: 'Georgia', hAnsi: 'theme:minorHAnsi' });
  expect(look(decided(styles, 'rejectAllRevisions'))).toEqual(look(stylesOf(base)));
  const normal = serializeOoxmlPart(styles).match(/<w:style\b[\s\S]*?<\/w:style>/)![0];
  expect(normal).not.toContain('asciiTheme');
});

test('a theme font in the defaults gives way to an explicit revised default font', () => {
  const base: Input = {
    rPrDefault: '<w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/>',
  };
  const styles = stylesOf(readPackage(compare(base, APTOS_12).bytes));
  expect(look(decided(styles, 'acceptAllRevisions'))).toEqual(look(stylesOf(APTOS_12)));
  expect(look(decided(styles, 'rejectAllRevisions'))).toEqual(look(stylesOf(base)));
});

test('the style keeps its own formatting over the revised defaults', () => {
  const revised: Input = {
    ...APTOS_12,
    normal:
      '<w:pPr><w:spacing w:after="120"/><w:jc w:val="both"/></w:pPr><w:rPr><w:sz w:val="28"/></w:rPr>',
  };
  const styles = stylesOf(readPackage(compare(CALIBRI_11, revised).bytes));
  const accepted = look(decided(styles, 'acceptAllRevisions'));
  expect(accepted).toEqual(look(stylesOf(revised)));
  expect(accepted).toMatchObject({ after: '120', size: '28', jc: 'both', line: '240/auto' });
  expect(look(decided(styles, 'rejectAllRevisions'))).toEqual(look(stylesOf(CALIBRI_11)));
});

test('with format detection off the style takes the revised look without a record', () => {
  const result = compare(CALIBRI_11, APTOS_12, false);
  const styles = stylesOf(readPackage(result.bytes));
  expect(serializeOoxmlPart(styles)).not.toContain('PrChange');
  expect(look(styles)).toEqual(look(stylesOf(APTOS_12)));
});

test('the output reopens with the same style record', () => {
  const result = compare(CALIBRI_11, APTOS_12);
  const reopened = stylesOf(readPackage(result.bytes));
  expect(look(decided(reopened, 'rejectAllRevisions'))).toEqual(look(stylesOf(CALIBRI_11)));
  expect(look(decided(reopened, 'acceptAllRevisions'))).toEqual(look(stylesOf(APTOS_12)));
});
