/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An edit that gives a removed node's id to a different element in a different place (#2343).
// A simple field (`w:fldSimple`, ECMA-376 Part 1 §17.16.19) rewritten as its complex form, with
// the begin `w:fldChar` (§17.16.18) under the field's old id, was refused by the session and
// taken back on both peers. A run id reused for a new paragraph in a later step of the same
// transaction reached shared state, but the other live peer never showed it.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  replaceChildren,
  withPart,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import {
  BODY,
  W,
  createPeerHarness,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const harness = createPeerHarness('reassigned-node-ids');
afterEach(() => harness.cleanup());

type Element = Extract<OoxmlNode, { children: readonly OoxmlNode[] }>;

const SIMPLE =
  '<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r>' +
  '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>' +
  '<w:p><w:r><w:t>Second</w:t></w:r></w:p><w:sectPr/>';
const COMPLEX =
  '<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  '<w:p><w:r><w:t>Second</w:t></w:r></w:p><w:sectPr/>';

function wml(
  id: string,
  kind: string,
  localName: string,
  children: readonly OoxmlNode[] = [],
  attributes: Record<string, string> = {}
): OoxmlNode {
  return {
    id,
    kind,
    namespaceUri: W,
    localName,
    prefix: 'w',
    namespaceBindings: [],
    attributes: Object.entries(attributes).map(([name, value]) => ({
      kind: 'genericExtension',
      namespaceUri: W,
      localName: name,
      prefix: 'w',
      value,
    })),
    children,
  } as unknown as OoxmlNode;
}

function paragraphs(part: OoxmlPart): Element[] {
  const found: Element[] = [];
  walk(part.root, (node) => {
    if (node.kind === 'paragraph') found.push(node as Element);
  });
  return found;
}

/** Each paragraph as element names and text, so a lost or hidden edit shows. */
function shape(peer: Peer): string {
  const visit = (node: OoxmlNode): string =>
    node.kind === 'textValue'
      ? JSON.stringify(node.value)
      : `${node.localName}(${node.children.map(visit).join(',')})`;
  return paragraphs(harness.packageOf(peer).parts.get('/word/document.xml')!)
    .map(visit)
    .join(' | ');
}

function rebuild(part: OoxmlPart, parentId: string, children: readonly OoxmlNode[]): OoxmlPart {
  const result = replaceChildren(part, parentId, children);
  if (!result.ok) throw new Error('edit refused');
  return result.part;
}

function edit(peer: Peer, change: (part: OoxmlPart) => OoxmlPart): void {
  const result = peer.store.transact(
    BODY,
    (context) =>
      context.applyPackage((pkg) => withPart(pkg, change(pkg.parts.get(pkg.mainDocumentPart)!))),
    { actorId: 'alice', operationId: 'reassign-1', recordsHistory: false }
  );
  if (!result.ok) throw new Error(result.detail ?? result.reason);
}

function settle(...peers: Peer[]): void {
  for (const peer of peers) peer.port.flushPendingJournals();
}

describe('an edit that reuses a removed node id for another element', () => {
  test('a simple field rewritten as a complex field under the field id reaches both peers', async () => {
    const { alice, bob } = await harness.pair(zipDocument(SIMPLE));
    edit(alice, (part) => {
      const paragraph = paragraphs(part)[0]!;
      const [lead, simple] = paragraph.children as [OoxmlNode, Element];
      const complex = [
        wml('x-begin-run', 'run', 'r', [
          wml(simple.id, 'fldChar', 'fldChar', [], { fldCharType: 'begin' }),
        ]),
        wml('x-instr-run', 'run', 'r', [
          wml('x-instr', 'instrText', 'instrText', [
            { id: 'x-instr-text', kind: 'textValue', value: ' PAGE ' } as OoxmlNode,
          ]),
        ]),
        wml('x-sep-run', 'run', 'r', [
          wml('x-sep', 'fldChar', 'fldChar', [], { fldCharType: 'separate' }),
        ]),
        ...simple.children,
        wml('x-end-run', 'run', 'r', [
          wml('x-end', 'fldChar', 'fldChar', [], { fldCharType: 'end' }),
        ]),
      ];
      return rebuild(part, paragraph.id, [lead, ...complex]);
    });
    settle(alice, bob);
    const rewritten =
      'p(r(t("Page ")),r(fldChar()),r(instrText(" PAGE ")),r(fldChar()),r(t("1")),r(fldChar())) | p(r(t("Second")))';
    expect(shape(alice)).toBe(rewritten);
    expect(shape(bob)).toBe(rewritten);
    harness.expectConverged(alice, bob);

    // Both peers keep editing the rewritten paragraph's neighbour.
    const second = harness.paragraphIdAt(bob, 1);
    harness.apply(bob, [{ op: 'insertText', paragraphId: second, offset: 6, text: ' line' }]);
    settle(alice, bob);
    expect(shape(alice)).toContain('"Second line"');
    harness.expectConverged(alice, bob);
  });

  test('a complex field rewritten as a simple field under the begin fldChar id reaches both peers', async () => {
    const { alice, bob } = await harness.pair(zipDocument(COMPLEX));
    edit(alice, (part) => {
      const paragraph = paragraphs(part)[0]!;
      const [lead, begin, , , result] = paragraph.children as Element[];
      const fldChar = begin!.children.find(
        (child) => child.kind !== 'textValue' && child.localName === 'fldChar'
      )!;
      const simple = wml(fldChar.id, 'generic', 'fldSimple', [result!], { instr: ' PAGE ' });
      return rebuild(part, paragraph.id, [lead!, simple]);
    });
    settle(alice, bob);
    const rewritten = 'p(r(t("Page ")),fldSimple(r(t("1")))) | p(r(t("Second")))';
    expect(shape(alice)).toBe(rewritten);
    expect(shape(bob)).toBe(rewritten);
    harness.expectConverged(alice, bob);
  });

  test('a run id reused for a new paragraph later in the same transaction shows on both peers', async () => {
    const { alice, bob } = await harness.pair(zipDocument(COMPLEX));
    edit(alice, (part) => {
      const [first, second] = paragraphs(part);
      const lead = first!.children[0]!;
      const run = second!.children[0] as Element;
      const t = run.children[0] as Element;
      const added = {
        ...second!,
        id: lead.id,
        children: [
          {
            ...run,
            id: 'x-run',
            children: [
              { ...t, id: 'x-t', children: [{ id: 'x-text', kind: 'textValue', value: 'Third' }] },
            ],
          },
        ],
      } as unknown as OoxmlNode;
      const trimmed = rebuild(part, first!.id, first!.children.slice(1));
      const body = (trimmed.root as Element).children[0] as Element;
      return rebuild(trimmed, body.id, [
        ...body.children.slice(0, 2),
        added,
        ...body.children.slice(2),
      ]);
    });
    settle(alice, bob);
    expect(shape(alice)).toContain('p(r(t("Third")))');
    expect(shape(bob)).toBe(shape(alice));
    harness.expectConverged(alice, bob);
    // A participant who joins now reads the same document.
    const carol = await harness.join(alice, 'carol');
    expect(shape(carol)).toBe(shape(alice));
  });
});
