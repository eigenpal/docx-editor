/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Adjacent paragraphs whose outer borders match share one box when their `w:between` differs
// (`w:pBdr`, CT_PBdr, ECMA-376 Part 1 §17.3.1.24; CT_Border, §17.3.1.5). An edit of that border
// moves the neighbor too. Both peers place the paragraphs at the same points through concurrent
// edits, a concurrent delete, undo, redo, and a reopen of the saved file.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { ParagraphFragmentRecord } from '@docx-editor.dev/core/layout';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('between-border-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
type Runtime = ReturnType<typeof DocxEditor.createBrowser>;
const open: { editor: Editor; runtime: Runtime }[] = [];
afterEach(() => {
  for (const { editor, runtime } of open.splice(0)) {
    runtime.dispose();
    editor.destroy();
  }
  document.body.replaceChildren();
  harness.cleanup();
});

const edge = (side: string, space: number) =>
  `<w:${side} w:val="single" w:sz="4" w:space="${space}" w:color="auto"/>`;
const box = (between: string) =>
  `<w:pBdr>${edge('left', 4)}${edge('bottom', 5)}${edge('right', 4)}${between}</w:pBdr>`;
const line = (text: string, between = '') =>
  `<w:p><w:pPr>${box(between)}<w:spacing w:before="0" w:after="0" w:line="200" w:lineRule="exact"/>` +
  `</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

const fragmentsOf = (editor: Editor) =>
  editor
    .surface!.layout()
    .pages[0]!.fragments.filter(
      (fragment): fragment is ParagraphFragmentRecord => fragment.kind === 'paragraph'
    );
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
      .filter((side) => side === 'between' || side === 'bottom')
      .join(),
  ]);
}

async function pair() {
  const between = edge('between', 1);
  const peers = await harness.pair(
    zipDocument(line('One', between) + line('Two', between) + line('Three', between))
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer, index) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    const runtime = DocxEditor.createBrowser(editor, { author: index === 0 ? 'Alice' : 'Bob' });
    const created = { editor, runtime };
    open.push(created);
    return created;
  }) as [(typeof open)[number], (typeof open)[number]];
  /** Check that both peers and the reopened file place the paragraphs as expected. */
  const expectBoth = (expected: Shape) => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.editor.surface!.session.currentPackage();
    const right = bob.editor.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: alice.editor.surface!.session.save(),
    });
    try {
      for (const editor of [alice.editor, bob.editor, reopened])
        expect(shapeOf(editor)).toEqual(expected);
    } finally {
      reopened.destroy();
    }
  };
  return { alice, bob, peers, expectBoth };
}

/** Remove the inside edge of one paragraph through its borders collection. */
async function removeBetween({ runtime }: { runtime: Runtime }, index: number): Promise<void> {
  await runtime.run(async (context) => {
    const { paragraphs } = context.document.body;
    paragraphs.load('items');
    await context.sync();
    const { borders } = paragraphs.items[index]!;
    borders.load('items');
    await context.sync();
    borders.items[4]!.lineStyle = 'None';
    await context.sync();
  });
}

function select(editor: Editor, index: number, from: number, to: number): void {
  const { paragraphId } = fragmentsOf(editor)[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

const START: Shape = [
  ['One', 0, ''],
  ['Two', 12.5, 'between'],
  ['Three', 25, 'between,bottom'],
];

test('a removed between border keeps the box while a peer types in the next paragraph', async () => {
  const { alice, bob, peers, expectBoth } = await pair();
  expectBoth(START);
  peers.pause();
  await removeBetween(alice, 1);
  select(bob.editor, 2, 5, 5);
  bob.editor.surface!.type('!');
  peers.resume();
  const edited: Shape = [
    ['One', 0, ''],
    ['Two', 11.5, 'between'],
    ['Three!', 22.5, 'bottom'],
  ];
  expectBoth(edited);
  alice.editor.surface!.undo();
  expectBoth([START[0]!, START[1]!, ['Three!', 25, 'between,bottom']]);
  alice.editor.surface!.redo();
  expectBoth(edited);
});

test('two peers remove the between borders of adjacent paragraphs', async () => {
  const { alice, bob, peers, expectBoth } = await pair();
  peers.pause();
  await removeBetween(alice, 0);
  await removeBetween(bob, 1);
  peers.resume();
  const edited: Shape = [
    ['One', 0, ''],
    ['Two', 10, ''],
    ['Three', 21, 'bottom'],
  ];
  expectBoth(edited);
  bob.editor.surface!.undo();
  expectBoth([
    ['One', 0, ''],
    ['Two', 11, ''],
    ['Three', 23.5, 'between,bottom'],
  ]);
  bob.editor.surface!.redo();
  expectBoth(edited);
});

test('a peer deletes the text of a paragraph while its between border goes away', async () => {
  const { alice, bob, peers, expectBoth } = await pair();
  peers.pause();
  await removeBetween(alice, 1);
  select(bob.editor, 1, 0, 3);
  bob.editor.surface!.deleteSelection();
  peers.resume();
  const edited: Shape = [
    ['One', 0, ''],
    ['', 11.5, 'between'],
    ['Three', 22.5, 'bottom'],
  ];
  expectBoth(edited);
  bob.editor.surface!.undo();
  expectBoth([edited[0]!, ['Two', 11.5, 'between'], edited[2]!]);
  bob.editor.surface!.redo();
  expectBoth(edited);
});
