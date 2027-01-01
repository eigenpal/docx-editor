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
import { createPeerHarness, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import {
  formDocument,
  reference,
  para,
  run,
  sum,
  entry,
  gallery,
  page,
  oldPrompt,
  prompt,
} from '../../../../core/src/editor/__tests__/form-settings-fixture.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('form-settings', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers = new WeakMap<Editor, HTMLElement>();
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

function attach(peer: Peer): Editor {
  peer.detach();
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    fonts: [],
    modules: [collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  containers.set(editor, container);
  return editor;
}

function select(editor: Editor, index: number, from: number, to = from) {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

async function saved(editor: Editor) {
  const bytes = await editor.save();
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
  return strFromU8(unzipSync(new Uint8Array(bytes))['word/document.xml']!);
}

async function shared(data: Uint8Array) {
  const peers = await harness.pair(data);
  const alice = attach(peers.alice);
  const bob = attach(peers.bob);
  const compare = async () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
    const xml = await saved(alice);
    expect(await saved(bob)).toBe(xml);
    return xml;
  };

  return { peers, alice, bob, compare };
}
test('peers share a form calculation and undo it with the original input', async () => {
  const { alice, bob, peers, compare } = await shared(
    formDocument(reference() + para(sum('=Liters + 1')) + para(run('Note')))
  );
  peers.pause();
  select(alice, 0, 1);
  expect(alice.exec({ type: 'insertText', text: '6' }).ok).toBe(true);
  select(bob, 2, 4);
  expect(bob.exec({ type: 'insertText', text: 's' }).ok).toBe(true);
  peers.resume();
  const updated = await compare();
  expect(updated).toContain('>265<');
  expect(bob.surface!.session.bodyText()).toContain('264');
  expect(updated).toContain('Notes');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  const undone = await compare();
  expect(undone).toContain('>31<');
  expect(undone).toContain('Notes');
  expect(bob.surface!.session.bodyText()).toContain('24');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(await compare()).toBe(updated);
  peers.pause();
  select(alice, 0, 1, 2);
  alice.surface!.deleteBackward();
  select(bob, 2, 5);
  bob.surface!.type('!');
  peers.resume();
  const afterDelete = await compare();
  expect(afterDelete).toContain('>25<');
  expect(afterDelete).toContain('Notes!');
  const joining = attach(await harness.join(peers.alice, 'joining'));
  expect(await saved(joining)).toBe(afterDelete);
});

test('share the glossary prompt and a page break through undo, redo, and a late join', async () => {
  const { peers, alice, bob, compare } = await shared(
    formDocument(
      para(run('Index')) +
        gallery +
        prompt(11, para(run('Park'))) +
        para(
          '<w:r><w:t xml:space="preserve">Room </w:t></w:r>' +
            prompt(12, run('Venue code'), false) +
            '<w:r><w:t xml:space="preserve"> end</w:t></w:r>'
        ),
      '<w:formsDesign/>',
      oldPrompt + entry('Map', para(run('Venue')), page)
    )
  );
  const initial = await compare();
  select(alice, 3, 5, 15);
  alice.surface!.deleteBackward();
  const before = await compare();
  expect(bob.surface!.session.bodyText()).toContain('Room Park end');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(await compare()).toBe(initial);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(await compare()).toBe(before);
  const root = containers.get(alice)!;
  root.querySelector('[data-docx-cc-widget="buildingBlockGallery"]')!.dispatchEvent(
    new PointerEvent('pointerdown', {
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      bubbles: true,
      cancelable: true,
    })
  );
  root.querySelector<HTMLElement>('.docx-content-control-menu [role="option"]')!.click();
  const inserted = await compare();
  expect(inserted).toContain('w:type="page"');
  expect(inserted).toContain('>Venue<');
  expect(bob.surface!.layout().pages).toHaveLength(2);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(await compare()).toBe(before);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(await compare()).toBe(inserted);
  select(alice, 2, 1, 4);
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  expect(peers.bob.room.session.remoteSelections()[0]?.head).toMatchObject({
    nodeId: bob.surface!.session.paragraphIds()[2],
    offset: 4,
  });
  const joining = attach(await harness.join(peers.alice, 'joining'));
  expect(await saved(joining)).toBe(inserted);
});

test('concurrent input keeps both digits and one whole cached result until the next calculation', async () => {
  const { alice, bob, peers, compare } = await shared(
    formDocument(reference() + para(sum('= Liters + 1')))
  );
  peers.pause();
  select(alice, 0, 1);
  alice.surface!.type('6');
  select(bob, 0, 1);
  bob.surface!.type('8');
  peers.resume();
  const concurrent = await compare();
  expect(concurrent).toMatch(/>(265|285)</);
  const value = alice.surface!.session.bodyText().split('\n')[0]!;
  expect(['2684', '2864']).toContain(value);
  select(alice, 0, 1);
  alice.surface!.type('1');
  expect(await compare()).toContain('>' + String(Number('21' + value.slice(1)) + 1) + '<');
});
