/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Removing a section break and changing its kind, between two editors in one room.
//
// The break is the `w:sectPr` on the mark of the paragraph that ends a section (ECMA-376
// §17.6.18), and its kind is the next section's `w:type` (§17.6.22). Both edits reach the peer
// as ordinary tree changes, so the room must converge through concurrent typing, undo, redo,
// a concurrent edit of the same break, and a participant who joins afterwards.

import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { readOoxmlPackage, canonicalOoxmlFingerprint } from '@docx-editor.dev/core/store';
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
    documentId: 'section-break-editing',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: collaborationDocx() },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    modules: [collaborationModule({ session: room.session })],
  });
  expect(editor.exec({ type: 'toggleParagraphMarks' })).toMatchObject({ ok: true });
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

function caret(client: Peer, index: number, offset: number) {
  const surface = client.editor.surface!;
  const paragraphId = surface.session.paragraphIds()[index]!;
  expect(
    surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } })
  ).not.toBe(false);
}

const texts = (client: Peer) => client.editor.surface!.session.bodyText().split('\n');

function labels(client: Peer): string[] {
  return [...client.container.querySelectorAll('.docx-break-mark-label')].map(
    (label) => label.getAttribute('data-docx-marker-text') ?? label.textContent!
  );
}

async function fingerprint(client: Peer) {
  const loaded = readOoxmlPackage(new Uint8Array(await client.editor.save()));
  if (!loaded.ok) throw new Error(loaded.reason);
  return canonicalOoxmlFingerprint(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
}

async function converged(a: Peer, b: Peer, expected: readonly string[]) {
  expect(await fingerprint(a)).toBe(await fingerprint(b));
  expect(labels(a)).toEqual([...expected]);
  expect(labels(b)).toEqual([...expected]);
}

/** Alice ends the first section after "Alpha", and both editors see the break. */
async function twoSections(): Promise<[Peer, Peer]> {
  const a = await peer('Alice'),
    b = await peer('Bob', a);
  caret(a, 0, 'Alpha'.length);
  expect(a.editor.exec({ type: 'insertBreak', kind: 'section' })).toMatchObject({ ok: true });
  sync(a, b);
  await converged(a, b, ['Section break (next page)']);
  return [a, b];
}

test('a removed section break converges while the other editor types after it', async () => {
  const [a, b] = await twoSections();
  let rejoined: Peer | undefined;
  try {
    caret(a, 0, 0);
    expect(a.editor.snapshot().sectionBreak).toBe('nextPage');
    expect(a.editor.exec({ type: 'removeSectionBreak' })).toMatchObject({ ok: true });
    caret(b, 1, 0);
    expect(b.editor.exec({ type: 'insertText', text: 'Bob ' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b, []);
    expect(texts(a)[0]).toBe('AlphaBob  paragraph');
    expect(b.editor.snapshot().sectionBreak).toBeNull();

    // Undo brings the break back on both editors, and Bob's text stays where he typed it.
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await converged(a, b, ['Section break (next page)']);
    expect(texts(b).slice(0, 2)).toEqual(['Alpha', 'Bob  paragraph']);
    expect(a.editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await converged(a, b, []);

    rejoined = await peer('Rejoined', a);
    expect(await fingerprint(rejoined)).toBe(await fingerprint(a));
    expect(labels(rejoined)).toEqual([]);
  } finally {
    rejoined?.destroy();
    a.destroy();
    b.destroy();
  }
});

test('a section break kind change converges, undoes, and survives a rejoin', async () => {
  const [a, b] = await twoSections();
  let rejoined: Peer | undefined;
  try {
    caret(b, 0, 2);
    expect(b.editor.exec({ type: 'setSectionBreakType', breakType: 'continuous' })).toMatchObject({
      ok: true,
    });
    caret(a, 2, 0);
    expect(a.editor.exec({ type: 'insertText', text: 'More ' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b, ['Section break (continuous)']);
    caret(a, 0, 0);
    expect(a.editor.snapshot().sectionBreak).toBe('continuous');

    expect(b.editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await converged(a, b, ['Section break (next page)']);
    expect(b.editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await converged(a, b, ['Section break (continuous)']);

    rejoined = await peer('Rejoined', a);
    expect(await fingerprint(rejoined)).toBe(await fingerprint(a));
    expect(labels(rejoined)).toEqual(['Section break (continuous)']);
  } finally {
    rejoined?.destroy();
    a.destroy();
    b.destroy();
  }
});

test('removing a break while the other editor changes its kind converges', async () => {
  const [a, b] = await twoSections();
  try {
    caret(a, 0, 0);
    caret(b, 0, 0);
    expect(a.editor.exec({ type: 'removeSectionBreak' })).toMatchObject({ ok: true });
    expect(b.editor.exec({ type: 'setSectionBreakType', breakType: 'continuous' })).toMatchObject({
      ok: true,
    });
    sync(a, b);
    expect(await fingerprint(a)).toBe(await fingerprint(b));
    expect(labels(a)).toEqual(labels(b));
    // Alice's deletion of the mark removes the break; the kind lands on the section that is
    // left, which governs every page.
    expect(labels(a)).toEqual([]);
    expect(texts(a)[0]).toBe('Alpha paragraph');
  } finally {
    a.destroy();
    b.destroy();
  }
});
