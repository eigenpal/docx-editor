/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The page colour (`w:background`, CT_Background, ECMA-376 Part 1 §17.2.1, shown by
// `w:displayBackgroundShape`, §17.15.1.26) is the same for every peer in a room. Concurrent
// edits, undo, redo, and a late join leave it and its markup in place.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('page-background-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers = new WeakMap<Editor, HTMLElement>();
afterEach(() => {
  for (const editor of editors.splice(0)) {
    containers.get(editor)?.remove();
    editor.destroy();
  }
  harness.cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const SETTINGS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';

function coloredDocument(): Uint8Array {
  const parts = unzipSync(
    zipDocument(
      '<w:p><w:r><w:t>First</w:t></w:r></w:p><w:p><w:r><w:t>Second</w:t></w:r></w:p><w:sectPr/>',
      {
        overrides:
          '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
        documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${SETTINGS}" Target="settings.xml"/></Relationships>`,
        extraXml: {
          'word/settings.xml': `<w:settings xmlns:w="${W}"><w:displayBackgroundShape/></w:settings>`,
        },
      }
    )
  );
  const xml = strFromU8(parts['word/document.xml']!);
  parts['word/document.xml'] = strToU8(
    xml.replace('<w:body>', '<w:background w:color="1F3864"/><w:body>')
  );
  return zipSync(parts);
}

function mount(document: Parameters<typeof createDocxEditor>[0]['document'], session: never) {
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  const editor = createDocxEditor({
    container,
    document,
    modules: [collaborationModule({ session })],
  });
  editors.push(editor);
  containers.set(editor, container);
  return editor;
}

function pageFill(editor: Editor): string | undefined {
  editor.surface!.layout();
  return containers
    .get(editor)!
    .querySelector<HTMLElement>('[data-docx-page-fill="dark"]')
    ?.style.getPropertyValue('--docx-page-fill');
}

function typeAtStart(editor: Editor, text: string, paragraph: number): void {
  const surface = editor.surface!;
  const paragraphs = surface.session
    .part()
    .root.children.flatMap((node) =>
      node.kind !== 'textValue' && node.localName === 'body'
        ? node.children.filter((child) => child.kind === 'paragraph')
        : []
    );
  const at = { paragraphId: paragraphs[paragraph]!.id, offset: 0 };
  surface.setSelection({ anchor: at, head: at });
  surface.type(text);
}

test('peers show one page colour through concurrent edits, undo, redo, and a late join', async () => {
  const peers = await harness.pair(coloredDocument());
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer.room.document, peer.room.session as never);
  }) as [Editor, Editor];
  const converged = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    for (const editor of [alice, bob]) expect(pageFill(editor)).toBe('#1F3864');
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    return strFromU8(unzipSync(bob.surface!.session.save())['word/document.xml']!);
  };
  converged();

  typeAtStart(alice, 'A', 0);
  typeAtStart(bob, 'B', 1);
  const edited = converged();
  expect(edited).toContain('AFirst');
  expect(edited).toContain('BSecond');
  expect(edited).toMatch(/<w:background w:color="1F3864"/);

  expect(alice.exec({ type: 'undo' })).toMatchObject({ ok: true });
  expect(converged()).not.toContain('AFirst');
  expect(alice.exec({ type: 'redo' })).toMatchObject({ ok: true });
  expect(converged()).toContain('AFirst');

  const peer = await harness.join(peers.alice, 'late-peer');
  peer.detach();
  expect(pageFill(mount(peer.room.document, peer.room.session as never))).toBe('#1F3864');
});
