/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A `none` paragraph border keeps its `w:space` without a rule (`w:pBdr`, CT_PBdr, ECMA-376
// Part 1 §17.3.1.24; ST_Border, §17.18.2). Both peers place the paragraphs at the same points
// through concurrent typing, a concurrent delete, undo, redo, and a reopen of the saved file.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { ParagraphFragmentRecord } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('none-border-space-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const BOX = `<w:pBdr>${['top', 'left', 'bottom', 'right', 'between']
  .map((side) => `<w:${side} w:val="none" w:sz="0" w:space="1" w:color="auto"/>`)
  .join('')}</w:pBdr>`;
const line = (text: string, props = '') =>
  `<w:p><w:pPr>${props}<w:spacing w:before="0" w:after="0" w:line="260" w:lineRule="exact"/></w:pPr>` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

const fragmentsOf = (editor: Editor) =>
  editor
    .surface!.layout()
    .pages[0]!.fragments.filter(
      (fragment): fragment is ParagraphFragmentRecord => fragment.kind === 'paragraph'
    );
const textOf = (paragraph: ParagraphFragmentRecord) =>
  paragraph.lines.flatMap((l) => l.spans.map((span) => span.text)).join('');
const texts = (editor: Editor) => fragmentsOf(editor).map(textOf);
/** The top of each first line, relative to the first paragraph's. */
function tops(editor: Editor): number[] {
  const all = fragmentsOf(editor).map((fragment) => fragment.lines[0]!.box.y);
  return all.map((top) => Math.round((top - all[0]!) * 1000) / 1000);
}

async function pair() {
  const peers = await harness.pair(
    zipDocument(line('One') + line('Two', BOX) + line('Three', BOX) + line('Four'))
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  /** Check that both peers and both reopened files agree, and that nothing draws a rule. */
  const expectBoth = (expectedTexts: string[], expectedTops: number[]) => {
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
      for (const editor of [alice, bob, reopened]) {
        expect(texts(editor)).toEqual(expectedTexts);
        expect(tops(editor)).toEqual(expectedTops);
        for (const { borders, bottomBorder } of fragmentsOf(editor))
          expect([borders, bottomBorder]).toEqual([undefined, undefined]);
      }
    } finally {
      reopened.destroy();
    }
  };
  return { alice, bob, peers, expectBoth };
}

function select(editor: Editor, index: number, from: number, to: number, endIndex = index): void {
  const fragments = fragmentsOf(editor);
  editor.surface!.setSelection({
    anchor: { paragraphId: fragments[index]!.paragraphId, offset: from },
    head: { paragraphId: fragments[endIndex]!.paragraphId, offset: to },
  });
}

const GROUPED = [0, 14, 29, 43];

test('concurrent typing in grouped paragraphs keeps their space on both peers', async () => {
  const { alice, bob, peers, expectBoth } = await pair();
  expectBoth(['One', 'Two', 'Three', 'Four'], GROUPED);
  peers.pause();
  select(alice, 1, 3, 3);
  alice.surface!.type(' a');
  select(bob, 2, 5, 5);
  bob.surface!.type(' b');
  peers.resume();
  expectBoth(['One', 'Two a', 'Three b', 'Four'], GROUPED);
  alice.surface!.undo();
  expectBoth(['One', 'Two', 'Three b', 'Four'], GROUPED);
  alice.surface!.redo();
  expectBoth(['One', 'Two a', 'Three b', 'Four'], GROUPED);
});

test('a peer splits a paragraph and the new boundary takes the between space', async () => {
  const { alice, bob, peers, expectBoth } = await pair();
  peers.pause();
  select(alice, 1, 1, 1);
  alice.surface!.splitParagraph();
  select(bob, 2, 5, 5);
  bob.surface!.type(' b');
  peers.resume();
  expectBoth(['One', 'T', 'wo', 'Three b', 'Four'], [0, 14, 29, 44, 58]);
  alice.surface!.undo();
  expectBoth(['One', 'Two', 'Three b', 'Four'], GROUPED);
  alice.surface!.redo();
  expectBoth(['One', 'T', 'wo', 'Three b', 'Four'], [0, 14, 29, 44, 58]);
});

test('deleting the text of a paragraph while a peer types in it keeps the space', async () => {
  const { alice, bob, peers, expectBoth } = await pair();
  peers.pause();
  select(alice, 1, 0, 3);
  alice.surface!.deleteSelection();
  select(bob, 1, 3, 3);
  bob.surface!.type('!');
  peers.resume();
  expectBoth(['One', '!', 'Three', 'Four'], GROUPED);
  alice.surface!.undo();
  expectBoth(['One', 'Two!', 'Three', 'Four'], GROUPED);
  alice.surface!.redo();
  expectBoth(['One', '!', 'Three', 'Four'], GROUPED);
});
