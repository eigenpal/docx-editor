/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A caret in a generated table of contents row (TOC field; ECMA-376 Part 1, 17.16.5.68) with
// two participants: the caret is shared like any other, and a write there stays refused on
// both sides while the other participant edits outside the table of contents.
import { expect, test } from 'bun:test';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('The two participants did not converge');
}

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const BODY =
  `<w:p>${run('Before')}</w:p>` +
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-1" </w:instrText>' +
  `<w:fldChar w:fldCharType="separate"/></w:r>${run('Entry one')}</w:p>` +
  `<w:p>${run('Entry two')}</w:p>` +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  `<w:p>${run('After')}</w:p>`;

test('a caret in a TOC row is shared, and writes there stay refused for both participants', async () => {
  const harness = createPeerHarness('toc-row-caret');
  const views: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
  const mount = (peer: Peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    const view = { editor, container };
    views.push(view);
    return view;
  };
  try {
    const pair = await harness.pair(zipDocument(BODY));
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => views.every((view) => !!view.editor.surface));
    const row = harness.paragraphIdAt(pair.alice, 2);
    const after = harness.paragraphIdAt(pair.alice, 4);
    const caret = (editor: DocxEditorInstance, paragraphId: string, offset: number) =>
      editor.exec({
        type: 'setSelection',
        range: { anchor: { paragraphId, offset }, head: { paragraphId, offset } },
      });
    const flush = () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
    };

    // Bob's caret sits in a row, and Alice paints it there.
    expect(caret(right.editor, row, 3).ok).toBe(true);
    applyAwarenessUpdate(
      pair.alice.awareness,
      encodeAwarenessUpdate(pair.bob.awareness, [pair.bob.awareness.clientID]),
      'test-provider'
    );
    const remote = left.container.querySelector<HTMLElement>('.docx-remote-caret');
    expect(remote).not.toBeNull();
    expect(parseFloat(remote!.style.height)).toBeGreaterThan(0);

    // Concurrent edits: Bob's write in the row is refused while Alice types after the TOC.
    pair.pause();
    expect(right.editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(false);
    expect(caret(left.editor, after, 5).ok).toBe(true);
    expect(left.editor.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    flush();
    pair.resume();
    flush();
    await until(() =>
      views.every((view) => view.editor.surface!.session.bodyText().includes('After!'))
    );
    for (const view of views) {
      const text = view.editor.surface!.session.bodyText();
      expect(text).toContain('Entry two');
      expect(text).not.toContain('X');
    }

    // Undo of Alice's edit converges, and Bob's caret can still move through the rows.
    expect(left.editor.exec({ type: 'undo' }).ok).toBe(true);
    flush();
    await until(() =>
      views.every((view) => !view.editor.surface!.session.bodyText().includes('After!'))
    );
    right.editor.surface!.navigate('down');
    expect(right.editor.surface!.state().selection.head.paragraphId).toBe(
      harness.paragraphIdAt(pair.bob, 3)
    );

    // Both participants save the same document part.
    const saved = await Promise.all(
      views.map(async (view) => {
        const parts = unzipSync(new Uint8Array(await view.editor.save()));
        return strFromU8(parts['word/document.xml']!);
      })
    );
    expect(saved[0]).toBe(saved[1]);
  } finally {
    for (const view of views) {
      view.editor.destroy();
      view.container.remove();
    }
    harness.cleanup();
  }
});

test('the TOC removed by one participant while the other has a caret in a row', async () => {
  const harness = createPeerHarness('toc-row-caret-remove');
  const views: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
  const mount = (peer: Peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    const view = { editor, container };
    views.push(view);
    return view;
  };
  try {
    const pair = await harness.pair(zipDocument(BODY));
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => views.every((view) => !!view.editor.surface));
    const row = harness.paragraphIdAt(pair.bob, 2);
    const flush = () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
    };
    expect(
      right.editor.exec({
        type: 'setSelection',
        range: { anchor: { paragraphId: row, offset: 3 }, head: { paragraphId: row, offset: 3 } },
      }).ok
    ).toBe(true);

    // While the relay is paused, Alice removes the TOC and Bob moves through its rows.
    pair.pause();
    expect(left.editor.exec({ type: 'removeToc' }).ok).toBe(true);
    right.editor.surface!.navigate('down');
    flush();
    pair.resume();
    flush();
    await until(() =>
      views.every((view) => !view.editor.surface!.session.bodyText().includes('Entry one'))
    );

    // Bob's caret lands on a paragraph that still exists, and his typing converges.
    const bob = right.editor.surface!;
    await until(() => bob.session.paragraphIds().includes(bob.state().selection.head.paragraphId));
    expect(right.editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    flush();
    await until(() => views.every((view) => view.editor.surface!.session.bodyText().includes('Z')));

    // Undo of the removal brings the rows back on both sides.
    expect(left.editor.exec({ type: 'undo' }).ok).toBe(true);
    flush();
    await until(() =>
      views.every((view) => view.editor.surface!.session.bodyText().includes('Entry one'))
    );
    const saved = await Promise.all(
      views.map(async (view) => {
        const parts = unzipSync(new Uint8Array(await view.editor.save()));
        return strFromU8(parts['word/document.xml']!);
      })
    );
    expect(saved[0]).toBe(saved[1]);
  } finally {
    for (const view of views) {
      view.editor.destroy();
      view.container.remove();
    }
    harness.cleanup();
  }
});
