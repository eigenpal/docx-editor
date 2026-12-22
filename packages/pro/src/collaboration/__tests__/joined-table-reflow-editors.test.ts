/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A selection follows a joined table paragraph after another participant changes a column width.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, selectionRects } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { reviewModule } from '../../review/review-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('joined-table-reflow-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const idsOf = (editor: Editor) => editor.surface!.session.paragraphIds();

function select(editor: Editor, from: string, to: string, end = 4): void {
  editor.surface!.setSelection({
    anchor: { paragraphId: from, offset: 2 },
    head: { paragraphId: to, offset: end },
  });
}

async function room(body: string) {
  const peers = await harness.pair(zipDocument(body));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      author: 'Reviewer',
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const converged = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const [a, b] = [alice, bob].map((editor) => editor.surface!.session.currentPackage());
    expect(packageFingerprint(a!)).toBe(packageFingerprint(b!));
    expect(saveReopenDigest(a!)).toEqual(saveReopenDigest(b!));
    expect(idsOf(alice)).toEqual(idsOf(bob));
  };
  return { peers, alice, bob, converged };
}

test('a remote column width change moves a word of a joined paragraph to the next page', async () => {
  const words = Array.from({ length: 442 }, (_, i) =>
    'abcdefghijkl'.slice(0, 2 + ((i * i * 7 + i * 3 + 260) % 10))
  ).join(' ');
  const block = (text: string, mark = '') =>
    `<w:p><w:pPr><w:widowControl w:val="0"/>${mark}</w:pPr>` +
    `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const row = (...cells: string[]) =>
    `<w:tr>${cells.map((held) => `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${held}</w:tc>`).join('')}</w:tr>`;
  const body = (content: string) =>
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
    `${row(block('a'), block('bbbbbb'))}${row(content, block('cc'))}</w:tbl>${block('after')}<w:sectPr/>`;
  const rectsOf = (editor: Editor) =>
    selectionRects(editor.surface!.layout(), editor.surface!.state().selection, idsOf(editor));
  const alone = (document_: Uint8Array) => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: document_,
      author: 'Reviewer',
      modules: [reviewModule()],
    });
    editors.push(editor);
    editor.surface!.setRevisionDisplayMode('proposed');
    return editor;
  };
  const wordAt = (editor: Editor, end: number) => {
    const paragraphId = idsOf(editor)[2]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: end - 12 },
      head: { paragraphId, offset: end },
    });
  };

  // The join goes exactly where the first page of the row ends.
  const plain = alone(zipDocument(body(block(words))));
  let cut = 0;
  for (const table of plain.surface!.layout().pages[0]!.fragments)
    if (table.kind === 'table')
      for (const held of table.rows[1]!.cells[0]!.blocks)
        if (held.kind === 'paragraph') cut = held.lines.at(-1)!.range.end;
  expect(cut).toBeGreaterThan(100);
  const DELETED = '<w:rPr><w:del w:id="1" w:author="Reviewer"/></w:rPr>';
  const { peers, alice, bob, converged } = await room(
    body(block(words.slice(0, cut), DELETED) + block(words.slice(cut)))
  );
  bob.surface!.setRevisionDisplayMode('proposed');
  wordAt(bob, cut);
  /** The caret in the last word of the first joined paragraph. */
  const caretOf = (editor: Editor) =>
    caretAt(editor.surface!.layout(), { paragraphId: idsOf(editor)[2]!, offset: cut - 2 });
  /** Bob's caret and rectangles, equal to those of the same saved document in a new editor. */
  const shown = () => {
    const [caret, rects] = [caretOf(bob), rectsOf(bob)];
    expect(caret).not.toBeNull();
    const reopened = alone(bob.surface!.save());
    wordAt(reopened, cut);
    expect(caret).toEqual(caretOf(reopened));
    expect(rects).toEqual(rectsOf(reopened));
    return rects;
  };
  const pagesOf = (rects: { pageIndex: number }[]) => [...new Set(rects.map((r) => r.pageIndex))];
  caretOf(bob);
  const before = rectsOf(bob);
  expect(pagesOf(before)).toEqual([0]);

  const typedIn = idsOf(alice)[1]!;
  for (const offset of [3, 4]) {
    alice.surface!.setSelection({
      anchor: { paragraphId: typedIn, offset },
      head: { paragraphId: typedIn, offset },
    });
    expect(alice.exec({ type: 'insertText', text: 'w' }).ok).toBe(true);
    converged();
    rectsOf(bob);
    caretOf(bob);
  }
  const moved = shown();
  expect(pagesOf(moved)).toEqual([0, 1]);

  while (alice.surface!.state().canUndo) alice.surface!.undo();
  converged();
  expect(shown()).toEqual(before);

  // Alice types again while Bob is offline and types in the last paragraph.
  peers.pause();
  while (alice.surface!.state().canRedo) alice.surface!.redo();
  select(bob, idsOf(bob).at(-1)!, idsOf(bob).at(-1)!, 2);
  expect(bob.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
  wordAt(bob, cut);
  peers.resume();
  converged();
  expect(shown()).toEqual(moved);
});
