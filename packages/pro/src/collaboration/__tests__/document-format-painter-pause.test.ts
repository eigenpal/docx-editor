/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A format painter paint that waits for the multi-click interval still lands when a peer edits
// during the pause, and both peers converge on it.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { mainPart, packageFingerprint } from './document-support.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STYLES =
  `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
  '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/>' +
  '</w:rPr></w:rPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
  '</w:styles>';
const MARGIN = 72;

const harness = createPeerHarness('format-painter-pause', { offlineEditing: true });
const editors: DocxEditorInstance[] = [],
  containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

function mount(peer: Peer, author: string) {
  peer.detach();
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    author,
    modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: 100,
      top: 50,
      right: 1100,
      bottom: 1050,
      width: 1000,
      height: 1000,
      x: 100,
      y: 50,
    }),
  });
  return { editor, pages };
}

const pointer = (type: string, x: number, y: number): PointerEvent =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: 100 + MARGIN + x,
    clientY: 50 + MARGIN + y,
  });

test('a peer edit during the pause does not cancel a waiting click paint', async () => {
  const body =
    '<w:p><w:r><w:t xml:space="preserve">plain</w:t></w:r></w:p>' +
    '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">second line here</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t xml:space="preserve">third</w:t></w:r></w:p><w:sectPr/>';
  const pair = await harness.pair(
    zipDocument(body, {
      overrides:
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
      documentRels:
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>',
      extraXml: { 'word/styles.xml': STYLES },
    })
  );
  const alice = mount(pair.alice, 'Alice');
  const bob = mount(pair.bob, 'Bob');
  const ids = alice.editor.surface!.session.paragraphIds();
  alice.editor.surface!.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 0 },
    head: { paragraphId: ids[0]!, offset: 3 },
  });
  alice.editor.surface!.formatPainter.press();
  alice.pages.dispatchEvent(pointer('pointerdown', 40, 25));
  document.dispatchEvent(pointer('pointerup', 40, 25));
  // Bob types in the third paragraph during Alice's pause.
  const bobIds = bob.editor.surface!.session.paragraphIds();
  bob.editor.surface!.setSelection({
    anchor: { paragraphId: bobIds[2]!, offset: 5 },
    head: { paragraphId: bobIds[2]!, offset: 5 },
  });
  bob.editor.surface!.type('!');
  pair.bob.room.session.flushPendingJournals();
  await new Promise((resolve) => setTimeout(resolve, 600));
  pair.alice.room.session.flushPendingJournals();
  pair.bob.room.session.flushPendingJournals();
  expect(packageFingerprint(alice.editor.surface!.session.currentPackage())).toBe(
    packageFingerprint(bob.editor.surface!.session.currentPackage())
  );
  const xml = serializeOoxmlPart(mainPart(bob.editor.surface!.session.currentPackage()));
  expect(xml).toContain('third!');
  expect(xml).toContain('<w:b w:val="0"/>');
  expect(alice.editor.surface!.formatPainter.state().mode).toBe('off');
});
