// Reads of long generated parts. The one-pass reader and the canonical tree must give exactly
// what the bounded reader gives, freeze every node, and keep every refusal and limit.
//
// The parts repeat tracked paragraphs and table cells: w:p (CT_P, ECMA-376 Part 1 §17.3.1.22),
// w:r (CT_R, §17.3.2.25), w:ins and w:del (CT_RunTrackChange, §§17.13.5.18, 17.13.5.14),
// w:delText (CT_Text, §17.3.3.7), w:tr (CT_Row, §17.4.78) and w:tc (CT_Tc, §17.4.65).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { fastReadXml } from '../package/xml-fast-read.ts';
import { readXml, readXmlBounded, type XmlNode } from '../package/xml-reader.ts';
import { readOoxmlPart, type OoxmlNode } from '../package/ooxml-tree.ts';
import { readOoxmlPartSteps, setSteppedPartReadForTest } from '../package/ooxml-part-steps.ts';
import { canonicalOoxmlFingerprint } from '../package/ooxml-serialize.ts';

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
const metadata = { name: '/word/document.xml', contentType: 'application/xml' } as const;
/** A comment after the root sends the same part to the bounded reader. */
const BOUNDED = '<!-- bounded -->';

function documentXml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<w:document ${NS}><w:body>${body}<w:sectPr/></w:body></w:document>`;
}

function hex(value: number): string {
  return value.toString(16).padStart(8, '0').toUpperCase();
}

function trackedParagraphs(count: number): string {
  let body = '';
  for (let i = 0; i < count; i += 1) {
    body +=
      `<w:p w14:paraId="${hex(i)}" w14:textId="77777777" w:rsidR="00A1B2C3">` +
      '<w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr>' +
      `<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">Clause ${i} &amp; terms, </w:t></w:r>` +
      `<w:ins w:id="${2 * i}" w:author="A" w:date="2024-01-01T00:00:00Z"><w:r><w:rPr><w:b/></w:rPr>` +
      `<w:t xml:space="preserve">added ${i}\r\n</w:t></w:r></w:ins>` +
      `<w:del w:id="${2 * i + 1}" w:author="A" w:date="2024-01-01T00:00:00Z"><w:r>` +
      `<w:delText>removed &#x41;${i}</w:delText></w:r></w:del>` +
      // A paragraph nested in a run is repaired by the canonical read.
      (i % 7 === 0 ? '<w:r><w:p><w:r><w:t>nested</w:t></w:r></w:p></w:r>' : '') +
      '<w:r><w:t>tail</w:t></w:r></w:p>';
  }
  return documentXml(body);
}

function tableRows(rows: number, cols: number): string {
  let body = `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="900"/>'.repeat(cols)}</w:tblGrid>`;
  for (let r = 0; r < rows; r += 1) {
    body += '<w:tr><w:trPr><w:trHeight w:val="300"/></w:trPr>';
    for (let c = 0; c < cols; c += 1)
      body +=
        '<w:tc><w:tcPr><w:tcW w:w="900" w:type="dxa"/></w:tcPr>' +
        `<w:p w14:paraId="${hex(r * cols + c)}"><w:r><w:t>R${r}C${c}</w:t></w:r></w:p></w:tc>`;
    body += '</w:tr>';
  }
  return documentXml(`${body}</w:tbl><w:p/>`);
}

/** The tree with attribute order spelled out, so an order change is a difference. */
function shape(nodes: readonly XmlNode[]): unknown {
  return nodes.map((node) =>
    node.type === 'text'
      ? ['text', node.value]
      : [node.name, Object.entries(node.attributes), shape(node.children)]
  );
}

function elementCount(xml: string): number {
  return (xml.match(/<[^/?!]/g) ?? []).length;
}

/** Every node, list and attribute of a canonical tree is frozen. */
function expectDeepFrozen(node: OoxmlNode): number {
  expect(Object.isFrozen(node)).toBe(true);
  if (node.kind === 'textValue') return 1;
  expect(Object.isFrozen(node.children)).toBe(true);
  expect(Object.isFrozen(node.attributes)).toBe(true);
  expect(Object.isFrozen(node.namespaceBindings)).toBe(true);
  for (const attribute of node.attributes) expect(Object.isFrozen(attribute)).toBe(true);
  for (const binding of node.namespaceBindings) expect(Object.isFrozen(binding)).toBe(true);
  let count = 1;
  for (const child of node.children) count += expectDeepFrozen(child);
  return count;
}

const parts = {
  tracked: trackedParagraphs(300),
  table: tableRows(60, 12),
};

describe('one-pass read of generated parts', () => {
  for (const [name, xml] of Object.entries(parts)) {
    test(`${name}: the same tree as the bounded reader`, () => {
      const fast = fastReadXml(xml, 1_000_000);
      expect(fast).not.toBeNull();
      const bounded = readXmlBounded(xml);
      expect(bounded.ok).toBe(true);
      if (bounded.ok) expect(shape(fast!)).toEqual(shape(bounded.nodes));
    });
  }

  test('attribute records stay shared and frozen after the record memory clears', () => {
    // More distinct start tags than the memory holds, then the same tag twice.
    let body = '';
    for (let i = 0; i < 5000; i += 1) body += `<w:p w14:paraId="${hex(i)}"/>`;
    body += '<w:jc w:val="left"/><w:jc w:val="left"/><w:jc w:val="left" />';
    const xml = documentXml(body);
    const fast = fastReadXml(xml, 1_000_000)!;
    const bounded = readXmlBounded(xml);
    expect(bounded.ok && shape(fast)).toEqual(bounded.ok && shape(bounded.nodes));
    const root = fast[0] as Extract<XmlNode, { type: 'element' }>;
    const items = (root.children[0] as Extract<XmlNode, { type: 'element' }>).children;
    const [first, second, spaced] = items.slice(5000, 5003) as Extract<
      XmlNode,
      { type: 'element' }
    >[];
    expect(second!.attributes).toBe(first!.attributes);
    expect(spaced!.attributes).not.toBe(first!.attributes);
    expect(Object.isFrozen(first!.attributes)).toBe(true);
    expect(Object.getPrototypeOf(first!.attributes)).toBeNull();
  });
});

describe('canonical read of generated parts', () => {
  let restore: () => void = () => {};
  beforeAll(() => {
    restore = setSteppedPartReadForTest(0, 4096);
  });
  afterAll(() => restore());

  for (const [name, xml] of Object.entries(parts)) {
    test(`${name}: the same canonical tree through either reader, frozen throughout`, () => {
      expect(fastReadXml(xml + BOUNDED, 1_000_000)).toBeNull();
      const fast = readOoxmlPart(xml, metadata);
      const bounded = readOoxmlPart(xml + BOUNDED, metadata);
      expect(fast.ok && bounded.ok).toBe(true);
      if (!fast.ok || !bounded.ok) return;
      expect(canonicalOoxmlFingerprint(fast.part)).toBe(canonicalOoxmlFingerprint(bounded.part));
      expect(fast.part).toEqual(bounded.part);
      expect(expectDeepFrozen(fast.part.root)).toBeGreaterThan(1000);
      expectDeepFrozen(bounded.part.root);

      const reader = readOoxmlPartSteps(xml, metadata);
      let next = reader.next();
      while (!next.done) next = reader.next();
      expect(next.value).toEqual(fast);
      if (next.value.ok) expectDeepFrozen(next.value.part.root);
    });
  }
});

describe('refusals and limits on generated parts', () => {
  const xml = trackedParagraphs(40);
  const elements = elementCount(xml);

  test('the element budget holds at its exact edge', () => {
    expect(readXml(xml, { maxBytes: 1 << 20, maxElements: elements }).ok).toBe(true);
    expect(readXml(xml, { maxBytes: 1 << 20, maxElements: elements - 1 })).toEqual({
      ok: false,
      reason: 'too-many-elements',
    });
  });

  test('the byte budget holds', () => {
    expect(readXml(xml, { maxBytes: xml.length - 1 })).toEqual({ ok: false, reason: 'too-large' });
    expect(readOoxmlPart(xml, metadata, { maxBytes: xml.length - 1 })).toEqual({
      ok: false,
      reason: 'too-large',
    });
  });

  const hostile: Record<string, [string, string]> = {
    'a custom entity reference': [xml.replace('tail', '&lol;'), 'entity-forbidden'],
    'a document type declaration': [
      xml.replace('\r\n<w:document', '\r\n<!DOCTYPE w:document><w:document'),
      'dtd-forbidden',
    ],
    'an entity declaration': [
      xml.replace('<w:body>', '<w:body><!ENTITY x "y">'),
      'entity-forbidden',
    ],
    'deep nesting': [xml.replace('tail', '<w:x>'.repeat(300) + '</w:x>'.repeat(300)), 'too-deep'],
    'a mismatched end tag': [xml.replace('</w:body>', '</w:bodx>'), 'parse-error'],
    'an unclosed attribute value': [xml.replace('w:val="both"', 'w:val="both'), 'parse-error'],
  };
  for (const [name, [input, reason]] of Object.entries(hostile)) {
    test(`${name} is refused as ${reason}`, () => {
      expect(fastReadXml(input, 1_000_000)).toBeNull();
      expect(readXml(input)).toEqual({ ok: false, reason } as never);
      expect(readOoxmlPart(input, metadata)).toEqual({ ok: false, reason } as never);
    });
  }
});
