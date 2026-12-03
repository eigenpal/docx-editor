/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Row moves next to a vertical merge (`w:vMerge`, CT_VMerge, ECMA-376 Part 1, 17.4.84)
// between two editors: a selection that takes part of the merge is refused on the mover's
// side and sends nothing; a selection of every merged row moves them as one, the other
// editor's typing in a moved row survives, and the merge survives save and reopen.

import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { paragraphTextOf, readOoxmlPackage, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { zipDocument } from './document-peer-support.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (text: string, tcPr = '') =>
  `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}${p(text)}</w:tc>`;
const TABLE =
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr>${tc('A1')}${tc('A2')}</w:tr>` +
  `<w:tr>${tc('B1', '<w:vMerge w:val="restart"/>')}${tc('B2')}</w:tr>` +
  `<w:tr>${tc('', '<w:vMerge/>')}${tc('C2')}</w:tr>` +
  `<w:tr>${tc('D1')}${tc('D2')}</w:tr></w:tbl>`;
const DOC = zipDocument(p('before') + TABLE + p('after') + '<w:sectPr/>');

const destroyers: Array<() => void> = [];
afterEach(() => {
  for (const destroy of destroyers.splice(0)) destroy();
});

async function peer(name: string, host?: { ydoc: Y.Doc }) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'move-merged-rows',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: DOC },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    modules: [collaborationModule({ session: room.session })],
  });
  destroyers.push(() => {
    editor.destroy();
    container.remove();
    room.destroy();
    awareness.destroy();
    ydoc.destroy();
  });
  return { ydoc, editor };
}
type Peer = Awaited<ReturnType<typeof peer>>;

function sync(a: Peer, b: Peer): void {
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
}

const texts = (client: Peer): string[] => {
  const session = client.editor.surface!.session;
  return session.paragraphIds().map((id) => paragraphTextOf(session.part(), id) ?? '');
};

function paragraphOf(client: Peer, text: string): string {
  const session = client.editor.surface!.session;
  const id = session.paragraphIds().find((each) => paragraphTextOf(session.part(), each) === text);
  if (!id) throw new Error(`no paragraph ${text}`);
  return id;
}

function select(client: Peer, from: string, to = from): void {
  const anchor = { paragraphId: paragraphOf(client, from), offset: 0 };
  const head = { paragraphId: paragraphOf(client, to), offset: 1 };
  expect(client.editor.surface!.setSelection({ anchor, head })).not.toBe(false);
}

const ORIGINAL = ['before', 'A1', 'A2', 'B1', 'B2', '', 'C2', 'D1', 'D2', 'after'];

describe('row moves beside a vertical merge between two editors', () => {
  test('part of the merge is refused and sends nothing', async () => {
    const alice = await peer('alice');
    const bob = await peer('bob', alice);
    select(alice, 'C2');
    const result = alice.editor.exec({ type: 'moveRow', direction: 'up' });
    expect(result).toMatchObject({ ok: false, code: 'unsupported' });
    expect(result.ok ? '' : result.reason).toContain('merged');
    sync(alice, bob);
    expect(texts(alice)).toEqual(ORIGINAL);
    expect(texts(bob)).toEqual(ORIGINAL);
  });

  test('every merged row moves as one, beside typing, and survives save and reopen', async () => {
    const alice = await peer('alice');
    const bob = await peer('bob', alice);
    // A text range from B2 to C2 takes both merged rows.
    select(alice, 'B2', 'C2');
    expect(alice.editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    // Bob types in a moved row before he sees the move.
    const c2 = bob.editor.surface!.session.paragraphIds()[6]!;
    bob.editor.surface!.setSelection({
      anchor: { paragraphId: c2, offset: 2 },
      head: { paragraphId: c2, offset: 2 },
    });
    expect(bob.editor.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    sync(alice, bob);
    const moved = ['before', 'B1', 'B2', '', 'C2!', 'A1', 'A2', 'D1', 'D2', 'after'];
    expect(texts(alice)).toEqual(moved);
    expect(texts(bob)).toEqual(moved);

    const saved = readOoxmlPackage(new Uint8Array(await bob.editor.save()));
    if (!saved.ok) throw new Error(saved.reason);
    const xml = serializeOoxmlPart(saved.package.parts.get(saved.package.mainDocumentPart)!);
    expect(xml.match(/<w:vMerge w:val="restart"\/>/g)).toHaveLength(1);
    expect(xml.indexOf('w:val="restart"')).toBeLessThan(xml.indexOf('A1'));
    expect(xml.indexOf('<w:vMerge/>')).toBeLessThan(xml.indexOf('A1'));

    // Alice's undo takes back her move and keeps Bob's typing.
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    sync(alice, bob);
    const undone = ['before', 'A1', 'A2', 'B1', 'B2', '', 'C2!', 'D1', 'D2', 'after'];
    expect(texts(alice)).toEqual(undone);
    expect(texts(bob)).toEqual(undone);
  });
});
