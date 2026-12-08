/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The `updateFields` command writes computed REF results (ECMA-376 Part 1, §17.16.5.51) into
// the field result runs (`w:fldChar`, §17.16.18). Two collaborating editors must converge on
// that write through concurrent typing, undo, redo, a concurrent edit of the bookmark target,
// reconnect, and save and reopen. After an undo of a PAGEREF (§17.16.5.45) update, editors that saw
// the original result paint and save it again. A peer that reconnects after a target move, a save, and an
// undo paints and saves what the other peer does.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { strFromU8, unzipSync } from 'fflate';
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

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner: string) => `<w:p>${inner}</w:p>`;
const refField = (target: string, cached: string) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  `<w:r><w:instrText xml:space="preserve"> REF ${target} </w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  run(cached) +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const fixture = zipDocument(
  para(`<w:bookmarkStart w:id="1" w:name="Target"/>${run('New title')}<w:bookmarkEnd w:id="1"/>`) +
    para(`${run('See ')}${refField('Target', 'Old title')}`) +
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
    documentId: 'field-update',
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

function caret(peer: Peer, index: number, offset: number) {
  const surface = peer.editor.surface!;
  const point = { paragraphId: surface.session.paragraphIds()[index]!, offset };
  surface.setSelection({ anchor: point, head: point });
}

test('a field update converges through typing, undo, redo, reconnect, and reopen', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);

  caret(a, 1, 5);
  caret(b, 2, 4);
  expect(a.editor.exec({ type: 'updateFields' }).ok).toBe(true);
  expect(b.editor.exec({ type: 'insertText', text: ' more' }).ok).toBe(true);
  sync(a, b);
  const after = await converged(a, b);
  expect(after).not.toContain('Old title');
  expect(after).toContain('Body more words');

  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  const undone = await converged(a, b);
  expect(undone).toContain('Old title');
  expect(undone).toContain('Body more words');

  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  const redone = await converged(a, b);
  expect(redone).not.toContain('Old title');

  const saved = new Y.Doc();
  Y.applyUpdate(saved, Y.encodeStateAsUpdate(b.ydoc));
  b.destroy();
  opened.splice(opened.indexOf(b.destroy), 1);
  const reconnected = await peer('Bob', { ydoc: saved });
  saved.destroy();
  expect(await converged(a, reconnected)).toBe(redone);

  const reopened = await peer('Carol', undefined, new Uint8Array(await a.editor.save()));
  expect(await converged(a, reopened)).toBe(redone);
});

test('an update and a concurrent deletion of the field converge', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  caret(a, 1, 5);
  expect(a.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  // Bob deletes the whole second paragraph, field included.
  const surface = b.editor.surface!;
  const id = surface.session.paragraphIds()[1]!;
  surface.setSelection({
    anchor: { paragraphId: id, offset: 0 },
    head: { paragraphId: surface.session.paragraphIds()[2]!, offset: 0 },
  });
  expect(b.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  sync(a, b);
  const after = await converged(a, b);
  expect(after).not.toContain('Old title');
  expect(after).toContain('Body words');
});

const stalePageReference = zipDocument(
  para(`${run('Page ')}${refField('Target', '99').replace(' REF ', ' PAGEREF ')}`) +
    `<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:bookmarkStart w:id="1" w:name="Target"/>${run('Target')}<w:bookmarkEnd w:id="1"/></w:p>`
);

function painted(peer: Peer) {
  peer.editor.surface!.layout();
  return /Page (\d+)/.exec(peer.container.querySelector('.docx-pages')!.textContent ?? '')![1];
}

test('both peers paint and save the restored PAGEREF result after undo and redo', async () => {
  const a = await peer('Alice', undefined, stalePageReference);
  const b = await peer('Bob', a, stalePageReference);
  const expectBoth = async (value: string) => {
    for (const peer of [a, b]) expect(painted(peer)).toBe(value);
    expect(await converged(a, b)).toContain(
      `<w:t>${value}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>`
    );
    // The saves wrote no other result.
    sync(a, b);
    for (const peer of [a, b]) expect(painted(peer)).toBe(value);
  };
  // The stored 99 is not the computed page 2, so both peers paint 99.
  await expectBoth('99');

  caret(a, 0, 6);
  expect(a.editor.exec({ type: 'updateFields' }).ok).toBe(true);
  sync(a, b);
  await expectBoth('2');

  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  await expectBoth('99');

  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  await expectBoth('2');
});

test("a late joiner's save replaces the page number restored by the author's undo", async () => {
  const author = await peer('Alice', undefined, stalePageReference);
  expect(painted(author)).toBe('99');
  caret(author, 0, 6);
  expect(author.editor.exec({ type: 'updateFields' }).ok).toBe(true);
  expect(painted(author)).toBe('2');

  const joiner = await peer('Dave', author);
  expect(painted(joiner)).toBe('2');
  expect(author.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(author, joiner);
  expect([painted(author), painted(joiner)]).toEqual(['99', '2']);

  const savedXml = async (peer: Peer) =>
    strFromU8(unzipSync(new Uint8Array(await peer.editor.save()))['word/document.xml']!);
  expect(await savedXml(author)).toContain('<w:t>99</w:t>');
  expect(await savedXml(joiner)).toContain('<w:t>2</w:t>');
  sync(author, joiner);
  expect([painted(author), painted(joiner)]).toEqual(['2', '2']);
  expect(await converged(author, joiner)).toContain('<w:t>2</w:t>');
});

// A peer that reconnects receives the target move, the save refresh, and the undo in one update,
// so it never lays out the moved page. It must still paint and save what the other peer does.
test('a peer that reconnects after a target move, a save, and an undo agrees', async () => {
  const bytes = zipDocument(
    para(`${run('Page ')}${refField('Target', '1').replace(' REF ', ' PAGEREF ')}`) +
      para(run('Middle')) +
      `<w:p><w:bookmarkStart w:id="1" w:name="Target"/>${run('Target')}<w:bookmarkEnd w:id="1"/></w:p>`
  );
  const a = await peer('Alice', undefined, bytes);
  const b = await peer('Bob', a, bytes);
  expect([painted(a), painted(b)]).toEqual(['1', '1']);

  // Bob is offline. Alice moves the target to page 2, saves, and undoes the move.
  caret(a, 2, 0);
  a.editor.surface!.insertPageBreak();
  expect(painted(a)).toBe('2');
  const saved = strFromU8(unzipSync(new Uint8Array(await a.editor.save()))['word/document.xml']!);
  expect(saved).toContain('<w:t>2</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>');
  expect(painted(a)).toBe('2');
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(painted(a)).toBe('1');

  // Bob reconnects.
  sync(a, b);
  expect([painted(a), painted(b)]).toEqual(['1', '1']);
  const xml = await converged(a, b);
  expect(xml).toContain('<w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>');
  sync(a, b);
  expect([painted(a), painted(b)]).toEqual(['1', '1']);
});
