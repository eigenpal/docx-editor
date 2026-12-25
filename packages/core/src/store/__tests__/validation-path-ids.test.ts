import { expect, test } from 'bun:test';
import { cachedUniqueNode, findNode, parentNodeOf } from '../package/ooxml-edit.ts';
import {
  hasParsedPaths,
  readOmitsElements,
  readWithoutDirtyFields,
} from '../package/ooxml-read-metadata.ts';
import { normalizeParagraphIdentity } from '../package/para-id.ts';
import { readOoxmlPartSteps, setSteppedPartReadForTest } from '../package/ooxml-part-steps.ts';
import {
  readOoxmlPart,
  validateOoxmlPart,
  validateOoxmlPartDelta,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';

function read(xml: string): OoxmlPart {
  const part = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!part.ok) throw Error(part.reason);
  return part.part;
}

const original = read(`<root>${'<a><b>text</b></a>'.repeat(103)}</root>`);
function setId(part: OoxmlPart, index: number, id: string): OoxmlPart {
  const children = [...part.root.children];
  children[index] = { ...children[index]!, id };
  return { ...part, root: { ...part.root, children } as OoxmlElement };
}

test('the last id can duplicate an early node or a nested text node', () => {
  expect(validateOoxmlPart(original)).toEqual({ ok: true });
  const first = original.root.children[0] as OoxmlElement;
  const text = (first.children[0] as OoxmlElement).children[0]!;
  for (const node of [original.root, first, text]) {
    expect(validateOoxmlPart(setId(original, 102, node.id))).toEqual({
      ok: false,
      issues: [{ code: 'duplicate-id', nodeId: node.id, path: 'root.children[102]' }],
    });
  }
});

test('the index cannot prove uniqueness if a leaf id repeats in this or another parent', () => {
  const part = read('<root><a><leaf/></a><b/></root>');
  const first = part.root.children[0] as OoxmlElement;
  const leaf = first.children[0]!;
  const duplicate = { ...part.root.children[1]!, id: leaf.id };
  for (const children of [[first, duplicate], [{ ...first, children: [leaf, duplicate] }]]) {
    const changed = { ...part, root: { ...part.root, children } as OoxmlElement };
    expect(findNode(changed, leaf.id)).toBe(leaf);
    expect(parentNodeOf(changed, leaf.id)).toBe(children[0]!);
    expect(cachedUniqueNode(changed.root, first.id)).toBeUndefined();
    expect(validateOoxmlPart(changed).ok).toBe(false);
  }
});

test('arbitrary unique ids stay valid, and delta validation checks both changed branches', () => {
  const edited = setId(original, 100, 'different');
  expect(validateOoxmlPart(edited)).toEqual({ ok: true });
  const repeated = setId(edited, 102, 'different');
  expect(validateOoxmlPartDelta(original, repeated)).toEqual({
    ok: false,
    issues: [{ code: 'duplicate-id', nodeId: 'different', path: 'root.children[102]' }],
  });
});

test('a tree with path ids still checks element names and bindings', () => {
  const part = read(`<w:p xmlns:w="${WML_NAMESPACE_URI}"><w:r><w:t>abc</w:t></w:r></w:p>`);
  const root = { ...part.root, localName: 'bad name', namespaceBindings: [] };
  const result = validateOoxmlPart({ ...part, root } as OoxmlPart);
  if (result.ok) throw Error('Expected invalid root');
  expect(result.issues.map((issue) => issue.code)).toEqual([
    'invalid-name',
    'invalid-qname',
    'known-node-invariant',
    'invalid-qname',
    'invalid-qname',
  ]);
});

test('the validator refuses repeated or late paragraph and run properties', () => {
  for (const [owner, props, other] of [
    ['p', 'pPr', 'r'],
    ['r', 'rPr', 't'],
  ] as const) {
    const part = read(
      `<w:${owner} xmlns:w="${WML_NAMESPACE_URI}"><w:${props}/><w:${other}/></w:${owner}>`
    );
    const [properties, content] = part.root.children;
    for (const children of [
      [content, properties],
      [properties, { ...properties, id: 'duplicate-properties' }],
    ]) {
      const result = validateOoxmlPart({ ...part, root: { ...part.root, children } } as OoxmlPart);
      expect(result).toEqual({
        ok: false,
        issues: [{ code: 'known-node-invariant', nodeId: part.root.id, path: 'root' }],
      });
    }
  }
});

test('a drawing that becomes generic still names each parent by its original path', () => {
  const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const part = read(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:a="${drawing}">` +
      '<w:body><w:p><w:r><w:drawing><a:graphic><a:graphicData uri="urn:other">' +
      '<a:payload/></a:graphicData></a:graphic></w:drawing></w:r></w:p></w:body></w:document>'
  );
  expect(hasParsedPaths(part.root)).toBe(true);
  const id = part.root.id + '.0.0.0.0.0.0';
  expect(findNode(part, id)).toMatchObject({ kind: 'generic', localName: 'graphicData' });
  expect(parentNodeOf(part, id + '.0')?.id).toBe(id);
  expect(validateOoxmlPart(part)).toEqual({ ok: true });
});

test('both readers preserve path ids through attribute normalization but not structural repairs', () => {
  const restore = setSteppedPartReadForTest(0, 300);
  try {
    for (const repaired of [false, true]) {
      const strip = repaired ? '<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>' : '';
      const xml =
        `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>` +
        '<w:p><w:r><w:t>test</w:t></w:r></w:p>'.repeat(200) +
        strip +
        '</w:body></w:document>';
      const steps = readOoxmlPartSteps(xml, {
        name: '/word/document.xml',
        contentType: 'application/xml',
      });
      let next = steps.next();
      while (!next.done) next = steps.next();
      if (!next.value.ok) throw Error(next.value.reason);
      for (const part of [read(xml), next.value.part]) {
        expect(hasParsedPaths(part.root)).toBe(!repaired);
        const normalized = normalizeParagraphIdentity(part);
        expect(hasParsedPaths(normalized.root)).toBe(!repaired);
        expect(hasParsedPaths({ ...normalized.root })).toBe(false);
        for (const root of [part.root, normalized.root]) {
          expect(readOmitsElements(root, ['drawing', 'ins'])).toBe(!repaired);
          expect(readOmitsElements(root, ['drawing', 't'])).toBe(false);
          expect(readOmitsElements({ ...root }, ['drawing'])).toBe(false);
        }
        const body = normalized.root.children.find((n) => n.kind === 'body')!;
        const last = body.children.at(-1)!;
        expect(last.kind).toBe('paragraph');
        expect(findNode(normalized, last.id)).toBe(last);
        expect(parentNodeOf(normalized, last.id)).toBe(body);
        expect(validateOoxmlPart(normalized)).toEqual({ ok: true });
      }
    }
  } finally {
    restore();
  }
});

test('field update flags survive paragraph normalization and never follow a copied root', () => {
  for (const flag of ['', ' w:dirty="1"', ' dirty="false"']) {
    const part = read(
      `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body><w:p>` +
        `<w:fldSimple w:instr="REF target" w:id="1"${flag}/></w:p></w:body></w:document>`
    );
    const normalized = normalizeParagraphIdentity(part);
    expect(readWithoutDirtyFields(part.root)).toBe(!flag);
    expect(readWithoutDirtyFields(normalized.root)).toBe(!flag);
    expect(readWithoutDirtyFields({ ...normalized.root })).toBe(false);
  }
});

test('unknown namespaces and excessive vocabularies cannot prove absence', () => {
  const foreign = read('<root xmlns:x="urn:foreign"><x:ins/></root>');
  expect(readOmitsElements(foreign.root, ['ins'])).toBe(false);
  expect(readOmitsElements(foreign.root, ['del'])).toBe(true);
  const full = Array.from({ length: 255 }, (_, i) => `<n${i}/>`).join('');
  expect(readOmitsElements(read(`<root>${full}<n0 value="again"/></root>`).root, ['ins'])).toBe(
    true
  );
  for (const tags of [
    Array.from({ length: 257 }, (_, i) => `<n${i}/>`).join(''),
    `<${'x'.repeat(129)}/>`,
  ]) {
    const part = read(`<root>${tags}<drawing/></root>`);
    expect(readOmitsElements(part.root, ['drawing'])).toBe(false);
    expect(readOmitsElements(part.root, ['del'])).toBe(false);
  }
});
