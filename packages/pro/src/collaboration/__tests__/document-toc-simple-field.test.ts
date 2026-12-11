/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A table of contents written as a simple field (`w:fldSimple`, §17.16.19, instruction `TOC`,
// §17.16.5.68). A refresh rewrites it as a complex field (`w:fldChar`, §17.16.18) that spans
// the generated rows. Two collaborating editors must converge on that rewrite through typing
// beside it, undo, redo, reconnect, save and reopen, and a concurrent removal.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  canonicalOoxmlFingerprint,
  detectBodyTocs,
  readOoxmlPackage,
  serializeOoxmlPart,
} from '@docx-editor.dev/core/store';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { zipDocument } from './document-peer-support.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${inner}</w:p>`;
const fixture = zipDocument(
  para(run('Before')) +
    para(`<w:fldSimple w:instr=" TOC \\o &quot;1-1&quot; \\h ">${run('Contents')}</w:fldSimple>`) +
    para(run('Alpha'), 'Heading1') +
    para(run('Body words')) +
    para(run('Beta'), 'Heading1')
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
    documentId: 'toc-simple-field',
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
  return { ydoc, editor, destroy };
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

function caret(peer: Peer, text: string, offset: number) {
  const surface = peer.editor.surface!;
  const index = surface.session.bodyText().split('\n').indexOf(text);
  const point = { paragraphId: surface.session.paragraphIds()[index]!, offset };
  surface.setSelection({ anchor: point, head: point });
}

const tocs = (peer: Peer) => detectBodyTocs(peer.editor.surface!.session.part()).length;

test('a refreshed simple-field TOC converges through typing, undo, redo and reconnect', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  expect(tocs(b)).toBe(1);

  caret(b, 'Body words', 4);
  expect(a.editor.exec({ type: 'refreshToc', mode: 'entire' })).toEqual({
    ok: true,
    changed: true,
  });
  expect(b.editor.exec({ type: 'insertText', text: ' more' }).ok).toBe(true);
  sync(a, b);
  const after = await converged(a, b);
  expect(after).not.toContain('fldSimple');
  expect(after).toContain('fldCharType="begin"');
  expect(after).toContain('Body more words');
  expect(tocs(a)).toBe(1);
  expect(tocs(b)).toBe(1);

  // The peer refreshes the rewritten field as an ordinary complex field.
  expect(b.editor.exec({ type: 'refreshToc', mode: 'entire' }).ok).toBe(true);
  sync(a, b);
  await converged(a, b);

  expect(b.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  const undone = await converged(a, b);
  expect(undone).toContain('fldSimple');
  expect(undone).toContain('Body more words');
  expect(tocs(b)).toBe(1);

  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  const redone = await converged(a, b);
  expect(redone).not.toContain('fldSimple');

  const saved = new Y.Doc();
  Y.applyUpdate(saved, Y.encodeStateAsUpdate(b.ydoc));
  b.destroy();
  opened.splice(opened.indexOf(b.destroy), 1);
  const reconnected = await peer('Bob', { ydoc: saved });
  saved.destroy();
  expect(await converged(a, reconnected)).toBe(redone);

  const reopened = await peer('Carol', undefined, new Uint8Array(await a.editor.save()));
  expect(await converged(a, reopened)).toBe(redone);
  expect(tocs(reopened)).toBe(1);
});

test('a refresh and a removal of the same simple-field TOC converge', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  expect(a.editor.exec({ type: 'refreshToc', mode: 'entire' }).ok).toBe(true);
  expect(b.editor.exec({ type: 'removeToc' })).toEqual({ ok: true, changed: true });
  sync(a, b);
  const after = await converged(a, b);
  expect(after).not.toContain('fldSimple');
  expect(after).toContain('Body words');
  expect(tocs(a)).toBe(tocs(b));
});
