// Where each paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22) of a pasted fragment lands,
// cell paragraphs (`w:tc`, CT_Tc, §17.4.65) of a table (`w:tbl`, CT_Tbl, §17.4.37) included,
// in the fragment's order (`fragment-landing.ts`).

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { paragraphModelTextOf } from '../store/paragraph-model-text.ts';
import { applyTreeOp } from '../store/tree-op-apply.ts';
import { fragmentLanding } from '../store/fragment-landing.ts';
import { findNode } from '../package/ooxml-edit.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

function part(bodyXml: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${bodyXml}</w:body></w:document>`,
    {
      name: '/word/document.xml',
      contentType: 'app/xml',
    }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function bodyBlocks(bodyXml: string): readonly OoxmlNode[] {
  const body = part(bodyXml).root.children.find((child) => child.kind === 'body') as OoxmlElement;
  return body.children;
}

/** Paste `fragment` into the paragraph `Host text` at `offset`; the text at each landing. */
function landings(fragment: string, offset: number, lastMarkCovered = false) {
  const host = part(p('Host text') + p('After'));
  const body = host.root.children.find((child) => child.kind === 'body') as OoxmlElement;
  const op = {
    op: 'insertFragment' as const,
    paragraphId: body.children[0]!.id,
    offset,
    blocks: bodyBlocks(fragment),
    lastMarkCovered,
  };
  const result = applyTreeOp(host, op);
  if (!result.ok) throw new Error(result.reason);
  const landed = fragmentLanding(op, result.part, result.effect);
  return landed?.map(({ paragraphId, offset: at }) => {
    const node = findNode(result.part, paragraphId) as Parameters<typeof paragraphModelTextOf>[0];
    return paragraphModelTextOf(node).slice(at);
  });
}

describe('fragment landing', () => {
  test('one paragraph lands inside the host at the caret', () => {
    expect(landings(p('one'), 5)).toEqual(['onetext']);
  });

  test('edge paragraphs merge into the host, and the table cells land in order', () => {
    const table =
      '<w:tbl><w:tblGrid><w:gridCol w:w="100"/><w:gridCol w:w="100"/></w:tblGrid><w:tr>' +
      `<w:tc>${p('Limit')}</w:tc><w:tc>${p('Limit')}</w:tc></w:tr></w:tbl>`;
    expect(landings(p('Head') + table + p('Last'), 5)).toEqual([
      'Head',
      'Limit',
      'Limit',
      'Lasttext',
    ]);
  });

  test('a covered last mark keeps the last paragraph whole', () => {
    expect(landings(p('one') + p('two'), 0, true)).toEqual(['one', 'two']);
  });
});
