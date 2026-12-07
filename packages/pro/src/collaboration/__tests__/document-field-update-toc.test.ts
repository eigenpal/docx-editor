/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A document update (`updateFields` with the `document` scope) also rebuilds a table of
// contents (TOC field, ECMA-376 Part 1, §17.16.5.68) that has no cached result and is marked
// `w:dirty` (§17.16.18), in a `w:docPartObj` content control (§17.5.2.13). Two collaborating
// editors converge through concurrent typing, undo, redo, a concurrent deletion of the table,
// reconnect, and save and reopen.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  canonicalOoxmlFingerprint,
  paragraphTextOf,
  readOoxmlPackage,
  serializeOoxmlPart,
} from '@docx-editor.dev/core/store';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { zipDocument } from './document-peer-support.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STYLES = {
  overrides:
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>',
  extraXml: {
    'word/styles.xml':
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Heading1">` +
      '<w:name w:val="heading 1"/></w:style></w:styles>',
  },
};
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const heading = (text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run(text)}</w:p>`;
const fixture = zipDocument(
  '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/>' +
    '<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>' +
    `<w:p>${run('Contents')}</w:p>` +
    '<w:p><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r>' +
    '<w:r><w:instrText xml:space="preserve">TOC \\o "1-1" \\h \\z \\u</w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
    '</w:sdtContent></w:sdt>' +
    heading('Introduction') +
    `<w:p>${run('Body words')}</w:p>` +
    heading('Summary'),
  STYLES
);

const opened: (() => void)[] = [];
afterEach(() => {
  for (const destroy of opened.splice(0)) destroy();
});

async function peer(name: string, host?: { ydoc: Y.Doc }, bytes: Uint8Array = fixture) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'field-update-toc',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: bytes },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    modules: [collaborationModule({ session: room.session })],
    author: name,
  });
  const destroy = () => {
    editor.destroy();
    container.remove();
    room.destroy();
    awareness.destroy();
    ydoc.destroy();
  };
  opened.push(destroy);
  return { ydoc, editor, container, destroy };
}
type Peer = Awaited<ReturnType<typeof peer>>;

function sync(a: Peer, b: Peer) {
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
}

async function converged(a: Peer, b: Peer): Promise<string> {
  const xml = async (peer: Peer) => {
    const loaded = readOoxmlPackage(new Uint8Array(await peer.editor.save()));
    if (!loaded.ok) throw new Error(loaded.reason);
    const main = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
    return { fingerprint: canonicalOoxmlFingerprint(main), xml: serializeOoxmlPart(main) };
  };
  const [left, right] = [await xml(a), await xml(b)];
  expect(left.fingerprint).toBe(right.fingerprint);
  return left.xml;
}

function caretAt(peer: Peer, text: string, offset: number) {
  const surface = peer.editor.surface!;
  const paragraphId = surface.session
    .paragraphIds()
    .find((id) => paragraphTextOf(surface.session.part(), id) === text)!;
  surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

/** The TOC rows: hyperlinks to the `_Toc` bookmarks that the rebuild writes. */
const rows = (xml: string) => xml.match(/w:anchor="_Toc/g)?.length ?? 0;

test('a document update that builds the TOC converges through typing, undo, redo, and reopen', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  expect(a.editor.snapshot().fieldUpdate?.requested).toBe(true);
  expect(b.editor.snapshot().fieldUpdate?.requested).toBe(true);

  caretAt(b, 'Body words', 4);
  expect(a.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  expect(b.editor.exec({ type: 'insertText', text: ' more' }).ok).toBe(true);
  sync(a, b);
  const after = await converged(a, b);
  expect(rows(after)).toBe(2);
  expect(after).toContain('Body more words');

  // One undo step takes back the whole update on both sides, and Bob's words stay.
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  const undone = await converged(a, b);
  expect(rows(undone)).toBe(0);
  expect(undone).toContain('Body more words');

  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  const redone = await converged(a, b);
  expect(rows(redone)).toBe(2);

  const saved = new Y.Doc();
  Y.applyUpdate(saved, Y.encodeStateAsUpdate(b.ydoc));
  b.destroy();
  opened.splice(opened.indexOf(b.destroy), 1);
  const reconnected = await peer('Bob', { ydoc: saved });
  saved.destroy();
  expect(await converged(a, reconnected)).toBe(redone);

  const reopened = await peer('Carol', undefined, new Uint8Array(await a.editor.save()));
  expect(await converged(a, reopened)).toBe(redone);
  // The update keeps the request flag in the file, so the reopened copy still asks.
  expect(reopened.editor.snapshot().fieldUpdate?.requested).toBe(true);
});

test('a document update and a concurrent removal of the TOC converge', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  expect(a.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  expect(b.editor.exec({ type: 'removeToc' }).ok).toBe(true);
  sync(a, b);
  const after = await converged(a, b);
  expect(after).toContain('Body words');
  expect(after).toContain('Summary');
});

test('a heading renamed while the other participant updates converges', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  caretAt(b, 'Summary', 7);
  expect(b.editor.exec({ type: 'insertText', text: ' notes' }).ok).toBe(true);
  expect(a.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  sync(a, b);
  const after = await converged(a, b);
  expect(after).toContain('Summary notes');
});

test('the updating participant keeps the selection, and undo restores it while the other edits', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  caretAt(a, 'Body words', 4);
  caretAt(b, 'Summary', 7);
  const before = a.editor.surface!.state().selection;
  // Alice right-clicks the table of contents and closes the menu: the caret stays in the body,
  // and the rebuild must not take it to the table.
  const surface = a.editor.surface!;
  const contents = surface.session
    .paragraphIds()
    .find((id) => paragraphTextOf(surface.session.part(), id) === 'Contents')!;
  a.container
    .querySelector(`[data-paragraph-id="${contents}"]`)!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  expect(a.editor.snapshot().tocContext).not.toBeNull();
  expect(surface.state().selection).toEqual(before);

  expect(a.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  expect(a.editor.surface!.state().selection).toEqual(before);
  expect(b.editor.exec({ type: 'insertText', text: ' notes' }).ok).toBe(true);
  sync(a, b);
  const after = await converged(a, b);
  expect(rows(after)).toBe(2);
  expect(a.editor.surface!.state().selection).toEqual(before);

  // Undo returns Alice to her own caret, not to the table of contents, and Bob's words stay.
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(a.editor.surface!.state().selection).toEqual(before);
  sync(a, b);
  const undone = await converged(a, b);
  expect(rows(undone)).toBe(0);
  expect(undone).toContain('Summary notes');
  expect(a.editor.surface!.state().selection).toEqual(before);
});
