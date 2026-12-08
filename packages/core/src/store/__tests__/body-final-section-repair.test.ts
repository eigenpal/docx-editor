// A body holds one final `w:sectPr`, as its last child: ECMA-376 Part 1 §17.6.17 (`sectPr`,
// `CT_SectPr`) and `CT_Body`. Two collaborators who each add the body's `w:sectPr` at once leave
// a tree with two, and a block one of them adds at the end can land after the other's. The
// reader and the serializer keep the first `w:sectPr`, which the editor reads, after the rest
// of the body (#2573).

import { describe, expect, test } from 'bun:test';
import { bodyWithOneFinalSection } from '../package/ooxml-body-section-repair.ts';
import { canonicalOoxmlFingerprint } from '../package/ooxml-serialize.ts';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function read(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const bodyOf = (part: OoxmlPart): OoxmlElement => {
  const body = part.root.children.find(
    (child): child is OoxmlElement => child.kind !== 'textValue' && child.localName === 'body'
  );
  if (!body) throw new Error('no body');
  return body;
};

/** Each body child as `name`, or `sectPr:width` with its page width (`w:pgSz/@w:w`). */
const shape = (body: OoxmlElement): string[] =>
  body.children.flatMap((child: OoxmlNode) => {
    if (child.kind === 'textValue') return [];
    const first = child.children.find((inner) => inner.kind !== 'textValue');
    const value =
      first && first.kind !== 'textValue'
        ? first.attributes.find((attribute) => attribute.localName === 'w')?.value
        : undefined;
    return [value === undefined ? child.localName : `${child.localName}:${value}`];
  });

const A = '<w:sectPr><w:pgSz w:w="15840" w:h="12240"/></w:sectPr>';
const B = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>';
const P = '<w:p><w:r><w:t>text</w:t></w:r></w:p>';

/** `part` saved and reopened has the fingerprint it opened with. */
function expectStable(part: OoxmlPart): void {
  expect(canonicalOoxmlFingerprint(read(serializedBody(part)))).toBe(
    canonicalOoxmlFingerprint(part)
  );
}

/** The saved body's inner XML. */
function serializedBody(part: OoxmlPart): string {
  return /<w:body>([\s\S]*)<\/w:body>/.exec(serializeOoxmlPart(part))![1]!;
}

describe('the final section properties of a body', () => {
  test('a body with two w:sectPr opens with the first, last', () => {
    const part = read(`${P}${A}${B}`);
    expect(shape(bodyOf(part))).toEqual(['p', 'sectPr:15840']);
    expectStable(part);
  });

  test('a w:sectPr before a block opens after it', () => {
    const part = read(`${P}${A}${P}${B}`);
    expect(shape(bodyOf(part))).toEqual(['p', 'p', 'sectPr:15840']);
    expectStable(part);
  });

  test('a body that ends with its one w:sectPr opens unchanged', () => {
    const children = bodyOf(read(`${P}${A}`)).children;
    expect(bodyWithOneFinalSection(children)).toBe(children);
    const none = bodyOf(read(P)).children;
    expect(bodyWithOneFinalSection(none)).toBe(none);
  });

  test('a save of a tree that holds two writes the first, last', () => {
    // A merged collaboration tree is not read from XML, so it keeps both copies until a save.
    const part = read(`${P}${A}`);
    const body = bodyOf(part);
    const [paragraph, first] = body.children;
    const second = bodyOf(read(`${P}${B}`)).children[1]!;
    const merged: OoxmlPart = {
      ...part,
      root: {
        ...part.root,
        children: [{ ...body, children: [paragraph!, first!, paragraph!, second] }],
      } as OoxmlElement,
    };
    const saved = serializedBody(merged);
    expect(saved.match(/<w:sectPr\b/g)).toHaveLength(1);
    expect(saved).toMatch(/<w:sectPr><w:pgSz w:h="12240" w:w="15840"\/><\/w:sectPr>$/);
    expect(shape(bodyOf(read(saved)))).toEqual(['p', 'p', 'sectPr:15840']);
  });
});
