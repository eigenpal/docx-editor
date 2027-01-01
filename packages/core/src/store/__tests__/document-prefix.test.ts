// The first blocks of a very long main part, handed out while the rest reads. The blocks must be
// the first blocks of the document, laid out on its first section, and the package must read as
// it does when nobody asks for them.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { setDocumentPrefixMinCharsForTest } from '../package/document-prefix.ts';
import {
  readOoxmlPackage,
  readOoxmlPackageSteps,
  type OoxmlPackage,
  type OoxmlPackageResult,
} from '../package/ooxml-package.ts';
import { setSteppedPartReadForTest } from '../package/ooxml-part-steps.ts';
import type { OoxmlElementNode, OoxmlNode } from '../package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MAIN = '/word/document.xml';

const restores: (() => void)[] = [];
beforeAll(() => {
  restores.push(setSteppedPartReadForTest(0, 300), setDocumentPrefixMinCharsForTest(1000));
});
afterAll(() => restores.forEach((restore) => restore()));

const paragraph = (index: number, properties = '') =>
  `<w:p>${properties && `<w:pPr>${properties}</w:pPr>`}<w:r><w:t>Paragraph ${index}</w:t></w:r></w:p>`;
const paragraphs = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => paragraph(from + index)).join('');
/** A paragraph of `length` more characters. The part reads in steps of 300 characters. */
const long = (length: number) => `<w:p><w:r><w:t>${'x'.repeat(length)}</w:t></w:r></w:p>`;
const section = (width: number, more = '') =>
  `<w:sectPr><w:pgSz w:w="${width}" w:h="15840"/>${more}</w:sectPr>`;

/** A package whose main part is stored before the styles, as most producers write it. */
function bytes(document: string, extra: Record<string, string> = {}): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="${MAIN}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(document),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/customXml" Target="../customXml/item1.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(`<w:styles xmlns:w="${W}"/>`),
    ...Object.fromEntries(Object.entries(extra).map(([name, xml]) => [name, strToU8(xml)])),
  });
}

const documentOf = (body: string, before = '') =>
  `<w:document xmlns:w="${W}">${before}<w:body>${body}</w:body></w:document>`;

function read(file: Uint8Array): { result: OoxmlPackageResult; prefixes: OoxmlPackage[] } {
  const prefixes: OoxmlPackage[] = [];
  const reader = readOoxmlPackageSteps(file, undefined, (prefix) => prefixes.push(prefix));
  for (;;) {
    const next = reader.next();
    if (next.done) return { result: next.value, prefixes };
  }
}

function packageOf(result: OoxmlPackageResult): OoxmlPackage {
  if (!result.ok) throw new Error(result.reason);
  return result.package;
}

const elements = (node: OoxmlNode | undefined): OoxmlElementNode[] =>
  node && 'children' in node
    ? node.children.filter((child): child is OoxmlElementNode => 'children' in child)
    : [];
function bodyOf(pkg: OoxmlPackage): OoxmlElementNode[] {
  const root = pkg.parts.get(MAIN)!.root;
  return elements(elements(root).find((child) => child.localName === 'body'));
}
const shape = (node: OoxmlNode): string =>
  JSON.stringify(node, (key, value: unknown) => (key === 'id' ? undefined : value));

describe('the first blocks of a long main part', () => {
  test('are the first blocks of the document and the properties of its section', () => {
    const file = bytes(documentOf(paragraphs(400) + section(9000)));
    const { result, prefixes } = read(file);
    expect(prefixes).toHaveLength(1);
    const early = bodyOf(prefixes[0]!);
    const whole = bodyOf(packageOf(result));
    expect(early).toHaveLength(73);
    expect(early.slice(0, 72).map(shape)).toEqual(whole.slice(0, 72).map(shape));
    expect(shape(early[72]!)).toBe(shape(whole.at(-1)!));
    // Nothing is shared, so no cache keyed by a node of the page answers for the document.
    expect(early.some((node, index) => node === whole[index])).toBe(false);
  });

  test('leave the package as it reads without a listener', () => {
    const file = bytes(documentOf(paragraphs(400) + section(9000)), {
      // Custom data that cannot be read stays bytes and is reported.
      'customXml/item1.xml': '<unclosed>',
    });
    const { result, prefixes } = read(file);
    const plain = readOoxmlPackage(file);
    expect(result).toEqual(plain);
    expect(prefixes[0]!.unreadParts).toHaveLength(1);
    expect(prefixes[0]!.unreadParts).toEqual(packageOf(plain).unreadParts);
    expect([...packageOf(result).parts.keys()]).toEqual([...packageOf(plain).parts.keys()]);
    // The styles are stored after the main part, and the page still shows with them.
    expect([...prefixes[0]!.parts.keys()]).toEqual([...packageOf(plain).parts.keys()]);
  });

  test('take the section they end in, not the last one of the document', () => {
    const body =
      paragraphs(100) + paragraph(100, section(5000)) + paragraphs(300, 101) + section(9000);
    expect(shape(bodyOf(read(bytes(documentOf(body))).prefixes[0]!).at(-1)!)).toContain('"5000"');
  });

  test('take a section that ends right after them', () => {
    const body =
      paragraphs(72) + paragraph(72, section(5000)) + paragraphs(300, 73) + section(9000);
    expect(shape(bodyOf(read(bytes(documentOf(body))).prefixes[0]!).at(-1)!)).toContain('"5000"');
  });

  test('take the section that the reader is in when they are handed out', () => {
    // The part reads in steps of 300 characters, so some of these end inside the paragraph.
    const wrap = (content: string) => `<w:sdt><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
    const custom = (content: string) => `<w:customXml w:element="part">${content}</w:customXml>`;
    for (const inside of [(content: string) => content, wrap, custom])
      for (let filler = 0; filler < 300; filler += 7) {
        const end = `<w:p><w:pPr><w:rPr/>${section(5000)}</w:pPr><w:r><w:t>${'x'.repeat(filler)}</w:t></w:r></w:p>`;
        const body = paragraphs(72) + inside(end) + paragraphs(300, 73) + section(9000);
        const { prefixes } = read(bytes(documentOf(body)));
        expect(shape(bodyOf(prefixes[0]!).at(-1)!)).toContain('"5000"');
      }
  });

  test('wait for the last section when the reader is in its properties', () => {
    for (let filler = 0; filler < 300; filler += 7) {
      const columns = '<w:cols w:num="2"><w:col w:w="100"/><w:col w:w="200"/></w:cols>'.repeat(9);
      const body = paragraphs(71) + long(filler);
      const { result, prefixes } = read(bytes(documentOf(body + section(5000, columns))));
      for (const prefix of prefixes)
        expect(shape(bodyOf(prefix).at(-1)!)).toBe(shape(bodyOf(packageOf(result)).at(-1)!));
    }
  });

  test('do not take section properties that stand in a table', () => {
    const table = (rows: number) =>
      `<w:tbl>${`<w:tr><w:tc>${paragraph(0)}${paragraph(1, section(5000))}</w:tc></w:tr>`.repeat(rows)}</w:tbl>`;
    for (let filler = 0; filler < 300; filler += 7) {
      const before = paragraphs(71) + long(filler);
      for (const inside of [table(1), table(9), table(1) + paragraphs(300)]) {
        const file = bytes(documentOf(before + inside + section(9000)));
        for (const prefix of read(file).prefixes)
          expect(shape(bodyOf(prefix).at(-1)!)).toContain('"9000"');
      }
    }
    // The end of the section is far behind the first blocks, and the table is not.
    const far = paragraphs(400) + table(1) + paragraphs(400) + section(9000);
    expect(read(bytes(documentOf(far))).prefixes).toEqual([]);
    const after = paragraphs(400) + paragraph(0, section(5000)) + table(1) + section(9000);
    expect(shape(bodyOf(read(bytes(documentOf(after))).prefixes[0]!).at(-1)!)).toContain('"5000"');
  });

  test('do not take section properties between two nested tables or in a text box', () => {
    const nested = '<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>';
    const marked = paragraph(1, section(5000));
    const cell = `<w:tbl><w:tr><w:tc>${nested}${marked}${nested}<w:p/></w:tc></w:tr></w:tbl>`;
    const box = `<w:p><w:r><w:pict><w:txbxContent>${marked}</w:txbxContent></w:pict></w:r></w:p>`;
    for (const inside of [cell, box]) {
      const far = paragraphs(400) + inside + paragraphs(400) + section(9000);
      expect(read(bytes(documentOf(far))).prefixes).toEqual([]);
      for (let filler = 0; filler < 300; filler += 7) {
        const file = bytes(documentOf(paragraphs(71) + long(filler) + inside + section(9000)));
        for (const prefix of read(file).prefixes)
          expect(shape(bodyOf(prefix).at(-1)!)).toContain('"9000"');
      }
      // The section after them is a section of the body.
      const after = paragraphs(400) + nested + marked + inside + section(9000);
      expect(shape(bodyOf(read(bytes(documentOf(after))).prefixes[0]!).at(-1)!)).toContain(
        '"5000"'
      );
    }
  });

  test('are not handed out when the next section properties stand in a comment', () => {
    const body = paragraphs(400) + `<!-- ${section(5000)} -->` + paragraphs(9) + section(9000);
    expect(read(bytes(documentOf(body))).prefixes).toEqual([]);
  });

  test('take a section with the properties a tracked change replaced', () => {
    const changed = section(
      5000,
      `<w:sectPrChange w:id="1" w:author="Ada">${section(7000)}</w:sectPrChange>`
    );
    const body = paragraphs(400) + changed;
    const { result, prefixes } = read(bytes(documentOf(body)));
    expect(shape(bodyOf(prefixes[0]!).at(-1)!)).toBe(shape(bodyOf(packageOf(result)).at(-1)!));
  });

  test('need no section properties, and keep content that stands before the body', () => {
    const { prefixes } = read(
      bytes(documentOf(paragraphs(400), '<w:background w:color="FF0000"/>'))
    );
    expect(bodyOf(prefixes[0]!)).toHaveLength(72);
    expect(elements(prefixes[0]!.parts.get(MAIN)!.root).map((child) => child.localName)).toEqual([
      'background',
      'body',
    ]);
  });

  test('are not handed out for a short part, or when too few blocks are read', () => {
    expect(read(bytes(documentOf(paragraphs(5)))).prefixes).toEqual([]);
    const long = `<w:p><w:r><w:t>${'word '.repeat(420_000)}</w:t></w:r></w:p>`;
    expect(read(bytes(documentOf(long + paragraphs(400)))).prefixes).toEqual([]);
  });

  test('are not handed out when the next section properties nest in each other', () => {
    const nested = (depth: number): string =>
      `<w:sectPr>${depth > 1 ? nested(depth - 1) : ''}</w:sectPr>`;
    for (const [depth, count] of [
      [2, 1],
      [3, 0],
      [200, 0],
    ] as const)
      expect(read(bytes(documentOf(paragraphs(400) + nested(depth)))).prefixes).toHaveLength(count);
  });

  test('do not change why a malformed document is refused', () => {
    const file = bytes(documentOf(`${paragraphs(400)}<w:p></w:r>`));
    const { result, prefixes } = read(file);
    expect(prefixes).toHaveLength(1);
    expect(result.ok).toBe(false);
    const plain = readOoxmlPackage(file);
    if (result.ok || plain.ok) throw new Error('expected a refusal');
    expect(result.reason).toBe(plain.reason);
  });
});
