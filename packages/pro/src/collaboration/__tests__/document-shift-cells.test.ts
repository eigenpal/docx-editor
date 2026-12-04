/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Delete cells with a shift left or up (`w:tc`, CT_Tc, ECMA-376 Part 1 §17.4.65; `w:gridAfter`,
// §17.4.14) in a room: both editors converge, a peer's typing in content that moves follows
// it, an undo restores the table on both editors, and a shift made offline converges on
// reconnect.
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('shift-cells', { offlineEditing: true });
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

const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const row = (...texts: string[]) => `<w:tr>${texts.map(cell).join('')}</w:tr>`;

async function pair() {
  const peers = await harness.pair(
    zipDocument(
      '<w:p><w:r><w:t>Before</w:t></w:r></w:p><w:tbl><w:tblGrid><w:gridCol w:w="2000"/>' +
        '<w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
        row('a1', 'b1', 'c1') +
        row('a2', 'b2', 'c2') +
        row('a3', 'b3', 'c3') +
        '</w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr/>'
    )
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  function converged() {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.surface!.layout();
    bob.surface!.layout();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
  }
  return { alice, bob, converged, pause: peers.pause, resume: peers.resume };
}

/** Each row's cell texts, from the saved document. */
async function grid(editor: Editor): Promise<string[][]> {
  const { strFromU8, unzipSync } = await import('fflate');
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return [...xml.matchAll(/<w:tr[ >](.*?)<\/w:tr>/g)].map((match) =>
    [...match[1]!.matchAll(/<w:tc>(.*?)<\/w:tc>/g)].map((tc) =>
      [...tc[1]!.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((t) => t[1]).join('')
    )
  );
}

/** Put the caret at the end of the paragraph that reads `text`. */
function caretIn(editor: Editor, text: string): void {
  const surface = editor.surface!;
  const id = surface.session
    .paragraphIds()
    .find((paragraphId) => editor.getParagraphText(paragraphId)?.text === text)!;
  expect(id).toBeDefined();
  surface.setSelection({
    anchor: { paragraphId: id, offset: text.length },
    head: { paragraphId: id, offset: text.length },
  });
}

describe('delete cells with a shift in a room', () => {
  test('shift left converges, keeps a peer typing in a moved cell, and undoes', async () => {
    const { alice, bob, converged } = await pair();
    caretIn(alice, 'a1');
    later();
    expect(alice.exec({ type: 'deleteCells', shift: 'left' }).ok).toBe(true);
    // Bob types in b1, which moves left, before he hears of the shift.
    caretIn(bob, 'b1');
    expect(bob.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    converged();
    expect(await grid(alice)).toEqual([
      ['b1X', 'c1'],
      ['a2', 'b2', 'c2'],
      ['a3', 'b3', 'c3'],
    ]);
    later();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(await grid(bob)).toEqual([
      ['a1', 'b1X', 'c1'],
      ['a2', 'b2', 'c2'],
      ['a3', 'b3', 'c3'],
    ]);
  });

  test('shift up converges and keeps a peer typing in content that moves up', async () => {
    const { alice, bob, converged } = await pair();
    caretIn(alice, 'b1');
    later();
    expect(alice.exec({ type: 'deleteCells', shift: 'up' }).ok).toBe(true);
    caretIn(bob, 'b3');
    expect(bob.exec({ type: 'insertText', text: 'Y' }).ok).toBe(true);
    converged();
    expect(await grid(bob)).toEqual([
      ['a1', 'b2', 'c1'],
      ['a2', 'b3Y', 'c2'],
      ['a3', '', 'c3'],
    ]);
    later();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect((await grid(alice)).map((cells) => cells[1])).toEqual(['b1', 'b2', 'b3Y']);
  });

  test('a shift made while a peer is offline converges on reconnect', async () => {
    const { alice, bob, converged, pause, resume } = await pair();
    pause();
    caretIn(alice, 'a1');
    later();
    expect(alice.exec({ type: 'deleteCells', shift: 'left' }).ok).toBe(true);
    // Offline, Bob types in a cell that moves and in a cell that stays.
    caretIn(bob, 'b1');
    expect(bob.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    caretIn(bob, 'a3');
    expect(bob.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    resume();
    converged();
    expect(await grid(bob)).toEqual([
      ['b1X', 'c1'],
      ['a2', 'b2', 'c2'],
      ['a3Z', 'b3', 'c3'],
    ]);
  });
});
