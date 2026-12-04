// `w14:paraId` / `w14:textId` on the paragraphs that a note lifecycle op adds: the separator
// paragraphs of a new notes part (`w:footnotes` CT_Footnotes, ECMA-376 Part 1 §17.11.15;
// `w:endnotes` CT_Endnotes, §17.11.8) and the paragraph of a new or converted note
// (`w:footnote` / `w:endnote` CT_FtnEdn, §17.11.10 / §17.11.2). The op itself carries the
// ids, so every collaboration replica that applies it saves the same values.

import { describe, expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import {
  applyNoteLifecycleOp,
  readOoxmlPackage,
  writeOoxmlPackage,
  type NoteLifecycleOp,
  type OoxmlNode,
  type OoxmlPackage,
} from '../package/index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const FOOTNOTES_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml';

/** A one-paragraph document, with `footnotes` as the footnotes part when given. */
function load(footnotes?: string): OoxmlPackage {
  const entries: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        (footnotes
          ? `<Override PartName="/word/footnotes.xml" ContentType="${FOOTNOTES_CT}"/>`
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`
    ),
  };
  if (footnotes) {
    entries['word/_rels/document.xml.rels'] = strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
    );
    entries['word/footnotes.xml'] = strToU8(footnotes);
  }
  const read = readOoxmlPackage(zipSync(entries));
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

function firstParagraphId(pkg: OoxmlPackage): string {
  const body = pkg.parts.get(pkg.mainDocumentPart)!.root.children.find((c) => c.kind === 'body')!;
  return body.children.find((child) => child.kind === 'paragraph')!.id;
}

function apply(pkg: OoxmlPackage, op: NoteLifecycleOp): OoxmlPackage {
  const result = applyNoteLifecycleOp(pkg, op);
  if (!result.ok) throw new Error(`${result.reason} ${result.detail ?? ''}`);
  return result.package;
}

function insert(pkg: OoxmlPackage, noteKind: 'footnote' | 'endnote' = 'footnote') {
  return apply(pkg, { op: 'insertNote', noteKind, paragraphId: firstParagraphId(pkg), offset: 5 });
}

function saved(pkg: OoxmlPackage, name: string): string {
  const entry = unzipSync(writeOoxmlPackage(pkg))[name];
  if (!entry) throw new Error(`missing ${name}`);
  return new TextDecoder().decode(entry);
}

/** The `w14:paraId` of each `<w:p>`, or '' for a paragraph without both ids. */
function paragraphIds(xml: string): string[] {
  return [...xml.matchAll(/<w:p\b([^>]*)>/g)].map((match) => {
    const paraId = /w14:paraId="([0-9A-F]{8})"/.exec(match[1]!)?.[1] ?? '';
    const textId = /w14:textId="([0-9A-F]{8})"/.exec(match[1]!)?.[1] ?? '';
    return paraId && textId ? paraId : '';
  });
}

/** Whether each `w:p` of the reopened part carries both ids in the w14 namespace, whatever the prefix. */
function identifiedParagraphs(pkg: OoxmlPackage, partName: string): boolean[] {
  const reread = readOoxmlPackage(writeOoxmlPackage(pkg));
  if (!reread.ok) throw new Error(reread.reason);
  const result: boolean[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.namespaceUri === W && node.localName === 'p') {
      const names = node.attributes
        .filter((attribute) => attribute.namespaceUri === W14)
        .map((attribute) => attribute.localName);
      result.push(names.includes('paraId') && names.includes('textId'));
    }
    for (const child of node.children) visit(child);
  };
  visit(reread.package.parts.get(partName)!.root);
  return result;
}

/** The `w14:paraId` values of the reopened part, whatever their prefix. */
function paragraphIdValues(pkg: OoxmlPackage, partName: string): string[] {
  const reread = readOoxmlPackage(writeOoxmlPackage(pkg));
  if (!reread.ok) throw new Error(reread.reason);
  const values: string[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    for (const attribute of node.attributes) {
      if (attribute.namespaceUri === W14 && attribute.localName === 'paraId') {
        values.push(attribute.value);
      }
    }
    for (const child of node.children) visit(child);
  };
  visit(reread.package.parts.get(partName)!.root);
  return values;
}

const SEPARATORS =
  '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
  '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>';

describe('paragraph ids of what a note lifecycle op adds', () => {
  test('a new notes part and its first note carry ids on every paragraph', () => {
    for (const noteKind of ['footnote', 'endnote'] as const) {
      const pkg = insert(load(), noteKind);
      const name = `word/${noteKind}s.xml`;
      const part = pkg.parts.get(`/${name}`)!;
      expect(
        part.root.namespaceBindings.some(
          (binding) => binding.prefix === 'w14' && binding.namespaceUri === W14
        )
      ).toBe(true);
      const ids = paragraphIds(saved(pkg, name));
      expect(ids).toHaveLength(3);
      for (const id of ids) expect(id).toMatch(/^[0-7][0-9A-F]{7}$/);
      expect(new Set(ids).size).toBe(3);
    }
  });

  test('a note added to an identified part gets an id that the part does not use', () => {
    const pkg = insert(
      load(
        `<w:footnotes xmlns:w="${W}" xmlns:w14="${W14}">` +
          '<w:footnote w:type="separator" w:id="-1"><w:p w14:paraId="00000001" w14:textId="00000001"><w:r><w:separator/></w:r></w:p></w:footnote>' +
          '<w:footnote w:id="1"><w:p w14:paraId="1A2B3C4D" w14:textId="77777777"><w:r><w:t>one</w:t></w:r></w:p></w:footnote>' +
          '</w:footnotes>'
      )
    );
    const xml = saved(pkg, 'word/footnotes.xml');
    const ids = paragraphIds(xml);
    expect(ids.slice(0, 2)).toEqual(['00000001', '1A2B3C4D']);
    expect(ids[2]).toMatch(/^[0-7][0-9A-F]{7}$/);
    expect(new Set(ids).size).toBe(3);
    expect(xml).toContain('w14:paraId="1A2B3C4D" w14:textId="77777777"');
  });

  test('a note added to a part without ids declares w14 and leaves the other notes alone', () => {
    const pkg = insert(load(`<w:footnotes xmlns:w="${W}">${SEPARATORS}</w:footnotes>`));
    const xml = saved(pkg, 'word/footnotes.xml');
    expect(paragraphIds(xml).map((id) => id !== '')).toEqual([false, false, true]);
    // The new note declares the prefix itself: the op changes no other node of the part.
    const root = pkg.parts.get('/word/footnotes.xml')!.root;
    expect(root.namespaceBindings.some((binding) => binding.namespaceUri === W14)).toBe(false);
    expect(xml).toContain(`xmlns:w14="${W14}"`);
  });

  test('a converted note keeps its id, and gets a fresh one when the target uses it', () => {
    const notes =
      `<w:footnotes xmlns:w="${W}" xmlns:w14="${W14}">${SEPARATORS}` +
      '<w:footnote w:id="1"><w:p w14:paraId="1A2B3C4D" w14:textId="1A2B3C4D"><w:r><w:footnoteRef/></w:r></w:p></w:footnote>' +
      '</w:footnotes>';
    const kept = apply(load(notes), { op: 'convertNote', fromKind: 'footnote', noteId: 1 });
    expect(paragraphIds(saved(kept, 'word/endnotes.xml'))).toContain('1A2B3C4D');

    // The separator ids of the new endnotes part are deterministic; plant one on the note.
    const target = paragraphIds(saved(insert(load(), 'endnote'), 'word/endnotes.xml'))[0]!;
    const clashing = notes.replaceAll('1A2B3C4D', target);
    const moved = apply(load(clashing), { op: 'convertNote', fromKind: 'footnote', noteId: 1 });
    const ids = paragraphIds(saved(moved, 'word/endnotes.xml'));
    expect(ids).toHaveLength(3);
    expect(ids).not.toContain('');
    expect(new Set(ids).size).toBe(3);
  });

  test('a note mints under an alias where the document rebinds w14 to another namespace', () => {
    // The root of an existing part binds `w14` to a foreign namespace.
    const notes =
      `<w:footnotes xmlns:w="${W}" xmlns:w14="urn:other">${SEPARATORS}` +
      '<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r></w:p></w:footnote>' +
      '</w:footnotes>';
    const inserted = insert(load(notes));
    expect(identifiedParagraphs(inserted, '/word/footnotes.xml')).toEqual([
      false,
      false,
      false,
      true,
    ]);

    expect(new Set(paragraphIdValues(inserted, '/word/footnotes.xml')).size).toBe(1);

    // A converted note rebinds `w14` to a foreign namespace on an inner element.
    const nested =
      `<w:footnotes xmlns:w="${W}">${SEPARATORS}` +
      `<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r></w:p>` +
      `<w:sdt xmlns:w14="urn:other"><w:sdtContent><w:p><w:r><w:t>x</w:t></w:r></w:p></w:sdtContent></w:sdt>` +
      '</w:footnote></w:footnotes>';
    const moved = apply(load(nested), { op: 'convertNote', fromKind: 'footnote', noteId: 1 });
    expect(identifiedParagraphs(moved, '/word/endnotes.xml')).toEqual([true, true, true, true]);
    expect(new Set(paragraphIdValues(moved, '/word/endnotes.xml')).size).toBe(4);
  });

  test('a kept paragraph id gets the text id that it lacks', () => {
    const notes =
      `<w:footnotes xmlns:w="${W}" xmlns:w14="${W14}">${SEPARATORS}` +
      '<w:footnote w:id="1"><w:p w14:paraId="1A2B3C4D"><w:r><w:footnoteRef/></w:r></w:p></w:footnote>' +
      '</w:footnotes>';
    const moved = apply(load(notes), { op: 'convertNote', fromKind: 'footnote', noteId: 1 });
    expect(saved(moved, 'word/endnotes.xml')).toContain(
      'w14:paraId="1A2B3C4D" w14:textId="1A2B3C4D"'
    );
  });
});
