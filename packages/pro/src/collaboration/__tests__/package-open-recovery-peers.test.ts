/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A package that opens only because the reader tolerates it is the same document for every
// participant: an unreadable custom XML data part stays bytes (ECMA-376 Part 1, 15.2.5), and a
// main part stored in another letter case resolves by ASCII case-insensitive name matching
// (Part 2, 6.2.2.3). A room created from it converges through concurrent edits, undo, a
// deletion beside a remote edit, a rejoin, and save and reopen.
import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { readOoxmlPackage, canonicalOoxmlFingerprint } from '@docx-editor.dev/core/store';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const ITEM = '<root><a>Alpha & Omega</a></root>';

function fixture(): Uint8Array {
  const paragraph = (id: string, text: string) =>
    `<w:p w14:paraId="${id}" w14:textId="${id}"><w:r><w:t>${text}</w:t></w:r></w:p>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'Word/_rels/Document.xml.rels': strToU8(
      `<Relationships xmlns="${PKG}"><Relationship Id="rIdX" Type="${R}/customXml" Target="../customXml/item1.xml"/></Relationships>`
    ),
    'Word/Document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>` +
        paragraph('11111111', 'Alpha paragraph') +
        paragraph('22222222', 'Bravo paragraph') +
        paragraph('33333333', 'Charlie paragraph') +
        '<w:sectPr/></w:body></w:document>'
    ),
    'customXml/item1.xml': strToU8(ITEM),
  });
}

async function peer(name: string, host?: { ydoc: Y.Doc }) {
  const ydoc = new Y.Doc(),
    awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'package-open-recovery',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: fixture() },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    modules: [collaborationModule({ session: room.session })],
  });
  return {
    ydoc,
    editor,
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

function opened(bytes: Uint8Array) {
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw new Error(`${loaded.reason} ${loaded.detail ?? ''}`);
  return loaded.package;
}

/** Both peers save the same main part, and each saved file keeps the custom XML bytes. */
async function verify(a: Peer, b: Peer): Promise<Uint8Array> {
  const left = new Uint8Array(await a.editor.save());
  const right = new Uint8Array(await b.editor.save());
  const [l, r] = [opened(left), opened(right)];
  expect(canonicalOoxmlFingerprint(l.parts.get(l.mainDocumentPart)!)).toBe(
    canonicalOoxmlFingerprint(r.parts.get(r.mainDocumentPart)!)
  );
  for (const saved of [left, right]) {
    expect(strFromU8(unzipSync(saved)['customXml/item1.xml']!)).toBe(ITEM);
    expect(opened(saved).unreadParts).toEqual([
      { partName: '/customXml/item1.xml', reason: 'parse-error', role: 'custom-xml' },
    ]);
  }
  return left;
}

function at(client: Peer, paragraph: number, offset: number) {
  const surface = client.editor.surface!;
  const paragraphId = surface.session.paragraphIds()[paragraph]!;
  surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
  return paragraphId;
}

function typeAt(client: Peer, paragraph: number, offset: number, text: string) {
  at(client, paragraph, offset);
  expect(client.editor.exec({ type: 'insertText', text })).toMatchObject({
    ok: true,
    changed: true,
  });
}

test('two editors converge on a package with an unreadable store and case-mismatched names', async () => {
  const a = await peer('Alice'),
    b = await peer('Bob', a);
  let rejoined: Peer | undefined;
  let reopened: ReturnType<typeof createDocxEditor> | undefined;
  try {
    for (const client of [a, b])
      expect(client.editor.surface!.session.bodyText()).toContain('Bravo paragraph');

    // Concurrent edits in different paragraphs.
    typeAt(a, 0, 0, 'A ');
    typeAt(b, 1, 0, 'B ');
    sync(a, b);
    await verify(a, b);

    // Undo on one side.
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    await verify(a, b);

    // A deletion of a whole paragraph's text while the other participant types in it.
    const surface = a.editor.surface!;
    const paragraphId = surface.session.paragraphIds()[2]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 'Charlie paragraph'.length },
    });
    expect(a.editor.exec({ type: 'deleteText' })).toMatchObject({ ok: true });
    typeAt(b, 2, 7, ' edited');
    sync(a, b);
    await verify(a, b);

    rejoined = await peer('Rejoined', a);
    sync(a, rejoined);
    const saved = await verify(a, rejoined);

    // Save and reopen outside the room.
    reopened = createDocxEditor({ container: document.createElement('div'), document: saved });
    const again = new Uint8Array(await reopened.save());
    expect(strFromU8(unzipSync(again)['customXml/item1.xml']!)).toBe(ITEM);
    expect(opened(again).mainDocumentPart).toBe('/word/document.xml');
  } finally {
    reopened?.destroy();
    rejoined?.destroy();
    b.destroy();
    a.destroy();
  }
});
