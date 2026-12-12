// The runs that lose the link character style when a link goes.
//
// `withoutCharacterStyles` takes `w:rStyle` (ECMA-376 §17.3.2.29) off each run inside an
// unlinked `w:hyperlink` (§17.16.22): in revision wrappers, content controls, and simple
// fields too. A nested link stays a link and keeps its style.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage } from '../package/ooxml-package.ts';
import { serializeOoxmlPart, type OoxmlNode, type OoxmlPart } from '../package/ooxml-tree.ts';
import { withoutCharacterStyles } from '../store/hyperlink-run-style.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STYLED = (text: string) =>
  `<w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>${text}</w:t></w:r>`;

function partWith(paragraph: string): OoxmlPart {
  const read = readOoxmlPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body>${paragraph}</w:body></w:document>`
      ),
    })
  );
  if (!read.ok) throw new Error(read.reason);
  return read.package.parts.get(read.package.mainDocumentPart)!;
}

function outerLink(part: OoxmlPart): OoxmlNode {
  let found: OoxmlNode | null = null;
  const walk = (node: OoxmlNode) => {
    if (found || node.kind === 'textValue') return;
    if (node.kind === 'hyperlink') {
      found = node;
      return;
    }
    node.children.forEach(walk);
  };
  walk(part.root);
  if (!found) throw new Error('no link');
  return found;
}

/** The link's children, with the link styles taken off, as XML. */
function unlinkedXml(paragraph: string): string {
  const part = partWith(paragraph);
  const link = outerLink(part);
  const ids = new Set(['Hyperlink']);
  const children = link.children.map((child) => withoutCharacterStyles(child, ids));
  const root = { ...part.root };
  const replace = (node: OoxmlNode): OoxmlNode =>
    node.kind === 'textValue'
      ? node
      : node === link
        ? ({ ...node, children } as OoxmlNode)
        : ({ ...node, children: node.children.map(replace) } as OoxmlNode);
  return serializeOoxmlPart({ ...part, root: replace(root) as typeof part.root });
}

describe('withoutCharacterStyles', () => {
  test('reaches the result run of a simple field', () => {
    const xml = unlinkedXml(
      `<w:p><w:hyperlink w:anchor="a"><w:fldSimple w:instr="PAGE">${STYLED('7')}</w:fldSimple>` +
        `${STYLED('after')}</w:hyperlink></w:p>`
    );
    expect(xml).toContain('<w:fldSimple');
    expect(xml).not.toContain('rStyle');
  });

  test('leaves a nested link and its style alone', () => {
    const xml = unlinkedXml(
      `<w:p><w:hyperlink w:anchor="a">${STYLED('outer')}` +
        `<w:hyperlink w:anchor="b">${STYLED('inner')}</w:hyperlink></w:hyperlink></w:p>`
    );
    expect(xml.match(/rStyle/g)).toHaveLength(1);
    expect(xml).toMatch(/<w:hyperlink w:anchor="b">.*rStyle.*inner/s);
  });

  test('takes nothing from a run in a deleted revision but its own style', () => {
    const xml = unlinkedXml(
      `<w:p><w:hyperlink w:anchor="a"><w:del w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z">` +
        `<w:r><w:rPr><w:rStyle w:val="Hyperlink"/><w:b/></w:rPr><w:delText>gone</w:delText></w:r>` +
        `</w:del></w:hyperlink></w:p>`
    );
    expect(xml).toContain('<w:del ');
    expect(xml).toContain('<w:b/>');
    expect(xml).not.toContain('rStyle');
  });
});
