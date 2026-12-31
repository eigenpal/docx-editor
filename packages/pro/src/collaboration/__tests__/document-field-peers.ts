/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { expect } from 'bun:test';
import * as Y from 'yjs';
import { strFromU8, unzipSync } from 'fflate';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor, type EditorModule } from '@docx-editor.dev/core/editor';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPackage,
  serializeOoxmlPart,
} from '@docx-editor.dev/core/store';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { zipDocument } from './document-peer-support.ts';

export const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
export const para = (inner: string) => `<w:p>${inner}</w:p>`;
export const refField = (target: string, cached: string) =>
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

const opened = new Set<() => void>();
export function closePeers() {
  for (const destroy of opened) destroy();
  opened.clear();
}

export async function peer(
  name: string,
  host?: { ydoc: Y.Doc },
  bytes: Uint8Array = fixture,
  fieldDate?: Date,
  clientId?: number,
  modules: readonly EditorModule[] = []
) {
  const ydoc = new Y.Doc();
  if (clientId !== undefined) ydoc.clientID = clientId;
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
    fieldDate,
    modules: [...modules, collaborationModule({ session: room.session })],
    author: name,
  });
  const destroy = () => {
    opened.delete(destroy);
    editor.destroy();
    container.remove();
    room.destroy();
    awareness.destroy();
    ydoc.destroy();
  };
  opened.add(destroy);
  return { ydoc, awareness, session: room.session, editor, container, destroy };
}
export type Peer = Awaited<ReturnType<typeof peer>>;

export function sync(a: Peer, b: Peer) {
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
}

export async function converged(a: Peer, b: Peer): Promise<string> {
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

export function caret(peer: Peer, index: number, offset: number) {
  const surface = peer.editor.surface!;
  const point = { paragraphId: surface.session.paragraphIds()[index]!, offset };
  surface.setSelection({ anchor: point, head: point });
}

/** The text of saved XML, without its tags. */
export const plainText = (xml: string): string => xml.split(/<[^>]*>/).join('');

export const savedXml = async (peer: Peer) =>
  strFromU8(unzipSync(new Uint8Array(await peer.editor.save()))['word/document.xml']!);

/** A peer that opens a room from stored state, as a server loads a persisted room. */
export function stored(state: Uint8Array): { ydoc: Y.Doc } {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, state);
  opened.add(() => ydoc.destroy());
  return { ydoc };
}

export const scalar = (code: string, result: string) =>
  '<w:fldSimple w:instr="' + code + '">' + run(result) + '</w:fldSimple>';
export const instruction = (s: string) =>
  '<w:r><w:instrText xml:space="preserve">' + s + '</w:instrText></w:r>';
export const updateDocument = { type: 'updateFields', scope: 'document' } as const;
