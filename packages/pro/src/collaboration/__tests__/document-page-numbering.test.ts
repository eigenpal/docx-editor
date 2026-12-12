/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Page numbering in a room: `setPageNumbering` writes `w:pgNumType` on one section. Two peers
// converge while the other types in that section, changes the other section, writes the same
// section, or deletes the section, after undo and redo, and on a cold reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('page-numbering-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const SECT = '<w:pgSz w:w="12240" w:h="15840"/>';
const BODY =
  `<w:p><w:pPr><w:sectPr>${SECT}</w:sectPr></w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>` +
  '<w:p><w:r><w:t>Body</w:t></w:r></w:p>' +
  `<w:sectPr>${SECT}</w:sectPr>`;

const numbering = (editor: Editor, index: number) => {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  return editor.surface!.sectionPropertiesAt(paragraphId).pageNumbering ?? null;
};

async function pairedEditors() {
  const peers = await harness.pair(zipDocument(BODY));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const converged = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const cold = createDocxEditor({
      container: document.createElement('div'),
      document: alice.surface!.session.save(),
    });
    try {
      expect(numbering(cold, 1)).toEqual(numbering(alice, 1));
    } finally {
      cold.destroy();
    }
    return { cover: numbering(alice, 0), body: numbering(alice, 1) };
  };
  return { alice, bob, converged, pause: peers.pause, resume: peers.resume };
}

const caret = (editor: Editor, index: number, offset: number) => {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
};

test('a restart converges while a peer types in the section', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  pause();
  caret(alice, 1, 0);
  expect(alice.exec({ type: 'setPageNumbering', format: 'lowerRoman', start: 1 }).ok).toBe(true);
  caret(bob, 1, 4);
  bob.surface!.type(' text');
  resume();
  const merged = converged();
  expect(merged.body).toEqual({ fmt: 'lowerRoman', start: 1 });
  expect(merged.cover).toBeNull();
  expect(bob.surface!.session.bodyText()).toContain('Body text');

  alice.surface!.undo();
  expect(converged().body).toBeNull();
  alice.surface!.redo();
  expect(converged().body).toEqual({ fmt: 'lowerRoman', start: 1 });
});

test('two peers numbering different sections at once both keep their change', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  pause();
  caret(alice, 1, 0);
  expect(alice.exec({ type: 'setPageNumbering', start: 1 }).ok).toBe(true);
  caret(bob, 0, 0);
  expect(bob.exec({ type: 'setPageNumbering', format: 'upperLetter' }).ok).toBe(true);
  resume();
  const merged = converged();
  expect(merged.body).toEqual({ start: 1 });
  expect(merged.cover).toEqual({ fmt: 'upperLetter' });
});

test('two peers writing different attributes of one section at once converge', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  pause();
  caret(alice, 1, 0);
  expect(alice.exec({ type: 'setPageNumbering', format: 'upperRoman' }).ok).toBe(true);
  caret(bob, 1, 2);
  expect(bob.exec({ type: 'setPageNumbering', start: 4 }).ok).toBe(true);
  resume();
  // One `w:pgNumType` element holds both attributes, so the later write of that element wins
  // whole. Both peers see the same result, and a second write then adds the other attribute.
  const winner: unknown = converged().body;
  expect([{ fmt: 'upperRoman' }, { start: 4 }] as unknown[]).toContainEqual(winner);
  caret(alice, 1, 0);
  alice.exec({ type: 'setPageNumbering', format: 'upperRoman', start: 4 });
  expect(converged().body).toEqual({ fmt: 'upperRoman', start: 4 });
});

test('a peer removes the section break while the other numbers that section', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  pause();
  caret(alice, 0, 0);
  expect(alice.exec({ type: 'setPageNumbering', format: 'lowerLetter', start: 2 }).ok).toBe(true);
  // Backspace at the start of the body paragraph joins it to the cover paragraph, which
  // removes the cover paragraph's section break.
  const [cover, body] = bob.surface!.session.paragraphIds() as [string, string];
  bob.surface!.setSelection({
    anchor: { paragraphId: cover, offset: 0 },
    head: { paragraphId: body, offset: 0 },
  });
  bob.surface!.deleteBackward();
  resume();
  // The deleted section takes its numbering with it, on both peers and after reopen.
  const merged = converged();
  expect(merged.cover).toBeNull();
  expect(alice.surface!.session.bodyText()).toBe('Body');
  expect(alice.surface!.session.paragraphIds()).toHaveLength(1);
});
