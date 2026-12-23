/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A range near the end of the document finds its pages after another participant adds, removes
// or types paragraphs on the pages before it.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { selectionRects } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { reviewModule } from '../../review/review-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('range-page-reads-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const COUNT = 48;
// w:pageBreakBefore (CT_OnOff, ECMA-376 Part 1 §17.3.1.23) starts a page at every eighth w:p.
const BODY =
  Array.from(
    { length: COUNT },
    (_, at) =>
      `<w:p>${at && at % 8 === 0 ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ''}` +
      `<w:r><w:t>Paragraph ${at}</w:t></w:r></w:p>`
  ).join('') + '<w:sectPr/>';

const idsOf = (editor: Editor) => editor.surface!.session.paragraphIds();

function select(editor: Editor, from: string, to: string, end = 4): void {
  editor.surface!.setSelection({
    anchor: { paragraphId: from, offset: 2 },
    head: { paragraphId: to, offset: end },
  });
}

/** The selection's rectangles, and the pages the layout read to find them. */
function painted(editor: Editor) {
  const surface = editor.surface!;
  const layout = surface.layout();
  const order = idsOf(editor);
  const { selection } = surface.state();
  // The first read can index the order for this layout. Later reads find their pages from it.
  const rects = selectionRects(layout, selection, order);
  const pages = layout.pages as (typeof layout.pages)[number][];
  const slots = [...pages];
  const read = new Set<number>();
  slots.forEach((page, at) =>
    Object.defineProperty(pages, at, {
      configurable: true,
      enumerable: true,
      get() {
        read.add(at);
        return page;
      },
    })
  );
  try {
    expect(selectionRects(layout, selection, order)).toEqual(rects);
  } finally {
    slots.forEach((value, at) =>
      Object.defineProperty(pages, at, {
        configurable: true,
        enumerable: true,
        writable: true,
        value,
      })
    );
  }
  expect([...read]).toEqual([...new Set(rects.map((rect) => rect.pageIndex))]);
  return rects;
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

test('a range keeps its pages through remote edits, history, and concurrent changes', async () => {
  const { peers, alice, bob, converged } = await room(BODY);

  const ids = idsOf(bob);
  // The range crosses from the last page but one to the last page.
  const [from, to] = [ids[COUNT - 10]!, ids[COUNT - 6]!];
  select(bob, from, to);
  const pagesOf = (rects: { pageIndex: number }[]) => [...new Set(rects.map((r) => r.pageIndex))];
  const before = painted(bob);
  expect(pagesOf(before)).toEqual([4, 5]);

  // Alice types on the first page, then adds a page there.
  select(alice, ids[1]!, ids[1]!, 2);
  expect(alice.exec({ type: 'insertText', text: 'remote ' }).ok).toBe(true);
  converged();
  expect(painted(bob)).toEqual(before);
  select(alice, ids[2]!, ids[2]!, 2);
  alice.surface!.insertPageBreak();
  converged();
  expect(pagesOf(painted(bob))).toEqual([5, 6]);

  // Alice removes the page while Bob extends the range offline.
  peers.pause();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  select(bob, from, ids[COUNT - 3]!);
  expect(bob.exec({ type: 'toggleMark', mark: 'bold' })).toEqual({ ok: true, changed: true });
  peers.resume();
  converged();
  expect(pagesOf(painted(bob))).toEqual([4, 5]);
  select(alice, from, ids[COUNT - 3]!);
  expect(painted(alice)).toEqual(painted(bob));

  // Alice splits a paragraph inside the range that Bob holds, and joins it again.
  const held = painted(bob);
  const inside = idsOf(alice)[COUNT - 7]!;
  select(alice, inside, inside, 2);
  alice.surface!.splitParagraph();
  converged();
  expect(idsOf(bob)).toHaveLength(COUNT + 1);
  expect(painted(bob)).toHaveLength(held.length + 1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(painted(bob)).toEqual(held);
});

test('a range follows a remote deletion that joins two paragraphs where a page ends', async () => {
  // w:br with the type page (CT_Br, ECMA-376 Part 1 §17.3.3.1) ends the first paragraph.
  const { alice, bob, converged } = await room(
    '<w:p><w:r><w:t>First</w:t></w:r><w:r><w:br w:type="page"/></w:r></w:p>' +
      '<w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Third</w:t></w:r></w:p><w:sectPr/>'
  );
  bob.surface!.setRevisionDisplayMode('proposed');
  const [first, second, third] = idsOf(bob);
  select(bob, second!, third!, 3);
  const separate = selectionRects(
    bob.surface!.layout(),
    bob.surface!.state().selection,
    idsOf(bob)
  );
  const holders = () =>
    bob
      .surface!.layout()
      .pages.flatMap((page) =>
        page.fragments.flatMap((held) =>
          held.kind === 'paragraph' && held.paragraphId === second ? [page.index] : []
        )
      );
  expect(holders()).toEqual([1]);

  expect(alice.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  const end = { paragraphId: first!, offset: 6 };
  alice.surface!.setSelection({ anchor: end, head: end });
  // w:del on the paragraph mark (CT_TrackChange, §17.13.5.15).
  alice.surface!.deleteForward();
  converged();
  expect(holders()).toEqual([0, 1]);
  const joined = () =>
    selectionRects(bob.surface!.layout(), bob.surface!.state().selection, idsOf(bob));
  expect(joined()).toEqual(separate);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(holders()).toEqual([1]);
  expect(joined()).toEqual(separate);
});
