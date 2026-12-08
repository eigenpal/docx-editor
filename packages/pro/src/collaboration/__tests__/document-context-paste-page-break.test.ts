/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A context-menu paste at the caret after a page break, over a collaboration session.
//
// The break (`w:br w:type="page"`, CT_Br, ECMA-376 Part 1 §17.3.3.1) ends a section, so the
// caret goes to the empty paragraph that keeps the section's `w:sectPr` (CT_SectPr, §17.6.18).
// A right-click on that caret keeps it there, and the menu's Paste puts the table (`w:tbl`,
// CT_Tbl, §17.4.37) after the break. The paste reaches the peer as ordinary tree changes, so
// the room converges through concurrent typing, deletion of the break, undo and redo, a
// reconnect, and save and reopen.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import {
  BROKEN,
  PAGE_BREAK_PASTE_BODY,
  PASTED,
  breakAfterLastLine,
  contextPaste,
  copyForm,
  outline,
  pagesLayerOf,
  paragraphWithText,
} from '../../../../core/src/editor/__tests__/page-break-paste-harness.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('context-paste-page-break', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

function mount(options: Parameters<typeof createDocxEditor>[0]) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return { editor, pages: pagesLayerOf(container) };
}

/** Two peers on one room. Alice has copied the form and put a page break after `Last line`. */
async function peers() {
  const pair = await harness.pair(zipDocument(PAGE_BREAK_PASTE_BODY));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [ReturnType<typeof mount>, ReturnType<typeof mount>];
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    expect(packageFingerprint(alice.editor.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.editor.surface!.session.currentPackage())
    );
  };
  const copied = copyForm(alice.editor);
  breakAfterLastLine(alice.editor);
  converge();
  expect(outline(bob.editor)).toEqual(BROKEN);
  const paste = () => contextPaste(alice.editor, alice.pages, copied);
  return { pair, alice: alice.editor, bob: bob.editor, flush, converge, paste };
}

async function reopenMatches(editor: Editor) {
  const reopened = mount({ document: new Uint8Array(await editor.save()) }).editor;
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(editor.surface!.session.currentPackage())
  );
  return reopened;
}

test('the pasted form reaches the other peer after the break, and undo and redo replay', async () => {
  const { alice, bob, converge, paste } = await peers();
  paste();
  converge();
  expect(outline(bob)).toEqual(PASTED);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(outline(bob)).toEqual(BROKEN);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(outline(bob)).toEqual(PASTED);
  expect(outline(await reopenMatches(bob))).toEqual(PASTED);
});

test('the paste while the other peer types before the break keeps both edits', async () => {
  const { pair, alice, bob, flush, converge, paste } = await peers();
  pair.pause();
  paste();
  const last = paragraphWithText(bob, 'Last line');
  bob.surface!.setSelection({
    anchor: { paragraphId: last, offset: 4 },
    head: { paragraphId: last, offset: 4 },
  });
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  const expected = PASTED.map((block) => (block === 'Last line' ? 'Last! line' : block));
  expect(outline(alice)).toEqual(expected);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(outline(bob)).toEqual(
    BROKEN.map((block) => (block === 'Last line' ? 'Last! line' : block))
  );
  await reopenMatches(alice);
});

test('the paste while the other peer deletes the break converges', async () => {
  const { pair, alice, bob, flush, converge, paste } = await peers();
  pair.pause();
  paste();
  const breakId = paragraphWithText(bob, '\f');
  bob.surface!.setSelection({
    anchor: { paragraphId: breakId, offset: 0 },
    head: { paragraphId: breakId, offset: 1 },
  });
  bob.surface!.deleteSelection();
  expect(outline(bob)).not.toContain('BREAK');
  flush();
  pair.resume();
  converge();
  // The pasted form survives the concurrent deletion of the break.
  expect(outline(alice).filter((block) => block.startsWith('TABLE'))).toEqual([
    'TABLE:2',
    'TABLE:2',
  ]);
  expect(outline(alice)).not.toContain('BREAK');
  await reopenMatches(bob);
});

test('a paste made offline reaches the other peer after a reconnect', async () => {
  const { pair, bob, converge, paste } = await peers();
  pair.pause();
  paste();
  pair.resume();
  converge();
  expect(outline(bob)).toEqual(PASTED);
  await reopenMatches(bob);
});
