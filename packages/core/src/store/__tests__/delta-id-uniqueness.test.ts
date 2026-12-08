// `duplicateIdAgainstPrevious` over a part that replaces every node of its predecessor, as the
// room's document does when an editor joins a collaboration room. With no unchanged subtree,
// the walk over the changed nodes alone must still find a duplicate id.

import { describe, expect, test } from 'bun:test';
import { duplicateIdAgainstPrevious } from '../package/delta-id-uniqueness.ts';
import {
  readOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';

const XML = `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body><w:p><w:r><w:t>a</w:t></w:r></w:p><w:p><w:r><w:t>b</w:t></w:r></w:p></w:body></w:document>`;

function read(): OoxmlPart {
  const result = readOoxmlPart(XML, {
    name: '/word/document.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** A deep copy: every node a new object under the same id. */
function copy(node: OoxmlNode): OoxmlNode {
  if (node.kind === 'textValue') return { ...node };
  return { ...node, children: node.children.map(copy) } as OoxmlNode;
}

describe('a part that shares no node with its predecessor', () => {
  test('passes when its ids are unique', () => {
    const previous = read();
    const next = { ...previous, root: copy(previous.root) } as OoxmlPart;
    expect(duplicateIdAgainstPrevious(previous, next)).toBeNull();
  });

  test('reports an id that two of its new nodes hold', () => {
    const previous = read();
    const root = copy(previous.root) as Extract<OoxmlNode, { children: unknown }>;
    const body = root.children[0] as Extract<OoxmlNode, { children: unknown }>;
    const doubled = { ...body, children: [...body.children, copy(body.children[0]!)] };
    const next = { ...previous, root: { ...root, children: [doubled] } } as OoxmlPart;
    expect(duplicateIdAgainstPrevious(previous, next)).not.toBeNull();
  });
});

// Changed nodes share previous ancestors, and the check answers each ancestor once. These pin
// that an answer kept for one walk never hides an unchanged holder that another walk reaches.
describe('a part that keeps some subtrees of its predecessor', () => {
  const XML3 = `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body><w:p><w:r><w:t>a</w:t></w:r><w:r><w:t>b</w:t></w:r></w:p><w:p><w:r><w:t>c</w:t></w:r></w:p></w:body></w:document>`;

  function read3(): OoxmlPart {
    const result = readOoxmlPart(XML3, {
      name: '/word/document.xml',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    });
    if (!result.ok) throw new Error(result.reason);
    return result.part;
  }

  type Element = Extract<OoxmlNode, { children: unknown }>;

  /** `previous` with the first paragraph's runs copied and the second paragraph kept. */
  function withFirstParagraph(previous: OoxmlPart, runs: (first: Element) => OoxmlNode[]) {
    const root = previous.root as Element;
    const body = root.children[0] as Element;
    const first = body.children[0] as Element;
    const kept = body.children[1]!;
    const changed = { ...first, children: runs(first) };
    const nextBody = { ...body, children: [changed, kept] };
    return { ...previous, root: { ...root, children: [nextBody] } } as OoxmlPart;
  }

  test('passes when every changed run keeps its own id', () => {
    const previous = read3();
    const next = withFirstParagraph(previous, (first) => first.children.map(copy));
    expect(duplicateIdAgainstPrevious(previous, next)).toBeNull();
  });

  test('reports a changed run that takes an id the kept paragraph still holds', () => {
    const previous = read3();
    const body = (previous.root as Element).children[0] as Element;
    const keptRun = (body.children[1] as Element).children[0]!;
    // The first run walks the shared ancestors first and finds no unchanged holder. The
    // second names a node inside the kept paragraph, so its walk must still find one.
    const next = withFirstParagraph(previous, (first) => [
      copy(first.children[0]!),
      { ...copy(first.children[1]!), id: keptRun.id } as OoxmlNode,
    ]);
    expect(duplicateIdAgainstPrevious(previous, next)).toBe(keptRun.id);
  });
});
