/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterAll, expect } from 'bun:test';
import * as Y from 'yjs';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint } from '@docx-editor.dev/core/store';
import { collectKind, loadPackage, nodeText } from './document-support';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';
import { recordsOf } from './room-records-support';

export function registerEditorDOM() {
  const registered = !GlobalRegistrator.isRegistered;
  if (registered) GlobalRegistrator.register();
  afterAll(() => {
    if (registered) GlobalRegistrator.unregister();
  });
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
export const paragraphs = (texts: readonly string[]) =>
  texts.map((text) => (text ? `<w:p>${run(text)}</w:p>` : '<w:p/>')).join('');

export const ORDERS = {
  'Alice first': { alice: 1, bob: 2, carol: 3 },
  'Bob first': { alice: 2, bob: 1, carol: 3 },
};
export const THREE_PEER_ORDERS = {
  ...ORDERS,
  'Alice, Carol, Bob': { alice: 1, bob: 3, carol: 2 },
  'Bob, Carol, Alice': { alice: 3, bob: 1, carol: 2 },
  'Carol, Alice, Bob': { alice: 2, bob: 3, carol: 1 },
  'Carol, Bob, Alice': { alice: 3, bob: 2, carol: 1 },
};
export type Order = keyof typeof THREE_PEER_ORDERS;

export const lines = (editor: DocxEditorInstance) => editor.surface!.session.bodyText().split('\n');
export const queue = (editor: DocxEditorInstance) =>
  editor.getReviewItems({ placement: false }).filter((entry) => entry.item.kind === 'revision');

export async function room(
  order: Order,
  texts: readonly string[],
  withCarol = false,
  body = paragraphs(texts)
) {
  const harness = createPeerHarness(
    'empty-paragraph-join',
    { offlineEditing: true },
    THREE_PEER_ORDERS[order]
  );
  const pair = await harness.pair(zipDocument(body));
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
      editor,
      close() {
        editor.destroy();
        container.remove();
      },
    };
  };
  // Carol joins with no relay: her updates go out only when the test delivers them.
  const carolPeer = withCarol ? await harness.joinDetached(pair.alice, 'carol') : null;
  const peers = [
    mount(pair.alice, 'Alice'),
    mount(pair.bob, 'Bob'),
    ...(carolPeer ? [mount(carolPeer, 'Carol')] : []),
  ];
  const all = [pair.alice, pair.bob, ...(carolPeer ? [carolPeer] : [])];
  const sync = () => {
    for (const peer of all) peer.room.session.flushPendingJournals();
  };
  return {
    alice: peers[0]!.editor,
    bob: peers[1]!.editor,
    carol: peers[2]?.editor,
    aliceDoc: pair.alice.ydoc,
    /** Every record Alice's session works on; `aliceDoc` is her room. */
    aliceRecords: recordsOf(pair.alice),
    bobDoc: pair.bob.ydoc,
    carolDoc: carolPeer?.ydoc,
    pause: pair.pause,
    resume: pair.resume,
    /** A participant who joins now, from Alice's state. */
    async late() {
      const peer = await harness.joinDetached(pair.alice, 'dave');
      const mounted = mount(peer, 'Dave');
      peers.push(mounted);
      return mounted.editor;
    },
    /** Carol reconnects: she and the others exchange everything they hold. */
    deliverCarol(first: 'alice' | 'bob' = 'alice') {
      if (!carolPeer) return;
      const others = first === 'alice' ? [pair.alice, pair.bob] : [pair.bob, pair.alice];
      for (const other of others) {
        Y.applyUpdate(other.ydoc, Y.encodeStateAsUpdate(carolPeer.ydoc), 'relay');
        Y.applyUpdate(carolPeer.ydoc, Y.encodeStateAsUpdate(other.ydoc), 'relay');
      }
    },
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
export type Room = Awaited<ReturnType<typeof room>>;

export async function savedXml(editor: DocxEditorInstance): Promise<string> {
  const loaded = loadPackage(new Uint8Array(await editor.save()));
  // Agreement alone can hide a lost edit. These documents have only visible paragraph text.
  expect(collectKind(loaded, 'paragraph').map(nodeText)).toEqual(lines(editor));
  return canonicalOoxmlFingerprint(loaded.parts.get(loaded.mainDocumentPart)!);
}

/** Both replicas save the same document. Answers its paragraphs. */
export async function converged(r: Room): Promise<string[]> {
  expect(await savedXml(r.alice)).toBe(await savedXml(r.bob));
  expect(lines(r.alice)).toEqual(lines(r.bob));
  return lines(r.alice);
}

export const caret = (editor: DocxEditorInstance, index: number, offset: number) => {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
};
export const typeAt = (editor: DocxEditorInstance, index: number, offset: number, text: string) => {
  caret(editor, index, offset);
  expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
};
/** Delete the break between paragraph `index` and the one after it, as Backspace there does. */
export const joinAfter = (editor: DocxEditorInstance, index: number) => {
  const ids = editor.surface!.session.paragraphIds();
  const end = lines(editor)[index]!.length;
  editor.surface!.setSelection({
    anchor: { paragraphId: ids[index]!, offset: end },
    head: { paragraphId: ids[index + 1]!, offset: 0 },
  });
  expect(editor.exec({ type: 'deleteText' }).ok).toBe(true);
};

/** Undo and redo Bob's join; both replicas follow, and redo shows the text again. */
export async function undoRedo(r: Room, undone: string[], joined: string[]) {
  expect(r.bob.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(await converged(r)).toEqual(undone);
  expect(r.bob.exec({ type: 'redo' }).ok).toBe(true);
  r.sync();
  expect(await converged(r)).toEqual(joined);
}
