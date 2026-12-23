/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// In All Markup, a list item after a suggested deletion shows its Original number struck and
// its Proposed number underlined. The numbers come from layout, not from shared state, so two
// collaborating editors must show the same numbers through concurrent edits, undo, redo,
// reconnect, accept, reject, and save and reopen.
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

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NUMBERING =
  `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
  '<w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>' +
  '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
const item = (text: string) =>
  '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
  `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const fixture = zipDocument(item('One') + item('Two') + item('Three') + item('Four'), {
  overrides:
    '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>',
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rIdNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
  extraXml: { 'word/numbering.xml': NUMBERING },
});

async function peer(name: string, host?: { ydoc: Y.Doc }, bytes: Uint8Array = fixture) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'list-number-changes',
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
  editor.surface!.setRevisionDisplayMode('all-markup');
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

const opened: (() => void)[] = [];
afterEach(() => {
  for (const destroy of opened.splice(0)) destroy();
});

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

/** Suggest the deletion of list item `index` whole: its text and its paragraph mark. */
function suggestDeletion(peer: Peer, index: number) {
  const surface = peer.editor.surface!;
  surface.setEditingMode('suggest');
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[index]!, offset: 0 },
    head: { paragraphId: ids[index + 1]!, offset: 0 },
  });
  surface.deleteSelection();
}

/** Each marker as shown: `2.→1.` for a changed number, `~1.` for a struck one alone. */
const shown = (peer: Peer) =>
  peer.editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'paragraph' && fragment.marker ? [fragment] : []))
    .map(({ marker }) => {
      const change = marker!.change;
      if (!change) return marker!.text;
      if (change.added === undefined) return `~${change.removed}`;
      if (change.removed === undefined) return `+${change.added}`;
      return `${change.removed}→${change.added}`;
    });

const SUGGESTED = ['~1.', '2.→1.', '3.→2.', '4.→3.'];

test('changed numbers agree through typing, undo, redo, reconnect and reopen', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);

  suggestDeletion(a, 0);
  const point = { paragraphId: b.editor.surface!.session.paragraphIds()[2]!, offset: 5 };
  b.editor.surface!.setSelection({ anchor: point, head: point });
  expect(b.editor.exec({ type: 'insertText', text: ' more' }).ok).toBe(true);
  sync(a, b);
  const suggested = await converged(a, b);
  expect(suggested).toContain('Three more');
  expect(shown(a)).toEqual(SUGGESTED);
  expect(shown(b)).toEqual(SUGGESTED);

  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).toContain('Three more');
  expect(shown(a)).toEqual(['1.', '2.', '3.', '4.']);
  expect(shown(b)).toEqual(['1.', '2.', '3.', '4.']);

  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).toBe(suggested);
  expect(shown(b)).toEqual(SUGGESTED);

  // Bob disconnects and reconnects from his own saved state.
  const saved = new Y.Doc();
  Y.applyUpdate(saved, Y.encodeStateAsUpdate(b.ydoc));
  b.destroy();
  opened.splice(opened.indexOf(b.destroy), 1);
  const reconnected = await peer('Bob', { ydoc: saved });
  saved.destroy();
  expect(await converged(a, reconnected)).toBe(suggested);
  expect(shown(reconnected)).toEqual(SUGGESTED);

  const reopened = await peer('Carol', undefined, new Uint8Array(await a.editor.save()));
  expect(shown(reopened)).toEqual(SUGGESTED);
});

test('two suggested deletions at once move the later numbers by two', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);

  suggestDeletion(a, 0);
  suggestDeletion(b, 1);
  sync(a, b);
  await converged(a, b);
  expect(shown(a)).toEqual(['~1.', '~2.', '3.→1.', '4.→2.']);
  expect(shown(b)).toEqual(shown(a));
});

test('accepting or rejecting the deletion leaves one number on each item', async () => {
  for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const) {
    const a = await peer('Alice');
    const b = await peer('Bob', a);
    suggestDeletion(a, 1);
    sync(a, b);
    expect(shown(b)).toEqual(['1.', '~2.', '3.→2.', '4.→3.']);

    b.editor.surface!.session.applyTreeOps([{ op }]);
    sync(a, b);
    await converged(a, b);
    const expected = op === 'acceptAllRevisions' ? ['1.', '2.', '3.'] : ['1.', '2.', '3.', '4.'];
    expect(shown(a)).toEqual(expected);
    expect(shown(b)).toEqual(expected);
    for (const destroy of opened.splice(0)) destroy();
  }
});

test("plain renumbered items are one viewer's setting and never reach the shared document", async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  a.editor.setRevisionMarkup({ markRenumberedListItems: false });
  const plain = ['~1.', '1.', '2.', '3.'];

  suggestDeletion(a, 0);
  sync(a, b);
  const suggested = await converged(a, b);
  expect(shown(a)).toEqual(plain);
  expect(shown(b)).toEqual(SUGGESTED);

  // Bob deletes another item at the same time that Alice undoes her deletion.
  suggestDeletion(b, 2);
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  await converged(a, b);
  expect(shown(a)).toEqual(['1.', '2.', '~3.', '3.']);
  expect(shown(b)).toEqual(['1.', '2.', '~3.', '4.→3.']);
  expect(b.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).toBe(suggested);
  expect(shown(a)).toEqual(plain);

  const reopened = await peer('Carol', undefined, new Uint8Array(await a.editor.save()));
  expect(shown(reopened)).toEqual(SUGGESTED);
  reopened.editor.setRevisionMarkup({ markRenumberedListItems: false });
  expect(shown(reopened)).toEqual(plain);

  a.editor.surface!.session.applyTreeOps([{ op: 'acceptAllRevisions' }]);
  expect(shown(a)).toEqual(['1.', '2.', '3.']);
});
