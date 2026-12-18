/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A suggested paste of a paragraph and a table in a collaboration room (#2944). Each replica
// derives its queue from the shared tree, so both list the paste as one decision. One
// rejection restores the original text on both, also while the other participant types in the
// pasted table or elsewhere, and undo, redo, and save and reopen keep the same queue.
import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint, readOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const BODY = ['First', 'Second', 'Third'].map((text) => `<w:p>${run(text)}</w:p>`).join('');
const PASTE = '<p>A sentence.</p><table><tbody><tr><td>Cell</td></tr></tbody></table>';

const ORDERS = { 'Alice first': { alice: 1, bob: 2 }, 'Bob first': { alice: 2, bob: 1 } };
type Order = keyof typeof ORDERS;

const queue = (editor: DocxEditorInstance) =>
  editor.getReviewItems({ placement: false }).filter((entry) => entry.item.kind === 'revision');
const kinds = (editor: DocxEditorInstance) =>
  queue(editor).map((entry) => (entry.item.kind === 'revision' ? entry.item.revisionKind : ''));
const lines = (editor: DocxEditorInstance) => editor.surface!.session.bodyText().split('\n');

async function room(order: Order) {
  const harness = createPeerHarness('pasted-table-review', { offlineEditing: true }, ORDERS[order]);
  const pair = await harness.pair(zipDocument(BODY));
  const mount = (peer: Peer, author: string) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      author,
      document: peer.room.document,
      fonts: [],
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    return {
      peer,
      editor,
      close() {
        editor.destroy();
        container.remove();
      },
    };
  };
  const peers = [mount(pair.alice, 'Alice'), mount(pair.bob, 'Bob')] as const;
  const sync = () => {
    for (const { peer } of peers) peer.room.session.flushPendingJournals();
  };
  return {
    peers,
    sync,
    /** Alice and Bob act while disconnected, then reconnect. */
    concurrently(alice: () => void, bob: () => void) {
      pair.pause();
      alice();
      bob();
      sync();
      pair.resume();
      sync();
    },
    close() {
      for (const peer of peers) peer.close();
      harness.cleanup();
    },
  };
}
type Room = Awaited<ReturnType<typeof room>>;

async function savedXml(editor: DocxEditorInstance): Promise<string> {
  const loaded = readOoxmlPackage(new Uint8Array(await editor.save()));
  if (!loaded.ok) throw new Error(loaded.reason);
  return canonicalOoxmlFingerprint(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
}

/** Both replicas hold one tree and list one queue. Answers that queue's kinds. */
async function converged(r: Room): Promise<string[]> {
  const [alice, bob] = r.peers;
  for (const { peer } of r.peers) expect(peer.room.session.statusSnapshot().status).toBe('ready');
  expect(await savedXml(alice.editor)).toBe(await savedXml(bob.editor));
  expect(queue(alice.editor).map((entry) => entry.key)).toEqual(
    queue(bob.editor).map((entry) => entry.key)
  );
  expect(lines(alice.editor)).toEqual(lines(bob.editor));
  return kinds(alice.editor);
}

/** The queue a fresh editor lists for `editor`'s saved bytes. */
async function reopened(editor: DocxEditorInstance): Promise<string[]> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const fresh = createDocxEditor({
    container,
    document: new Uint8Array(await editor.save()),
    fonts: [],
    modules: [reviewModule()],
  });
  try {
    return kinds(fresh);
  } finally {
    fresh.destroy();
    container.remove();
  }
}

const caret = (editor: DocxEditorInstance, index: number, offset: number) => {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
};
const typeAt = (editor: DocxEditorInstance, index: number, offset: number, text: string) => {
  caret(editor, index, offset);
  expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
};

/** Alice suggests the paste at the end of "Second", and both replicas receive it. */
async function pasted(order: Order): Promise<Room> {
  const r = await room(order);
  const alice = r.peers[0].editor;
  expect(alice.setEditingMode('suggesting').ok).toBe(true);
  caret(alice, 1, 'Second'.length);
  expect(alice.exec({ type: 'paste', html: PASTE, text: 'A sentence.\nCell' }).ok).toBe(true);
  r.sync();
  return r;
}

for (const order of Object.keys(ORDERS) as Order[]) {
  test(`${order}: both replicas list the pasted paragraph and table as one decision`, async () => {
    const r = await pasted(order);
    try {
      expect(await converged(r)).toEqual(['insert']);
      expect(await reopened(r.peers[1].editor)).toEqual(['insert']);
    } finally {
      r.close();
    }
  });

  test(`${order}: one rejection while the other types elsewhere restores the text`, async () => {
    const r = await pasted(order);
    try {
      const [alice, bob] = r.peers;
      const key = queue(bob.editor)[0]!.key;
      r.concurrently(
        () => typeAt(alice.editor, 0, 0, 'Now '),
        () => expect(bob.editor.rejectReviewItem(key).ok).toBe(true)
      );
      // Alice's own suggestion stays; the paste is gone with its table.
      expect(await converged(r)).toEqual(['insert']);
      expect(lines(alice.editor)).toEqual(['Now First', 'Second', 'Third']);
      expect(await savedXml(bob.editor)).not.toContain('w:tbl');

      expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['insert', 'insert']);
      expect(bob.editor.exec({ type: 'redo' }).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['insert']);
      expect(await reopened(alice.editor)).toEqual(['insert']);
    } finally {
      r.close();
    }
  });

  test(`${order}: rejecting while the other types in the pasted cell converges`, async () => {
    const r = await pasted(order);
    try {
      const [alice, bob] = r.peers;
      const key = queue(bob.editor)[0]!.key;
      r.concurrently(
        () => typeAt(alice.editor, 2, 'Cell'.length, '!'),
        () => expect(bob.editor.rejectReviewItem(key).ok).toBe(true)
      );
      // Alice's late suggestion was inside the rejected row, so it goes with the row, and the
      // original text is whole on both replicas.
      expect(await converged(r)).toEqual([]);
      expect(lines(alice.editor)).toEqual(['First', 'Second', 'Third']);
      expect(await reopened(alice.editor)).toEqual([]);
    } finally {
      r.close();
    }
  });

  test(`${order}: accepting the decision keeps the table on both replicas`, async () => {
    const r = await pasted(order);
    try {
      const [alice, bob] = r.peers;
      expect(bob.editor.acceptReviewItem(queue(bob.editor)[0]!.key).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual([]);
      expect(lines(alice.editor)).toEqual(['First', 'SecondA sentence.', 'Cell', '', 'Third']);
    } finally {
      r.close();
    }
  });
}
