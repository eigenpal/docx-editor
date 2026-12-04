/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A header or footer part that one participant creates (`w:hdr` CT_HdrFtr, ECMA-376 Part 1
// §17.10.4; `w:ftr` §17.10.3) saves with the same `w14:paraId` and `w14:textId` on every
// replica, as body paragraphs do.
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('new-header-footer-para-ids', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

let now = 1_800_000_000_000;
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

function mount(document_: Uint8Array, peer?: Parameters<typeof collaborationModule>[0]): Editor {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: document_,
    modules: peer ? [collaborationModule(peer)] : [],
  });
  editors.push(editor);
  return editor;
}

async function pair() {
  const peers = await harness.pair(
    zipDocument('<w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr/>')
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer.room.document, { session: peer.room.session });
  }) as [Editor, Editor];
  function synced() {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.surface!.layout();
    bob.surface!.layout();
  }
  return { alice, bob, synced, pause: peers.pause, resume: peers.resume };
}

async function storyParts(editor: Editor): Promise<Record<string, string>> {
  const files = unzipSync(new Uint8Array(await editor.save()));
  const parts: Record<string, string> = {};
  for (const [name, bytes] of Object.entries(files)) {
    if (/^word\/(header|footer)\d+\.xml$/.test(name)) parts[name] = strFromU8(bytes);
  }
  return parts;
}

const PARA_ID = /<w:p\b[^>]*\bw14:paraId="[0-9A-F]{8}"[^>]*\bw14:textId="[0-9A-F]{8}"/;

describe('a header or footer that one participant creates', () => {
  test('saves the same paragraph ids on a replica that never opened it', async () => {
    const { alice, bob, synced } = await pair();
    later();
    expect(alice.exec({ type: 'editHeaderFooter', position: 'footer' }).ok).toBe(true);
    later();
    expect(alice.exec({ type: 'insertText', text: 'Foot' }).ok).toBe(true);
    alice.exec({ type: 'exitHeaderFooter' });
    later();
    expect(alice.exec({ type: 'editHeaderFooter', position: 'header' }).ok).toBe(true);
    later();
    expect(alice.exec({ type: 'insertText', text: 'Head' }).ok).toBe(true);
    alice.exec({ type: 'exitHeaderFooter' });
    synced();

    const left = await storyParts(alice);
    const right = await storyParts(bob);
    expect(Object.keys(left).sort()).toHaveLength(2);
    expect(Object.keys(right).sort()).toEqual(Object.keys(left).sort());
    for (const [name, xml] of Object.entries(left)) {
      expect(xml).toMatch(PARA_ID);
      expect(right[name]).toBe(xml);
    }
  });

  test('keeps its ids after undo and redo of the creation, and after reopen', async () => {
    const { alice, bob, synced } = await pair();
    later();
    expect(alice.exec({ type: 'editHeaderFooter', position: 'footer' }).ok).toBe(true);
    later();
    expect(alice.exec({ type: 'insertText', text: 'Foot' }).ok).toBe(true);
    alice.exec({ type: 'exitHeaderFooter' });
    synced();
    const created = await storyParts(alice);

    later();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    later();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    synced();
    expect(await storyParts(alice)).toEqual({});
    expect(await storyParts(bob)).toEqual({});

    later();
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    later();
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    synced();
    const redone = await storyParts(alice);
    expect(await storyParts(bob)).toEqual(redone);
    expect(redone).toEqual(created);

    // A document reopened from Bob's save keeps the ids as they are.
    const saved = new Uint8Array(await bob.save());
    const reopened = mount(saved);
    expect(await storyParts(reopened)).toEqual(redone);
  });

  test('reaches a participant who was offline when it was created', async () => {
    const { alice, bob, synced, pause, resume } = await pair();
    pause();
    later();
    expect(alice.exec({ type: 'editHeaderFooter', position: 'footer' }).ok).toBe(true);
    later();
    expect(alice.exec({ type: 'insertText', text: 'Foot' }).ok).toBe(true);
    alice.exec({ type: 'exitHeaderFooter' });
    synced();
    expect(await storyParts(bob)).toEqual({});
    resume();
    synced();
    const left = await storyParts(alice);
    expect(Object.values(left)[0]).toMatch(PARA_ID);
    expect(await storyParts(bob)).toEqual(left);
  });

  test('gives a header that a watermark creates the same ids on every replica', async () => {
    const { alice, bob, synced } = await pair();
    later();
    expect(alice.exec({ type: 'setWatermark', watermark: { text: 'DRAFT' } }).ok).toBe(true);
    synced();
    const left = await storyParts(alice);
    expect(Object.keys(left)).toHaveLength(1);
    expect(Object.values(left)[0]).toMatch(PARA_ID);
    expect(await storyParts(bob)).toEqual(left);
  });
});
