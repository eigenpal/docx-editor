/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A field update in a text box (`w:txbxContent`, `CT_TxbxContent`, ECMA-376 Part 1,
// §20.4.2.38) writes the REF result (§17.16.5.51) after the `w:fldChar` separate (§17.16.18).
// Two collaborating editors converge on that write through concurrent typing in the box and in
// the body, undo, redo, a concurrent deletion of the box, reconnect, and save and reopen.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPackage,
  serializeOoxmlPart,
} from '@docx-editor.dev/core/store';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { zipDocument } from './document-peer-support.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner: string) => `<w:p>${inner}</w:p>`;
const refField = (target: string, cached: string) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  `<w:r><w:instrText xml:space="preserve"> REF ${target} </w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  run(cached) +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const textBox = (content: string) =>
  `<w:r><w:drawing xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}">` +
  '<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="4114800" cy="457200"/>' +
  '<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="504" name="Text Box 504"/>' +
  `<a:graphic><a:graphicData uri="${WPS}"><wps:wsp><wps:cNvSpPr txBox="1"/>` +
  '<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="4114800" cy="457200"/></a:xfrm>' +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>' +
  `<wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>` +
  '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

/** "Box: " is 5 characters; the field atom follows. */
const fixture = zipDocument(
  para(`<w:bookmarkStart w:id="1" w:name="Target"/>${run('New title')}<w:bookmarkEnd w:id="1"/>`) +
    para(textBox(para(`${run('Box: ')}${refField('Target', 'Old title')}`))) +
    para(run('Body words'))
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
    documentId: 'field-update-textbox',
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

/** Enter the text box and put the caret at `offset` in its paragraph. */
function caretInBox(peer: Peer, offset: number) {
  const match = peer.editor.findMatches('Box:')[0]!;
  const surface = peer.editor.surface!;
  expect(surface.setActiveScope(match.scope!)).toBe(true);
  const point = { paragraphId: match.blockId, offset };
  surface.setSelection({ anchor: point, head: point });
}

function caretInBody(peer: Peer, index: number, offset: number) {
  const surface = peer.editor.surface!;
  const point = { paragraphId: surface.session.paragraphIds()[index]!, offset };
  surface.setSelection({ anchor: point, head: point });
}

/** The saved text box story. */
const boxOf = (xml: string) => /<w:txbxContent>.*<\/w:txbxContent>/.exec(xml)?.[0] ?? '';

test('a text box field update converges through typing, undo, redo, reconnect, and reopen', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);

  caretInBox(a, 5);
  // Bob types in the same box paragraph, before the field, and then in the body.
  caretInBox(b, 0);
  expect(a.editor.exec({ type: 'updateFields' }).ok).toBe(true);
  expect(b.editor.exec({ type: 'insertText', text: 'My ' }).ok).toBe(true);
  sync(a, b);
  const after = await converged(a, b);
  expect(boxOf(after)).toContain('New title');
  expect(boxOf(after)).not.toContain('Old title');
  expect(boxOf(after)).toContain('My Box: ');

  // Undo returns only Alice's update; Bob's typing stays.
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  const undone = await converged(a, b);
  expect(boxOf(undone)).toContain('Old title');
  expect(boxOf(undone)).toContain('My Box: ');

  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  const redone = await converged(a, b);
  expect(boxOf(redone)).toContain('New title');
  expect(boxOf(redone)).not.toContain('Old title');

  // Bob reconnects from his stored state.
  const saved = new Y.Doc();
  Y.applyUpdate(saved, Y.encodeStateAsUpdate(b.ydoc));
  b.destroy();
  opened.splice(opened.indexOf(b.destroy), 1);
  const reconnected = await peer('Bob', { ydoc: saved });
  saved.destroy();
  expect(await converged(a, reconnected)).toBe(redone);

  // A save reopens with the written result.
  const reopened = await peer('Carol', undefined, new Uint8Array(await a.editor.save()));
  expect(await converged(a, reopened)).toBe(redone);
});

test('an update in the box and concurrent body typing converge', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  caretInBox(a, 5);
  caretInBody(b, 2, 4);
  expect(a.editor.exec({ type: 'updateFields' }).ok).toBe(true);
  expect(b.editor.exec({ type: 'insertText', text: ' more' }).ok).toBe(true);
  sync(a, b);
  const after = await converged(a, b);
  expect(boxOf(after)).toContain('New title');
  expect(after).toContain('Body more words');
});

test('an update in the box and a concurrent deletion of the box converge', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  caretInBox(a, 5);
  expect(a.editor.exec({ type: 'updateFields' }).ok).toBe(true);
  // Bob deletes the paragraph that holds the box.
  const surface = b.editor.surface!;
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[1]!, offset: 0 },
    head: { paragraphId: ids[2]!, offset: 0 },
  });
  expect(b.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  sync(a, b);
  const after = await converged(a, b);
  expect(after).not.toContain('Old title');
  expect(after).toContain('Body words');
});

test('a peer in view mode cannot update the box field', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  caretInBox(b, 5);
  expect(b.editor.exec({ type: 'setEditingMode', mode: 'viewing' }).ok).toBe(true);
  expect(b.editor.exec({ type: 'updateFields' }).ok).toBe(false);
  sync(a, b);
  expect(boxOf(await converged(a, b))).toContain('Old title');
});
