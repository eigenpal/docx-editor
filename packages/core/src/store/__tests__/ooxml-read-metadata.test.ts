import { describe, expect, test } from 'bun:test';
import { OoxmlReadMetadata } from '../package/ooxml-read-metadata.ts';
import {
  canonicalOoxmlFingerprint,
  WML_NAMESPACE_URI,
  readOoxmlPart,
  serializeOoxmlPart,
  type OoxmlAttribute,
  type OoxmlElement,
} from '../package/ooxml-tree.ts';

const metadata = { name: '/word/document.xml', contentType: 'application/xml' };
function parse(xml: string): OoxmlElement {
  const result = readOoxmlPart(xml, metadata);
  if (!result.ok) throw new Error(result.reason);
  return result.part.root;
}
function attributes(value: string): readonly OoxmlAttribute[] {
  return [{ kind: 'genericExtension', namespaceUri: '', localName: 'value', value }];
}

describe('immutable metadata during OOXML reads', () => {
  test('shares repeated metadata but retains distinct node identities and source content', () => {
    const xml = '<root>' + '<item value="same"/>'.repeat(500) + '</root>';
    const root = parse(xml);
    const children = root.children as readonly OoxmlElement[];
    expect(new Set(children.map((node) => node.attributes)).size).toBe(1);
    expect(new Set(children.map((node) => node.namespaceBindings)).size).toBe(1);
    expect(new Set(children.map((node) => node.children)).size).toBe(1);
    expect(new Set(children.map((node) => node.id)).size).toBe(500);
    expect(new Set(children).size).toBe(500);
    expect(Object.isFrozen(children[0]!.attributes)).toBe(true);
    expect(Object.isFrozen(children[0]!.attributes[0])).toBe(true);
    expect(Object.isFrozen(children[0]!.children)).toBe(true);
    const part = { ...metadata, id: `part:${metadata.name}`, root };
    const saved = serializeOoxmlPart(part);
    const reopened = readOoxmlPart(saved, metadata);
    if (!reopened.ok) throw new Error(reopened.reason);
    expect(canonicalOoxmlFingerprint(reopened.part)).toBe(canonicalOoxmlFingerprint(part));
  });

  test('keeps namespace bindings, prefixes, values, and attribute order distinct', () => {
    const root = parse(
      '<root xmlns:a="urn:first" xmlns:b="urn:first">' +
        '<item a:value="one"/><item b:value="one"/>' +
        '<item xmlns:a="urn:second" a:value="one"/>' +
        '<item a:value="two"/><item x="1" y="2"/><item y="2" x="1"/>' +
        '</root>'
    );
    const children = root.children as readonly OoxmlElement[];
    expect(new Set(children.map((node) => node.attributes)).size).toBe(6);
    expect(children[2]!.attributes[0]!.namespaceUri).toBe('urn:second');
    expect(children[2]!.namespaceBindings).toEqual([{ prefix: 'a', namespaceUri: 'urn:second' }]);
    expect(children[5]!.attributes.map((attribute) => attribute.localName)).toEqual(['y', 'x']);
  });

  test('does not confuse delimiter-like values or prototype property names', () => {
    const pool = new OoxmlReadMetadata();
    const values = ['__proto__', 'constructor', 'prototype', 'a","value":"b', '1:a2:bc', '😀'];
    const shared = values.map((value) => pool.shareAttributes(attributes(value)));
    expect(shared.map((items) => items[0]!.value)).toEqual(values);
    expect(new Set(shared).size).toBe(values.length);
  });

  test('freezes distinct revision attributes even when they bypass the shared pool', () => {
    const root = parse(
      `<root xmlns:w="${WML_NAMESPACE_URI}">` +
        '<w:rPrChange w:id="4" w:author="A"/><w:rPrChange w:id="5" w:author="A"/>' +
        '<w:rPrChange w:id="4" w:author="B"/></root>'
    );
    const nodes = root.children as readonly OoxmlElement[];
    expect(nodes.map((n) => n.attributes.map((a) => a.value))).toEqual([
      ['4', 'A'],
      ['5', 'A'],
      ['4', 'B'],
    ]);
    for (const node of nodes) {
      expect(Object.isFrozen(node.attributes)).toBe(true);
      expect(node.attributes.every(Object.isFrozen)).toBe(true);
    }
  });

  test('evicts unique metadata and keeps the cache local to one read', () => {
    const pool = new OoxmlReadMetadata();
    const first = pool.shareAttributes(attributes('first'));
    for (let index = 0; index < 3_000; index++) {
      pool.shareAttributes(attributes(String(index)));
    }
    expect(pool.shareAttributes(attributes('first'))).not.toBe(first);
    const recent = pool.shareAttributes(attributes('recent'));
    expect(pool.shareAttributes(attributes('recent'))).toBe(recent);
    expect(new OoxmlReadMetadata().shareAttributes(attributes('recent'))).not.toBe(recent);
  });

  test('bounds retained key bytes, including a single oversized value', () => {
    const pool = new OoxmlReadMetadata();
    const first = pool.shareAttributes(attributes('first'));
    const value = 'x'.repeat(64 * 1024);
    for (let index = 0; index < 16; index++) {
      pool.shareAttributes(attributes(value + index));
    }
    expect(pool.shareAttributes(attributes('first'))).not.toBe(first);
    const oversized = attributes('x'.repeat(1024 * 1024));
    expect(pool.shareAttributes(oversized)).toBe(oversized);
    expect(pool.shareAttributes(attributes(oversized[0]!.value))).not.toBe(oversized);
  });
});

test('identical start tags read their own children, parent kind, bindings, and XML space', () => {
  const xml =
    `<root xmlns:w="${WML_NAMESPACE_URI}" xmlns:x="urn:one">` +
    '<w:p><w:r><w:t>A</w:t><w:t>B</w:t></w:r><w:t>C</w:t></w:p>' +
    '<box><x:item x:attr="x"/></box><box xmlns:x="urn:two"><x:item x:attr="x"/></box>' +
    '<box><x:item x:attr="x"/></box>' +
    '<box xml:space="preserve"><item> <inner/> </item></box>' +
    '<box><item> <inner/> </item></box></root>';
  const root = parse(xml);
  const [p, first, second, third, preserved, ordinary] = root.children as readonly OoxmlElement[];
  const run = p!.children[0] as OoxmlElement;
  expect(run.children.map((n) => n.kind)).toEqual(['text', 'text']);
  expect(p!.children[1]!.kind).toBe('generic');
  expect(run.children.map((n) => (n as OoxmlElement).children[0])).toMatchObject([
    { value: 'A' },
    { value: 'B' },
  ]);
  const item = (box: OoxmlElement) => box.children[0] as OoxmlElement;
  for (const [box, uri] of [
    [first!, 'urn:one'],
    [second!, 'urn:two'],
    [third!, 'urn:one'],
  ] as const) {
    expect(item(box).namespaceUri).toBe(uri);
    expect(item(box).attributes[0]!.namespaceUri).toBe(uri);
  }
  expect(item(preserved!).children).toHaveLength(3);
  expect(item(ordinary!).children).toHaveLength(1);
});

test('a successful prefix lookup cannot authorize a later unbound prefix', () => {
  const part = readOoxmlPart(
    '<root><group xmlns:x="urn:a"><x:n/></group><group><x:n/></group></root>',
    metadata
  );
  expect(part).toMatchObject({ ok: false, reason: 'undeclared-prefix' });
});
