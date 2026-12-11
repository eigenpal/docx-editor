// A pasted link whose target is refused loses its wrapper and its link character style.
//
// The paste keeps the text of a `w:hyperlink` (ECMA-376 §17.16.22) whose target is refused,
// but the text is no longer a link, so it must not keep the hyperlink character style
// (`w:rStyle`, §17.3.2.29) that makes it look like one. Other formatting stays.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage, type OoxmlPackage } from '../package/ooxml-package.ts';
import { serializeOoxmlPart, type OoxmlNode } from '../package/ooxml-tree.ts';
import { TreePackageStore } from '../store/tree-package-store.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const STYLES =
  `<w:styles xmlns:w="${W}">` +
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/>' +
  '<w:rPr><w:u w:val="single"/></w:rPr></w:style>' +
  '<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/>' +
  '<w:rPr><w:b/></w:rPr></w:style></w:styles>';

function fragment(body: string, rels: string, styles: string | null): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        (styles
          ? '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        (styles ? `<Relationship Id="rIdS" Type="${R}/styles" Target="styles.xml"/>` : '') +
        `${rels}</Relationships>`
    ),
    ...(styles ? { 'word/styles.xml': strToU8(styles) } : {}),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

function load(bytes: Uint8Array): OoxmlPackage {
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

function pasted(body: string, rels: string): string {
  const target = load(fragment('<w:p/>', '', STYLES));
  const store = new TreePackageStore(target, target.parts.get(target.mainDocumentPart)!);
  let hostId = '';
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'paragraph' && !hostId) hostId = node.id;
    for (const child of node.children) walk(child);
  };
  walk(store.currentPackage().parts.get(target.mainDocumentPart)!.root);
  const result = store.applyFragmentPaste(
    { kind: 'body' },
    {
      paragraphId: hostId,
      offset: 0,
      fragmentBytes: fragment(body, rels, STYLES),
      lastMarkCovered: true,
    }
  );
  expect(result.ok).toBe(true);
  return serializeOoxmlPart(store.currentPackage().parts.get(target.mainDocumentPart)!);
}

const REFUSED = `<Relationship Id="rIdJs" Type="${R}/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>`;
const ALLOWED = `<Relationship Id="rIdOk" Type="${R}/hyperlink" Target="https://example.com/" TargetMode="External"/>`;

describe('paste of a link whose target is refused', () => {
  test('keeps the text without the link style', () => {
    const xml = pasted(
      '<w:p><w:hyperlink r:id="rIdJs"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/><w:b/></w:rPr>' +
        '<w:t>click me</w:t></w:r></w:hyperlink></w:p>',
      REFUSED
    );
    expect(xml).toContain('click me');
    expect(xml).not.toContain('<w:hyperlink');
    expect(xml).not.toContain('rStyle');
    expect(xml).toContain('<w:b/>');
  });

  test('preserves the namespace and formatting of text from a removed link', () => {
    const xml = pasted(
      '<w:p><w:hyperlink r:id="rIdJs" xmlns:ext="urn:example:run">' +
        '<w:r><w:rPr><w:rStyle ext:val="Hyperlink" w:val="Strong"/></w:rPr><w:t>A</w:t></w:r>' +
        '<w:r><w:rPr ext:flag="keep"><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>B</w:t></w:r>' +
        '</w:hyperlink></w:p>',
      REFUSED
    );
    expect(xml).not.toContain('<w:hyperlink');
    expect(xml).toContain('w:val="Strong"');
    expect(xml).not.toContain('w:val="Hyperlink"');
    expect(xml).toContain('xmlns:ext="urn:example:run"');
    expect(xml).toContain('ext:flag="keep"');
  });

  test('keeps another character style', () => {
    const xml = pasted(
      '<w:p><w:hyperlink r:id="rIdJs"><w:r><w:rPr><w:rStyle w:val="Strong"/></w:rPr>' +
        '<w:t>click me</w:t></w:r></w:hyperlink></w:p>',
      REFUSED
    );
    expect(xml).toContain('<w:rStyle w:val="Strong"/>');
  });

  test('a link whose target is allowed keeps its style', () => {
    const xml = pasted(
      '<w:p><w:hyperlink r:id="rIdOk"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr>' +
        '<w:t>click me</w:t></w:r></w:hyperlink></w:p>',
      ALLOWED
    );
    expect(xml).toContain('<w:hyperlink');
    expect(xml).toContain('<w:rStyle w:val="Hyperlink"/>');
  });
});
