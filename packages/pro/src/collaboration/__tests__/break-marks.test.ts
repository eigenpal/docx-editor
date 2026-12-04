/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { readOoxmlPackage, canonicalOoxmlFingerprint } from '@docx-editor.dev/core/store';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { collaborationDocx } from './support.ts';
import { zipDocument } from './document-peer-support.ts';

async function peer(name: string, host?: { ydoc: Y.Doc }, bytes = collaborationDocx()) {
  const ydoc = new Y.Doc(),
    awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'break-marks',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: bytes },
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

function labels(client: Peer): string[] {
  return (
    [...client.container.querySelectorAll('.docx-break-mark-label')]
      // The editing surface draws label text from an attribute (`setFurnitureText`).
      .map((label) => label.getAttribute('data-docx-marker-text') ?? label.textContent!)
      .sort()
  );
}

async function fingerprint(client: Peer) {
  const loaded = readOoxmlPackage(new Uint8Array(await client.editor.save()));
  if (!loaded.ok) throw new Error(loaded.reason);
  return canonicalOoxmlFingerprint(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
}

async function converged(a: Peer, b: Peer, expected: readonly string[]) {
  expect(await fingerprint(a)).toBe(await fingerprint(b));
  expect(labels(a)).toEqual([...expected].sort());
  expect(labels(b)).toEqual([...expected].sort());
}

test('two editors label concurrent page and section breaks through undo, delete and rejoin', async () => {
  const a = await peer('Alice'),
    b = await peer('Bob', a);
  let rejoined: Peer | undefined;
  try {
    expect(labels(a)).toEqual([]);
    caret(a, 0, 'Alpha'.length);
    expect(a.editor.exec({ type: 'insertBreak', kind: 'page' })).toMatchObject({ ok: true });
    caret(b, 2, 'Charlie'.length);
    expect(b.editor.exec({ type: 'insertBreak', kind: 'sectionContinuous' })).toMatchObject({
      ok: true,
    });
    sync(a, b);
    const both = ['Page break', 'Section break (continuous)'];
    await converged(a, b, both);

    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await converged(a, b, ['Section break (continuous)']);
    expect(a.editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await converged(a, b, both);

    // Bob deletes the break, in its own paragraph, while Alice types before it.
    const surface = b.editor.surface!;
    const paragraphId = surface.session.paragraphIds()[1]!;
    expect(
      surface.setSelection({
        anchor: { paragraphId, offset: 0 },
        head: { paragraphId, offset: 1 },
      })
    ).not.toBe(false);
    expect(surface.deleteSelection()).toBe(true);
    caret(a, 0, 0);
    expect(a.editor.exec({ type: 'insertText', text: 'Lead ' })).toMatchObject({ ok: true });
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

// A page break goes in a paragraph of its own, and the caret starts the text after it (#2286).
test('a page break that splits a paragraph converges while the other editor types in it', async () => {
  const a = await peer('Alice'),
    b = await peer('Bob', a);
  let rejoined: Peer | undefined;
  const texts = (client: Peer) => client.editor.surface!.session.bodyText().split('\n');
  try {
    caret(a, 0, 'Alpha'.length);
    expect(a.editor.exec({ type: 'insertBreak', kind: 'page' })).toMatchObject({ ok: true });
    const head = a.editor.surface!.state().selection.head;
    expect(head).toEqual({ paragraphId: a.editor.surface!.session.paragraphIds()[2]!, offset: 0 });
    // Bob types in the half that moves to the new paragraph, and Alice types at her caret.
    caret(b, 0, 'Alpha paragraph'.length);
    expect(b.editor.exec({ type: 'insertText', text: ' end' })).toMatchObject({ ok: true });
    expect(a.editor.exec({ type: 'insertText', text: 'Next' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b, ['Page break']);
    expect(texts(a).slice(0, 3)).toEqual(['Alpha', '\f', 'Next paragraph end']);

    // Undo takes back Alice's typing, then the break and the split together.
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await converged(a, b, []);
    expect(texts(b)[0]).toBe('Alpha paragraph end');
    expect(a.editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await converged(a, b, ['Page break']);
    expect(texts(b).slice(0, 3)).toEqual(['Alpha', '\f', ' paragraph end']);

    // Bob deletes the break while Alice types in the paragraph after it.
    const surface = b.editor.surface!;
    const paragraphId = surface.session.paragraphIds()[1]!;
    expect(
      surface.setSelection({
        anchor: { paragraphId, offset: 0 },
        head: { paragraphId, offset: 1 },
      })
    ).not.toBe(false);
    expect(surface.deleteSelection()).toBe(true);
    caret(a, 2, 0);
    expect(a.editor.exec({ type: 'insertText', text: 'X' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b, []);
    expect(texts(a).slice(0, 3)).toEqual(['Alpha', '', 'X paragraph end']);

    rejoined = await peer('Rejoined', a);
    expect(await fingerprint(rejoined)).toBe(await fingerprint(a));
  } finally {
    rejoined?.destroy();
    a.destroy();
    b.destroy();
  }
});

test('a page break at the end of a paragraph converges while the other editor types there', async () => {
  const a = await peer('Alice'),
    b = await peer('Bob', a);
  let rejoined: Peer | undefined;
  try {
    caret(a, 0, 'Alpha paragraph'.length);
    expect(a.editor.exec({ type: 'insertBreak', kind: 'page' })).toMatchObject({ ok: true });
    caret(b, 0, 'Alpha paragraph'.length);
    expect(b.editor.exec({ type: 'insertText', text: '!' })).toMatchObject({ ok: true });
    expect(a.editor.exec({ type: 'insertText', text: 'Next' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b, ['Page break']);
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await converged(a, b, []);
    rejoined = await peer('Rejoined', a);
    expect(await fingerprint(rejoined)).toBe(await fingerprint(a));
  } finally {
    rejoined?.destroy();
    a.destroy();
    b.destroy();
  }
});

// In a table cell the break splits the table before the caret row (ECMA-376 Part 1 §17.4.37).
test('a page break that splits a table converges while the other editor types in the moved row', async () => {
  const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const row = (text: string) => `<w:tr><w:tc>${p(text)}</w:tc></w:tr>`;
  const doc = zipDocument(
    '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
      row('A1') +
      row('A2') +
      row('A3') +
      '</w:tbl>' +
      p('After') +
      '<w:sectPr/>'
  );
  const a = await peer('Alice', undefined, doc),
    b = await peer('Bob', a);
  let rejoined: Peer | undefined;
  const texts = (client: Peer) => client.editor.surface!.session.bodyText().split('\n');
  try {
    caret(a, 1, 1);
    expect(a.editor.exec({ type: 'insertBreak', kind: 'page' })).toMatchObject({ ok: true });
    caret(b, 1, 2);
    expect(b.editor.exec({ type: 'insertText', text: ' typed' })).toMatchObject({ ok: true });
    expect(a.editor.exec({ type: 'insertText', text: 'x' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b, ['Page break']);
    expect(texts(a)).toEqual(['A1', '\f', 'Ax2 typed', 'A3', 'After']);
    expect(texts(b)).toEqual(texts(a));

    // Undo takes back Alice's typing, then the split.
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await converged(a, b, []);
    expect(texts(b)).toEqual(['A1', 'A2 typed', 'A3', 'After']);
    expect(a.editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await converged(a, b, ['Page break']);

    // Bob deletes the moved last row while Alice types in the first table.
    caret(a, 0, 2);
    expect(a.editor.exec({ type: 'insertText', text: '!' })).toMatchObject({ ok: true });
    caret(b, 3, 0);
    expect(b.editor.exec({ type: 'deleteRow' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b, ['Page break']);
    expect(texts(a)).toEqual(['A1!', '\f', 'A2 typed', 'After']);

    rejoined = await peer('Rejoined', a);
    expect(await fingerprint(rejoined)).toBe(await fingerprint(a));
  } finally {
    rejoined?.destroy();
    a.destroy();
    b.destroy();
  }
});
