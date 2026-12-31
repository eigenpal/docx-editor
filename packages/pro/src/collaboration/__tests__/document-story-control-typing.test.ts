/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants type beside and inside one inline content control (`w:sdt`, CT_SdtRun,
// ECMA-376 Part 1 §17.5.2.31) in a header at the same time.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('story-control-typing', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const FILE = zipDocument(
  `<w:p>${run('Body')}</w:p><w:sectPr><w:headerReference w:type="default" r:id="rHeader"/></w:sectPr>`,
  {
    overrides:
      '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rHeader" Type="${R}/header" Target="header1.xml"/></Relationships>`,
    extraXml: {
      'word/header1.xml':
        `<w:hdr xmlns:w="${W}"><w:p>${run('ab')}<w:sdt><w:sdtPr><w:text/></w:sdtPr>` +
        `<w:sdtContent>${run('cd')}</w:sdtContent></w:sdt>${run('ef')}</w:p></w:hdr>`,
    },
  }
);

test('text beside and inside a header control merges, and undo takes back only its own', async () => {
  const peers = await harness.pair(FILE);
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      fonts: [],
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    const command = { type: 'editHeaderFooter', position: 'header', sectionIndex: 0 } as const;
    expect(editor.exec(command).ok).toBe(true);
    return editor;
  }) as [Editor, Editor];
  const type = (editor: Editor, offset: number, text: string) => {
    const point = { paragraphId: editor.findMatches('ab')[0]!.blockId, offset };
    editor.surface!.setSelection({ anchor: point, head: point });
    expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
  };
  const converged = (header: string) => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    for (const editor of [alice, bob]) expect(editor.findMatches(header)).toHaveLength(1);
  };

  peers.pause();
  type(alice, 0, 'X');
  type(alice, 7, 'Y');
  type(bob, 3, 'Z');
  peers.resume();
  converged('XabcZdefY');
  while (alice.exec({ type: 'undo' }).ok && alice.findMatches('Xab').length > 0);
  converged('abcZdef');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  expect(bob.findMatches('cd')).toHaveLength(1);
});
