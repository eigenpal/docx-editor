/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Adjacent paragraphs whose outer borders match share one box when their `w:bar` differs
// (`w:pBdr`, CT_PBdr, ECMA-376 Part 1 §17.3.1.24; CT_Border, §17.3.1.4). A bar edit keeps every
// paragraph in place, and a bottom border edit splits the box. Both peers agree through
// concurrent edits, undo, redo, and a reopen of the saved file, in the body and in a table cell.
import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { ParagraphFragmentRecord } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('bar-border-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const open: Editor[] = [];
afterEach(() => {
  for (const editor of open.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

type EdgeName = 'left' | 'bottom' | 'right' | 'between' | 'bar';
const edge = (name: EdgeName, space: number, sz = 4) => ({
  edge: name,
  attributes: { val: 'single', color: 'auto', sz: String(sz), space: String(space) },
});
type Edge = ReturnType<typeof edge>;
const LEFT = edge('left', 4);
const RIGHT = edge('right', 4);
const BETWEEN = edge('between', 1);
const BOX = [LEFT, edge('bottom', 5), RIGHT, BETWEEN];
const BAR = edge('bar', 0, 8);

const xml = ({ edge: name, attributes }: Edge) =>
  `<w:${name} w:val="${attributes.val}" w:sz="${attributes.sz}" w:space="${attributes.space}" w:color="auto"/>`;
const line = (text: string) =>
  `<w:p><w:pPr><w:pBdr>${BOX.map(xml).join('')}</w:pBdr>` +
  `<w:spacing w:before="0" w:after="0" w:line="200" w:lineRule="exact"/></w:pPr>` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;
const inCell = (content: string) =>
  `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/>` +
  `</w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${content}</w:tc>` +
  `</w:tr></w:tbl><w:p/>`;

const fragmentsOf = (editor: Editor): ParagraphFragmentRecord[] =>
  editor
    .surface!.layout()
    .pages[0]!.fragments.flatMap((fragment) =>
      fragment.kind === 'table'
        ? fragment.rows.flatMap((row) => row.cells.flatMap((cell) => cell.blocks))
        : [fragment]
    )
    .filter((fragment): fragment is ParagraphFragmentRecord => fragment.kind === 'paragraph')
    .slice(0, 3);
type Shape = [string, number, string][];
/** Each paragraph as its text, its first line top from the first paragraph, and its rules. */
function shapeOf(editor: Editor): Shape {
  const all = fragmentsOf(editor);
  const origin = all[0]!.lines[0]!.box.y;
  return all.map((fragment) => [
    fragment.lines.flatMap((l) => l.spans.map((span) => span.text)).join(''),
    Math.round((fragment.lines[0]!.box.y - origin) * 1000) / 1000,
    (fragment.borders ?? [])
      .map(({ side }) => side)
      .filter((side) => side !== 'left' && side !== 'right')
      .join(),
  ]);
}

function setBorders(editor: Editor, index: number, edges: readonly Edge[]): void {
  const { paragraphId } = fragmentsOf(editor)[index]!;
  const result = editor.surface!.session.applyTreeOps([
    { op: 'setParagraphBorders', paragraphId, edges },
  ]);
  expect(result.committed).toBe(true);
}

function typeAt(editor: Editor, index: number, offset: number, text: string): void {
  const { paragraphId } = fragmentsOf(editor)[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
  editor.surface!.type(text);
}

async function pair(wrap: (content: string) => string) {
  const peers = await harness.pair(zipDocument(wrap(line('One') + line('Two') + line('Three'))));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    open.push(editor);
    return editor;
  }) as [Editor, Editor];
  /** Check that both peers and the reopened file place the paragraphs as expected. */
  const expectBoth = (expected: Shape) => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: alice.surface!.session.save(),
    });
    try {
      for (const editor of [alice, bob, reopened]) expect(shapeOf(editor)).toEqual(expected);
    } finally {
      reopened.destroy();
    }
  };
  return { alice, bob, peers, expectBoth };
}

for (const [lane, wrap] of Object.entries({ body: (content: string) => content, cell: inCell }))
  describe(`paragraphs in the ${lane}`, () => {
    test('a bar edit keeps the box while a peer types in the next paragraph', async () => {
      const { alice, bob, peers, expectBoth } = await pair(wrap);
      const start: Shape = [
        ['One', 0, ''],
        ['Two', 12.5, 'between'],
        ['Three', 25, 'between,bottom'],
      ];
      expectBoth(start);
      peers.pause();
      setBorders(alice, 1, [...BOX, BAR]);
      typeAt(bob, 2, 5, '!');
      peers.resume();
      const edited: Shape = [
        ['One', 0, ''],
        ['Two', 12.5, 'between,bar'],
        ['Three!', 25, 'between,bottom'],
      ];
      expectBoth(edited);
      alice.surface!.undo();
      expectBoth([start[0]!, start[1]!, edited[2]!]);
      alice.surface!.redo();
      expectBoth(edited);
    });

    test('one peer adds a bar while the other changes a bottom border', async () => {
      const { alice, bob, peers, expectBoth } = await pair(wrap);
      peers.pause();
      setBorders(alice, 0, [...BOX, BAR]);
      setBorders(bob, 2, [LEFT, edge('bottom', 3), RIGHT, BETWEEN]);
      peers.resume();
      const edited: Shape = [
        ['One', 0, 'bar'],
        ['Two', 12.5, 'between,bottom'],
        ['Three', 28, 'bottom'],
      ];
      expectBoth(edited);
      bob.surface!.undo();
      expectBoth([edited[0]!, ['Two', 12.5, 'between'], ['Three', 25, 'between,bottom']]);
      bob.surface!.redo();
      expectBoth(edited);
    });
  });
