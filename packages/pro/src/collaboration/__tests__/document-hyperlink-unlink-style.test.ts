/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Remove link in a collaboration session takes the hyperlink character style off the text.
//
// The unlinked runs lose `w:rStyle` (ECMA-376 §17.3.2.29) with the `w:hyperlink`
// (§17.16.22). Both editors must show the text without the style, undo and redo must follow,
// and concurrent edits or a reconnect must converge.

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { reviewModule } from '../../review/review-module.ts';
import {
  readOoxmlPackage,
  serializeOoxmlPart,
  type OoxmlNode,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { strFromU8, unzipSync } from 'fflate';
import { walk, zipDocument } from './document-peer-support.ts';

let registeredDom = false;
beforeAll(() => {
  if (typeof document !== 'undefined') return;
  GlobalRegistrator.register();
  registeredDom = true;
});
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});

function source(
  body = '<w:p><w:r><w:t xml:space="preserve">Visit example today and tomorrow</w:t></w:r></w:p>'
) {
  return zipDocument(body + '<w:sectPr/>', {
    overrides:
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    documentRels:
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>',
    extraXml: {
      'word/styles.xml':
        '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/>' +
        '<w:rPr><w:u w:val="single"/></w:rPr></w:style>' +
        '<w:style w:type="character" w:styleId="Emphasis" xmlns:ext="urn:example:style">' +
        '<w:name ext:val="Hyperlink" w:val="Emphasis"/><w:rPr><w:i/></w:rPr></w:style></w:styles>',
    },
  });
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function runStyles(pkg: OoxmlPackage): string[] {
  const values: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node: OoxmlNode) => {
    if (node.kind === 'textValue' || node.localName !== 'rStyle') return;
    values.push(node.attributes.find((a) => a.localName === 'val')?.value ?? '');
  });
  return values;
}

function linkCount(pkg: OoxmlPackage): number {
  let count = 0;
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node: OoxmlNode) => {
    if (node.kind !== 'textValue' && node.localName === 'hyperlink') count += 1;
  });
  return count;
}

function bodyText(pkg: OoxmlPackage): string {
  const texts: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node: OoxmlNode) => {
    if (node.kind === 'textValue') texts.push(node.value);
  });
  return texts.join('');
}

const mainXml = (editor: DocxEditorInstance) => {
  const pkg = editor.surface!.session.currentPackage();
  return serializeOoxmlPart(pkg.parts.get(pkg.mainDocumentPart)!);
};

let room = 0;
async function mountEditor(ydoc: Y.Doc, name: string, documentId: string, initial?: Uint8Array) {
  const { createDocxEditor } = await import('@docx-editor.dev/core/editor');
  const session = await createDocumentCollaboration({
    ydoc,
    awareness: new Awareness(ydoc),
    documentId,
    identity: { actorId: name, name },
    bootstrap: initial ? { kind: 'create', document: initial } : { kind: 'join', timeoutMs: 5_000 },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: session.document,
    author: name,
    modules: [collaborationModule({ session: session.session }), reviewModule()],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
    session.destroy();
    ydoc.destroy();
  });
  return editor;
}

async function pair(initial = source()) {
  const documentId = `hyperlink-unlink-room-${(room += 1)}`;
  const leftDoc = new Y.Doc();
  const left = await mountEditor(leftDoc, 'left', documentId, initial);
  const rightDoc = new Y.Doc();
  Y.applyUpdate(rightDoc, Y.encodeStateAsUpdate(leftDoc), 'relay');
  const right = await mountEditor(rightDoc, 'right', documentId);
  const held: [Y.Doc, Uint8Array][] = [];
  let online = true;
  const forward = (target: Y.Doc) => (update: Uint8Array, origin: unknown) => {
    if (origin === 'relay') return;
    if (online) Y.applyUpdate(target, update, 'relay');
    else held.push([target, update]);
  };
  leftDoc.on('update', forward(rightDoc));
  rightDoc.on('update', forward(leftDoc));
  const settle = async () => {
    for (let round = 0; round < 5; round += 1) await new Promise((r) => setTimeout(r, 0));
  };
  return {
    left,
    right,
    settle,
    offline() {
      online = false;
    },
    async reconnect() {
      online = true;
      for (const [target, update] of held.splice(0)) Y.applyUpdate(target, update, 'relay');
      await settle();
    },
  };
}

function select(editor: DocxEditorInstance, start: number, end = start) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

function link(editor: DocxEditorInstance, start: number, end: number) {
  select(editor, start, end);
  expect(editor.exec({ type: 'insertHyperlink', href: 'https://example.com' }).ok).toBe(true);
}

function unlink(editor: DocxEditorInstance, at: number) {
  select(editor, at);
  expect(editor.exec({ type: 'removeHyperlink' })).toMatchObject({ ok: true });
}

describe('remove link in a collaboration session', () => {
  test('the peer sees the text without the style, and undo and redo follow', async () => {
    const r = await pair();
    link(r.left, 6, 13);
    await r.settle();
    expect(runStyles(r.right.surface!.session.currentPackage())).toEqual(['Hyperlink']);

    unlink(r.left, 8);
    await r.settle();
    for (const editor of [r.left, r.right]) {
      const pkg = editor.surface!.session.currentPackage();
      expect(linkCount(pkg)).toBe(0);
      expect(runStyles(pkg)).toEqual([]);
    }

    expect(r.left.exec({ type: 'undo' }).ok).toBe(true);
    await r.settle();
    expect(runStyles(r.right.surface!.session.currentPackage())).toEqual(['Hyperlink']);
    expect(linkCount(r.right.surface!.session.currentPackage())).toBe(1);

    expect(r.left.exec({ type: 'redo' }).ok).toBe(true);
    await r.settle();
    expect(runStyles(r.right.surface!.session.currentPackage())).toEqual([]);
    expect(mainXml(r.left)).toBe(mainXml(r.right));

    // Save and reopen: the peer's saved file has no link and no link style.
    const files = unzipSync(r.right.surface!.session.save());
    const saved = strFromU8(files['word/document.xml']!);
    expect(saved).not.toContain('<w:hyperlink');
    expect(saved).not.toContain('rStyle');
    const reopened = readOoxmlPackage(r.right.surface!.session.save());
    expect(reopened.ok).toBe(true);
    if (reopened.ok) expect(bodyText(reopened.package)).toBe('Visit example today and tomorrow');
  });

  test('both peers preserve extension attributes and unrelated character styles after unlink', async () => {
    const body =
      '<w:p><w:hyperlink w:anchor="a" xmlns:ext="urn:example:run">' +
      '<w:r><w:rPr><w:rStyle ext:val="Hyperlink" w:val="Emphasis"/></w:rPr><w:t>A</w:t></w:r>' +
      '<w:r><w:rPr ext:flag="keep"><w:rStyle ext:val="Emphasis" w:val="Hyperlink"/></w:rPr><w:t>B</w:t></w:r>' +
      '</w:hyperlink></w:p>';
    const r = await pair(source(body));
    unlink(r.left, 1);
    await r.settle();
    expect(mainXml(r.left)).toBe(mainXml(r.right));
    const reopened = readOoxmlPackage(r.right.surface!.session.save());
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) throw new Error(reopened.reason);
    const xml = serializeOoxmlPart(reopened.package.parts.get(reopened.package.mainDocumentPart)!);
    expect(xml).not.toContain('<w:hyperlink');
    expect(xml).toContain('w:val="Emphasis"');
    expect(xml).not.toContain('w:val="Hyperlink"');
    expect(xml).toContain('ext:flag="keep"');
  });

  test('an unlink while the peer types in the link converges', async () => {
    const r = await pair();
    link(r.left, 6, 13);
    await r.settle();
    r.offline();
    unlink(r.left, 8);
    select(r.right, 9);
    r.right.surface!.type('X');
    await r.reconnect();
    expect(mainXml(r.left)).toBe(mainXml(r.right));
    const pkg = r.left.surface!.session.currentPackage();
    expect(bodyText(pkg)).toBe('Visit exaXmple today and tomorrow');
    expect(linkCount(pkg)).toBe(0);
    expect(runStyles(pkg)).toEqual([]);
  });

  test('an unlink while the peer deletes the linked text converges', async () => {
    const r = await pair();
    link(r.left, 6, 13);
    await r.settle();
    r.offline();
    unlink(r.left, 8);
    select(r.right, 6, 13);
    r.right.surface!.deleteBackward();
    await r.reconnect();
    expect(mainXml(r.left)).toBe(mainXml(r.right));
    const pkg = r.left.surface!.session.currentPackage();
    expect(bodyText(pkg)).toBe('Visit  today and tomorrow');
    expect(linkCount(pkg)).toBe(0);
  });
});
