// A note insert or conversion defines the built-in note styles it names (issue #2230).
//
// The reference character style makes the mark superscript (w:vertAlign, ECMA-376
// §17.3.2.42), and the note text paragraph style sets the note text size. A document style
// that already plays a role, by id or by primary name (w:name, §17.7.4.9), keeps its
// definition and its id.

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  applyNoteLifecycleOp,
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlNode,
  type OoxmlPackage,
} from '../package/index.ts';
import { buildStyleCascadeTable, cascadeRunProperties } from '../../layout/style-cascade.ts';
import { resolveRunStyle } from '../../layout/run-style.ts';
import { stylesPartOf } from '../package/ooxml-indexes.ts';
import { applyNoteLifecycleOpWith } from '../package/note-lifecycle.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NORMAL =
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>';

function docx(styles: string | null): OoxmlPackage {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        (styles === null
          ? ''
          : '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        (styles === null
          ? ''
          : `<Relationship Id="rIdS" Type="${R}/styles" Target="styles.xml"/>`) +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`
    ),
  };
  if (styles !== null)
    files['word/styles.xml'] = strToU8(`<w:styles xmlns:w="${W}">${styles}</w:styles>`);
  const read = readOoxmlPackage(zipSync(files));
  if (!read.ok) throw new Error('read');
  return read.package;
}

function firstParagraph(node: OoxmlNode): OoxmlNode | null {
  if (node.kind === 'paragraph') return node;
  if (node.kind === 'textValue') return null;
  for (const child of node.children) {
    const hit = firstParagraph(child);
    if (hit) return hit;
  }
  return null;
}

function insert(
  pkg: OoxmlPackage,
  noteKind: 'footnote' | 'endnote',
  createStylesPart = false
): OoxmlPackage {
  const paragraph = firstParagraph(pkg.parts.get(pkg.mainDocumentPart)!.root)!;
  const result = applyNoteLifecycleOpWith(
    pkg,
    { op: 'insertNote', noteKind, paragraphId: paragraph.id, offset: 5 },
    { createStylesPart }
  );
  if (!result.ok) throw new Error(`refused ${result.reason} ${result.detail ?? ''}`);
  return result.package;
}

function saved(pkg: OoxmlPackage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, bytes] of Object.entries(unzipSync(writeOoxmlPackage(pkg)))) {
    if (name.endsWith('.xml') || name.endsWith('.rels')) out[name] = strFromU8(bytes);
  }
  return out;
}

/** Each `w:style` in the saved styles part, as `type:id`. */
function styleList(xml: string): string[] {
  return [...xml.matchAll(/<w:style\b[^>]*>/g)].map((match) => {
    const type = /w:type="([^"]*)"/.exec(match[0])?.[1];
    const id = /w:styleId="([^"]*)"/.exec(match[0])?.[1];
    return `${type}:${id}`;
  });
}

function vals(xml: string, localName: string): string[] {
  return [...xml.matchAll(new RegExp(`<w:${localName} w:val="([^"]*)"`, 'g'))].map((m) => m[1]!);
}

/** The effective run style of a run that names `styleId`, through the style cascade. */
function effectiveRun(pkg: OoxmlPackage, styleId: string) {
  const table = buildStyleCascadeTable((stylesPartOf(pkg)?.root ?? null) as never);
  const props = cascadeRunProperties(
    [],
    [{ localName: 'rStyle', attributes: { val: styleId } } as never],
    table
  );
  return resolveRunStyle(props, table.themeFonts);
}

describe('inserting a note defines its styles', () => {
  for (const [noteKind, reference, text] of [
    ['footnote', 'FootnoteReference', 'FootnoteText'],
    ['endnote', 'EndnoteReference', 'EndnoteText'],
  ] as const) {
    test(`${noteKind}: a document without note styles gets both, once`, () => {
      const pkg = insert(insert(docx(NORMAL), noteKind), noteKind);
      const xml = saved(pkg);
      expect(styleList(xml['word/styles.xml']!)).toEqual([
        'paragraph:Normal',
        `character:${reference}`,
        `paragraph:${text}`,
      ]);
      expect(xml['word/styles.xml']).toContain('<w:vertAlign w:val="superscript"/>');
      expect(xml['word/styles.xml']).toContain('<w:sz w:val="20"/>');
      expect(xml['word/styles.xml']).toContain(`<w:basedOn w:val="Normal"/>`);
      expect(vals(xml['word/document.xml']!, 'rStyle')).toEqual([reference, reference]);
      const notes = xml[`word/${noteKind}s.xml`]!;
      expect(vals(notes, 'rStyle')).toEqual([reference, reference]);
      expect(vals(notes, 'pStyle')).toEqual([text, text]);
      expect(effectiveRun(pkg, reference).verticalAlign).toBe('superscript');
    });
  }

  test("a document's own note styles keep their definitions", () => {
    const own =
      '<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/>' +
      '<w:rPr><w:b/><w:vertAlign w:val="superscript"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/>' +
      '<w:rPr><w:sz w:val="16"/></w:rPr></w:style>';
    const before = saved(docx(NORMAL + own))['word/styles.xml'];
    const xml = saved(insert(docx(NORMAL + own), 'footnote'));
    expect(xml['word/styles.xml']).toBe(before);
  });

  test('a style with a localized id and the built-in name is reused', () => {
    const localized =
      '<w:style w:type="character" w:styleId="Funotenzeichen"><w:name w:val="footnote reference"/>' +
      '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Funotentext"><w:name w:val="Footnote Text"/></w:style>';
    const xml = saved(insert(docx(NORMAL + localized), 'footnote'));
    expect(styleList(xml['word/styles.xml']!)).toEqual([
      'paragraph:Normal',
      'character:Funotenzeichen',
      'paragraph:Funotentext',
    ]);
    expect(vals(xml['word/document.xml']!, 'rStyle')).toEqual(['Funotenzeichen']);
    expect(vals(xml['word/footnotes.xml']!, 'pStyle')).toEqual(['Funotentext']);
  });

  test('a style of another type with the built-in id gets a free id', () => {
    const clash =
      '<w:style w:type="paragraph" w:styleId="FootnoteReference"><w:name w:val="My reference"/></w:style>';
    const pkg = insert(insert(docx(NORMAL + clash), 'footnote'), 'footnote');
    const xml = saved(pkg);
    expect(styleList(xml['word/styles.xml']!)).toEqual([
      'paragraph:Normal',
      'paragraph:FootnoteReference',
      'character:FootnoteReference1',
      'paragraph:FootnoteText',
    ]);
    expect(vals(xml['word/document.xml']!, 'rStyle')).toEqual([
      'FootnoteReference1',
      'FootnoteReference1',
    ]);
    expect(effectiveRun(pkg, 'FootnoteReference1').verticalAlign).toBe('superscript');
  });

  test('a document without a styles part gets a styles part with the note styles', () => {
    const pkg = insert(insert(docx(null), 'footnote', true), 'footnote', true);
    const xml = saved(pkg);
    // The part holds only the note styles, without w:docDefaults: omitted document defaults
    // stay application-defined (§17.7.5.1), as they were without the part.
    expect(styleList(xml['word/styles.xml']!)).toEqual([
      'character:FootnoteReference',
      'paragraph:FootnoteText',
    ]);
    expect(xml['word/styles.xml']).not.toContain('docDefaults');
    expect(xml['word/styles.xml']).not.toContain('basedOn');
    // One content type override and one main document relationship (§11.3.12).
    expect(xml['[Content_Types].xml']!.match(/PartName="\/word\/styles.xml"/g)).toHaveLength(1);
    expect(xml['[Content_Types].xml']).toContain(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml'
    );
    expect(xml['word/_rels/document.xml.rels']!.match(/relationships\/styles"/g)).toHaveLength(1);
    expect(vals(xml['word/document.xml']!, 'rStyle')).toEqual([
      'FootnoteReference',
      'FootnoteReference',
    ]);
    expect(vals(xml['word/footnotes.xml']!, 'pStyle')).toEqual(['FootnoteText', 'FootnoteText']);
    expect(effectiveRun(pkg, 'FootnoteReference').verticalAlign).toBe('superscript');

    // The saved package reopens with the same styles part.
    const reopened = readOoxmlPackage(writeOoxmlPackage(pkg));
    if (!reopened.ok) throw new Error('reopen');
    expect(saved(reopened.package)['word/styles.xml']).toBe(xml['word/styles.xml']);
    expect(effectiveRun(reopened.package, 'FootnoteReference').verticalAlign).toBe('superscript');
  });

  test('the new styles part keeps the document defaults of a package without one', () => {
    const before = buildStyleCascadeTable(null);
    const after = buildStyleCascadeTable(
      (stylesPartOf(insert(docx(null), 'footnote', true))?.root ?? null) as never
    );
    expect(after.docDefaultsRun).toEqual(before.docDefaultsRun);
    expect(after.docDefaultsParagraph).toEqual(before.docDefaultsParagraph);
  });

  test('without createStylesPart, a document without a styles part gets none', () => {
    const xml = saved(insert(docx(null), 'footnote'));
    expect(xml['word/styles.xml']).toBeUndefined();
    expect(xml['word/_rels/document.xml.rels'] ?? '').not.toContain('relationships/styles');
    expect(vals(xml['word/document.xml']!, 'rStyle')).toEqual(['FootnoteReference']);
    expect(vals(xml['word/footnotes.xml']!, 'pStyle')).toEqual([]);
  });
});

describe('converting notes defines the target kind styles', () => {
  test('a footnote converted to an endnote takes the endnote styles', () => {
    const pkg = insert(docx(NORMAL), 'footnote');
    const converted = applyNoteLifecycleOp(pkg, {
      op: 'convertAllNotes',
      fromKind: 'footnote',
    });
    if (!converted.ok) throw new Error('convert refused');
    const xml = saved(converted.package);
    expect(styleList(xml['word/styles.xml']!)).toEqual([
      'paragraph:Normal',
      'character:FootnoteReference',
      'paragraph:FootnoteText',
      'character:EndnoteReference',
      'paragraph:EndnoteText',
    ]);
    expect(vals(xml['word/document.xml']!, 'rStyle')).toEqual(['EndnoteReference']);
    expect(vals(xml['word/endnotes.xml']!, 'rStyle')).toEqual(['EndnoteReference']);
    expect(vals(xml['word/endnotes.xml']!, 'pStyle')).toEqual(['EndnoteText']);

    const back = applyNoteLifecycleOp(converted.package, {
      op: 'convertAllNotes',
      fromKind: 'endnote',
    });
    if (!back.ok) throw new Error('convert back refused');
    const again = saved(back.package);
    expect(styleList(again['word/styles.xml']!)).toHaveLength(5);
    expect(vals(again['word/document.xml']!, 'rStyle')).toEqual(['FootnoteReference']);
    expect(vals(again['word/footnotes.xml']!, 'pStyle')).toEqual(['FootnoteText']);
  });

  test('a conversion in a document without a styles part creates one when allowed', () => {
    // A footnote that a session added without a styles part, converted by a solo edit.
    const pkg = insert(docx(null), 'footnote');
    const converted = applyNoteLifecycleOpWith(
      pkg,
      { op: 'convertAllNotes', fromKind: 'footnote' },
      { createStylesPart: true }
    );
    if (!converted.ok) throw new Error('convert refused');
    const xml = saved(converted.package);
    expect(styleList(xml['word/styles.xml']!)).toEqual([
      'character:EndnoteReference',
      'paragraph:EndnoteText',
    ]);
    expect(xml['word/_rels/document.xml.rels']!.match(/relationships\/styles"/g)).toHaveLength(1);
    expect(vals(xml['word/document.xml']!, 'rStyle')).toEqual(['EndnoteReference']);
    // A conversion renames a note text style; it does not style a paragraph that named none.
    expect(vals(xml['word/endnotes.xml']!, 'pStyle')).toEqual([]);
  });

  test('a dangling built-in id converts beside a localized source style', () => {
    const localized =
      '<w:style w:type="character" w:styleId="Funotenzeichen"><w:name w:val="footnote reference"/>' +
      '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>';
    // A body run that names the built-in id although the document's style has another id.
    let pkg = insert(docx(NORMAL + localized), 'footnote');
    const xml = saved(pkg)['word/document.xml']!.replace(
      'w:val="Funotenzeichen"',
      'w:val="FootnoteReference"'
    );
    expect(xml).toContain('FootnoteReference');
    const files = unzipSync(writeOoxmlPackage(pkg));
    files['word/document.xml'] = strToU8(xml);
    const read = readOoxmlPackage(zipSync(files));
    if (!read.ok) throw new Error('read');
    pkg = read.package;
    const converted = applyNoteLifecycleOp(pkg, { op: 'convertAllNotes', fromKind: 'footnote' });
    if (!converted.ok) throw new Error('convert refused');
    const out = saved(converted.package);
    expect(vals(out['word/document.xml']!, 'rStyle')).toEqual(['EndnoteReference']);
    expect(vals(out['word/endnotes.xml']!, 'rStyle')).toEqual(['EndnoteReference']);
  });

  test('a localized source style converts to the target style', () => {
    const localized =
      '<w:style w:type="character" w:styleId="Funotenzeichen"><w:name w:val="footnote reference"/>' +
      '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>';
    const pkg = insert(docx(NORMAL + localized), 'footnote');
    const converted = applyNoteLifecycleOp(pkg, { op: 'convertAllNotes', fromKind: 'footnote' });
    if (!converted.ok) throw new Error('convert refused');
    const xml = saved(converted.package);
    expect(vals(xml['word/document.xml']!, 'rStyle')).toEqual(['EndnoteReference']);
    expect(vals(xml['word/endnotes.xml']!, 'rStyle')).toEqual(['EndnoteReference']);
  });
});
