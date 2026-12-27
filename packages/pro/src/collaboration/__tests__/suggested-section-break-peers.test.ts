/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A suggested continuous section break between two editors in one room.
//
// The break is an inserted paragraph mark (ECMA-376 Part 1 §17.13.5.20) and a `w:sectPrChange`
// on the section after it (§17.13.5.32). Both reach the peer as ordinary tree changes, so the
// room must agree on the break, on its one card, and on what each decision leaves.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPackage,
  serializeOoxmlPart,
} from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { collaborationDocx } from './support.ts';

async function peer(name: string, host?: { ydoc: Y.Doc }) {
  const ydoc = new Y.Doc(),
    awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'suggested-section-break',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: collaborationDocx() },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    modules: [reviewModule(), collaborationModule({ session: room.session })],
    author: name,
    mode: 'suggesting',
  });
  expect(editor.getEditingMode()).toBe('suggesting');
  return {
    ydoc,
    editor,
    container,
    destroy() {
      editor.destroy();
      container.remove();
      room.destroy();
      awareness.destroy();
      ydoc.destroy();
    },
  };
}
type Peer = Awaited<ReturnType<typeof peer>>;

function sync(a: Peer, b: Peer) {
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
}

const texts = (client: Peer) => client.editor.surface!.session.bodyText().split('\n');

function caret(client: Peer, text: string, offset: number) {
  const surface = client.editor.surface!;
  const paragraphId = surface.session.paragraphIds()[texts(client).indexOf(text)]!;
  expect(
    surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } })
  ).not.toBe(false);
}

function suggestBreak(client: Peer, text: string, offset: number) {
  caret(client, text, offset);
  const command = { type: 'insertBreak', kind: 'sectionContinuous' } as const;
  expect(client.editor.can(command)).toMatchObject({ ok: true });
  expect(client.editor.exec(command)).toMatchObject({ ok: true });
}

const cards = (client: Peer) =>
  client.editor.getReviewItems().filter((item) => item.kind === 'revision');

const xml = (client: Peer) => serializeOoxmlPart(client.editor.surface!.session.part());
const count = (client: Peer, pattern: RegExp) => (xml(client).match(pattern) ?? []).length;
const breaks = (client: Peer) => ({
  sections: count(client, /<w:pPr>(?:(?!<\/w:pPr>).)*<w:sectPr\b/g),
  continuous: count(client, /<w:type w:val="continuous"\/>/g),
  pending: count(client, /<w:sectPrChange /g),
});

async function fingerprint(client: Peer) {
  const loaded = readOoxmlPackage(new Uint8Array(await client.editor.save()));
  if (!loaded.ok) throw new Error(loaded.reason);
  return canonicalOoxmlFingerprint(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
}

async function converged(a: Peer, b: Peer, expected: ReturnType<typeof breaks>) {
  expect(await fingerprint(a)).toBe(await fingerprint(b));
  expect(breaks(a)).toEqual(expected);
  expect(breaks(b)).toEqual(expected);
}

const SUGGESTED = { sections: 1, continuous: 1, pending: 1 };
const NONE = { sections: 0, continuous: 0, pending: 0 };

async function room(run: (a: Peer, b: Peer) => Promise<void>) {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  try {
    await run(a, b);
    const late = await peer('Late', a);
    expect(await fingerprint(late)).toBe(await fingerprint(a));
    late.destroy();
  } finally {
    a.destroy();
    b.destroy();
  }
}

for (const action of ['acceptReviewItem', 'rejectReviewItem'] as const)
  test(`${action} by one participant converges while the other types after the break`, () =>
    room(async (a, b) => {
      suggestBreak(a, 'Alpha paragraph', 5);
      sync(a, b);
      await converged(a, b, SUGGESTED);
      expect(cards(b)).toHaveLength(1);
      const decided =
        action === 'acceptReviewItem' ? { sections: 1, continuous: 1, pending: 0 } : NONE;

      expect(b.editor[action](cards(b)[0]!.key)).toMatchObject({ ok: true });
      caret(a, ' paragraph', 3);
      expect(a.editor.exec({ type: 'insertText', text: 'XX' })).toMatchObject({ ok: true });
      sync(a, b);
      await converged(a, b, decided);
      expect(xml(b)).toContain('XX');

      expect(b.editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
      sync(a, b);
      await converged(a, b, SUGGESTED);
      expect(b.editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
      sync(a, b);
      await converged(a, b, decided);
    }));

test('both participants reject the same break at once', () =>
  room(async (a, b) => {
    suggestBreak(a, 'Alpha paragraph', 5);
    sync(a, b);
    for (const client of [a, b])
      expect(client.editor.rejectReviewItem(cards(client)[0]!.key)).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b, NONE);
    expect(texts(a)[0]).toBe('Alpha paragraph');
  }));

test('its author undoes the break while the other participant deletes text beside it', () =>
  room(async (a, b) => {
    suggestBreak(a, 'Alpha paragraph', 5);
    sync(a, b);
    caret(b, 'Alpha', 5);
    b.editor.surface!.deleteBackward();
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await converged(a, b, NONE);
  }));

test('two breaks, one per participant, decide apart', () =>
  room(async (a, b) => {
    suggestBreak(a, 'Alpha paragraph', 5);
    sync(a, b);
    suggestBreak(b, ' paragraph', 4);
    sync(a, b);
    await converged(a, b, { sections: 2, continuous: 2, pending: 2 });
    const bob = cards(a).find((item) => item.author === 'Bob')!;
    expect(a.editor.rejectReviewItem(bob.key)).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b, SUGGESTED);
    expect(cards(b).map((item) => item.author)).toEqual(['Alice']);
  }));

test('breaks both participants suggest at once converge, and reject all removes them', () =>
  room(async (a, b) => {
    suggestBreak(a, 'Alpha paragraph', 2);
    suggestBreak(b, 'Bravo paragraph', 5);
    sync(a, b);
    expect(await fingerprint(a)).toBe(await fingerprint(b));
    expect(breaks(a)).toEqual(breaks(b));
    expect(breaks(a).sections).toBe(2);
    expect(a.editor.exec({ type: 'rejectAllRevisions' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b, NONE);
    expect(cards(b)).toHaveLength(0);
  }));
