/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The font setup report is local to each editor of a collaboration session.
//
// Two editors share a document whose text names a family (`w:rFonts`, `CT_Fonts`, ECMA-376
// Part 1, §17.3.2.26) that has no font file. Each editor reports `font.missing` once. An edit
// that the other participant receives repeats no report, and the documents converge.

import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint, readOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createDocumentCollaboration } from '../document-session.ts';
import { zipDocument } from './document-peer-support.ts';

setDefaultTimeout(60_000);

let registeredDom = false;
beforeAll(() => {
  if (typeof document !== 'undefined') return;
  GlobalRegistrator.register();
  registeredDom = true;
});
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});

const fixture = zipDocument(
  '<w:p><w:r><w:rPr><w:rFonts w:ascii="Aptos" w:hAnsi="Aptos"/></w:rPr><w:t>Shared text</w:t></w:r></w:p>' +
    '<w:sectPr/>'
);

async function peer(name: string, host?: { ydoc: Y.Doc }) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'font-setup-warning-editors',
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
    modules: [collaborationModule({ session: room.session })],
  });
  const missing: string[] = [];
  editor.on('diagnostic', (event) => {
    if (event.kind === 'font.failed' && event.code === 'font.missing') missing.push(event.code);
  });
  editor.surface!.layout();
  return {
    ydoc,
    room,
    editor,
    awareness,
    missing,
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
  a.editor.surface!.layout();
  b.editor.surface!.layout();
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 20; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function fingerprint(one: Peer): Promise<string> {
  const result = readOoxmlPackage(new Uint8Array(await one.editor.save()));
  if (!result.ok) throw new Error(result.reason);
  return canonicalOoxmlFingerprint(result.package.parts.get(result.package.mainDocumentPart)!);
}

test('each editor of a session reports missing fonts once, and shares nothing about them', async () => {
  const alice = await peer('Alice');
  const bob = await peer('Bob', alice);
  try {
    sync(alice, bob);
    await settle();
    expect(alice.missing).toEqual(['font.missing']);
    expect(bob.missing).toEqual(['font.missing']);

    expect(alice.editor.exec({ type: 'insertText', text: 'A' }).ok).toBe(true);
    sync(alice, bob);
    await settle();
    expect(bob.editor.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
    sync(alice, bob);
    await settle();
    // The edits and the received edits repeat no report.
    expect(alice.missing).toHaveLength(1);
    expect(bob.missing).toHaveLength(1);
    expect(await fingerprint(bob)).toBe(await fingerprint(alice));
    // The report is local: no awareness field carries it.
    for (const state of alice.awareness.getStates().values())
      expect(JSON.stringify(state)).not.toContain('font');
  } finally {
    bob.close();
    alice.close();
  }
});
