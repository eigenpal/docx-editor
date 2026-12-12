/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The Find pane's Replace, through the shared search session, between two editors in one
// shared room. Replace and Replace all must synchronize and converge, keep a peer's concurrent
// typing, and undo only the replacing peer's own change.

import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocumentSearch, createDocxEditor } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint, readOoxmlPackage } from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createDocumentCollaboration } from '../document-session.ts';
import { zipDocument } from './document-peer-support.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const HDR = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';

const fixture = zipDocument(
  '<w:p><w:r><w:t>The supplier ships the goods to the supplier.</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>Second paragraph names the supplier.</w:t></w:r></w:p>' +
    '<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr>',
  {
    overrides:
      '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rIdH" Type="${HDR}" Target="header1.xml"/></Relationships>`,
    extraXml: {
      'word/header1.xml': `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>Supplier copy</w:t></w:r></w:p></w:hdr>`,
    },
  }
);

async function peer(name: string, host?: { ydoc: Y.Doc }) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'search-replace',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: fixture },
    offlineEditing: true,
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    author: name,
    modules: [reviewModule(), collaborationModule({ session: room.session })],
  });
  return {
    ydoc,
    room,
    editor,
    close() {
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
  a.room.session.flushPendingJournals();
  b.room.session.flushPendingJournals();
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
}

/** The body and header parts of a saved copy, fingerprinted. */
async function savedStories(peer: Peer) {
  const result = readOoxmlPackage(new Uint8Array(await peer.editor.save()));
  if (!result.ok) throw new Error(result.reason);
  const { parts, mainDocumentPart } = result.package;
  return {
    body: canonicalOoxmlFingerprint(parts.get(mainDocumentPart)!),
    header: canonicalOoxmlFingerprint(parts.get('/word/header1.xml')!),
  };
}

async function converged(a: Peer, b: Peer) {
  expect(await savedStories(a)).toEqual(await savedStories(b));
}

const text = (peer: Peer) => peer.editor.surface!.session.bodyText();

test('Replace through the search session converges with concurrent typing and undoes alone', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  try {
    const search = createDocumentSearch(a.editor);
    search.find('supplier');
    // The first press selects a match, the second replaces it.
    expect(search.replace('vendor')).toEqual({ ok: true, changed: false });
    expect(search.replace('vendor')).toMatchObject({ ok: true, changed: true });
    // Bob types at the end of the second paragraph while Alice replaces.
    const paragraphId = b.editor.surface!.session.paragraphIds()[1]!;
    const end = { paragraphId, offset: 'Second paragraph names the supplier'.length };
    b.editor.surface!.setSelection({ anchor: end, head: end });
    expect(b.editor.exec({ type: 'insertText', text: ' today' }).ok).toBe(true);
    sync(a, b);
    await converged(a, b);
    expect(text(b)).toBe(
      'The vendor ships the goods to the supplier.\nSecond paragraph names the supplier today.'
    );
    // Alice's undo takes back her replacement only.
    expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
    sync(a, b);
    await converged(a, b);
    expect(text(a)).toBe(
      'The supplier ships the goods to the supplier.\nSecond paragraph names the supplier today.'
    );
  } finally {
    b.close();
    a.close();
  }
});

test('Replace all in suggesting mode through the search session converges and undoes', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  try {
    const original = await savedStories(a);
    expect(a.editor.setEditingMode('suggesting').ok).toBe(true);
    const search = createDocumentSearch(a.editor);
    search.find('supplier');
    expect(search.replaceAll('vendor')).toMatchObject({
      ok: true,
      replacements: { replaced: 4, skipped: 0 },
    });
    sync(a, b);
    await converged(a, b);
    expect(b.editor.getTrackedChanges().filter((change) => change.kind === 'insert')).toHaveLength(
      4
    );
    expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
    sync(a, b);
    await converged(a, b);
    expect(await savedStories(b)).toEqual(original);
  } finally {
    b.close();
    a.close();
  }
});
