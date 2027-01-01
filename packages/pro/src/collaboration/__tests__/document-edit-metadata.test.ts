/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, type Peer, R, REL, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('editing-metadata', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

function attach(peer: Peer): Editor {
  peer.detach();
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: peer.room.document,
    fonts: [],
    modules: [collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  return editor;
}

const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const input = zipDocument(
  '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r w:rsidR="000A1234"><w:t>Cherry</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr>' +
    '<w:r><w:t>Peach</w:t></w:r></w:p>',
  {
    overrides:
      '<Override PartName="/word/settings.xml" ContentType="' +
      TYPE +
      'settings+xml"/>' +
      '<Override PartName="/word/numbering.xml" ContentType="' +
      TYPE +
      'numbering+xml"/>',
    documentRels:
      '<Relationships xmlns="' +
      REL +
      '"><Relationship Id="rIdS" Type="' +
      R +
      '/settings" Target="settings.xml"/>' +
      '<Relationship Id="rIdN" Type="' +
      R +
      '/numbering" Target="numbering.xml"/></Relationships>',
    extraXml: {
      'word/settings.xml':
        '<w:settings xmlns:w="' + W + '"><w:proofState w:grammar="clean"/></w:settings>',
      'word/numbering.xml':
        '<w:numbering xmlns:w="' +
        W +
        '"><w:abstractNum w:abstractNumId="2"><w:multiLevelType w:val="multilevel"/>' +
        '<w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>' +
        '<w:lvl w:ilvl="1" w:tentative="1"><w:numFmt w:val="decimal"/><w:lvlText w:val="%2."/></w:lvl></w:abstractNum>' +
        '<w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num></w:numbering>',
    },
  }
);

function select(editor: Editor, index: number, from: number, to = from) {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

async function saved(editor: Editor) {
  const bytes = await editor.save();
  const parts = unzipSync(new Uint8Array(bytes));
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: bytes,
    fonts: [],
  });
  try {
    expect(reopened.surface!.session.bodyText()).toBe(editor.surface!.session.bodyText());
  } finally {
    reopened.destroy();
  }
  return {
    document: strFromU8(parts['word/document.xml']!),
    numbering: strFromU8(parts['word/numbering.xml']!),
    settings: strFromU8(parts['word/settings.xml']!),
  };
}

test('peers export current list and proofing state without changing the shared tree on save', async () => {
  const peers = await harness.pair(input);
  const alice = attach(peers.alice);
  const bob = attach(peers.bob);
  const compare = async () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const before = packageFingerprint(alice.surface!.session.currentPackage());
    expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(before);
    const left = await saved(alice);
    expect(await saved(bob)).toEqual(left);
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(before);
    return left;
  };

  peers.pause();
  select(alice, 0, 1, 4);
  expect(alice.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
  select(bob, 1, 1);
  expect(bob.surface!.adjustIndent('increase')).toBe(true);
  peers.resume();
  const formatted = await compare();
  expect(formatted.document.match(/w:rsidR="000A1234"/g)).toHaveLength(3);
  expect(formatted.settings).toContain('w:grammar="clean"');
  expect(formatted.numbering).not.toContain('w:tentative');
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect((await compare()).numbering).toContain('w:tentative="1"');
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  expect((await compare()).numbering).toBe(formatted.numbering);

  peers.pause();
  select(alice, 0, 1, 4);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  select(bob, 1, 5);
  expect(bob.exec({ type: 'insertText', text: 'es' }).ok).toBe(true);
  peers.resume();
  const edited = await compare();
  expect(alice.surface!.session.bodyText()).toBe('Cry\nPeaches');
  expect(edited.settings).toContain('w:grammar="dirty"');
  expect(edited.document.match(/w:rsidR="000A1234"/g)).toHaveLength(2);
  const joining = attach(await harness.join(peers.alice, 'joining'));
  expect(await saved(joining)).toEqual(edited);
});

test('undo of one author does not certify the other author’s unchecked text', async () => {
  const peers = await harness.pair(input);
  const alice = attach(peers.alice);
  const bob = attach(peers.bob);
  select(alice, 0, 6);
  expect(alice.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
  peers.alice.room.session.flushPendingJournals();
  expect((await saved(bob)).settings).toContain('w:grammar="dirty"');
  select(bob, 1, 5);
  expect(bob.exec({ type: 'insertText', text: 'es' }).ok).toBe(true);
  peers.bob.room.session.flushPendingJournals();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  peers.alice.room.session.flushPendingJournals();
  expect(bob.surface!.session.bodyText()).toBe('Cherry\nPeaches');
  expect((await saved(bob)).settings).toContain('w:grammar="dirty"');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  peers.alice.room.session.flushPendingJournals();
  expect(bob.surface!.session.bodyText()).toBe('Cherry!\nPeaches');
  expect((await saved(alice)).settings).toContain('w:grammar="dirty"');
  expect(await saved(bob)).toEqual(await saved(alice));
});
