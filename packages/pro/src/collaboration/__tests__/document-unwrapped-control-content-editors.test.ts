/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two mounted editors: one presses Enter inside a block content control (`sdt`, ECMA-376
// Part 1 §17.5.2.29) and types, while the other selects all of the control's text and deletes
// it, which keeps the control with its first and last paragraphs emptied. The new paragraph
// stays between them, on both editors and in both client orders, through undo and redo on each
// side and save and reopen.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { paragraphTextFromLayout } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
const harnesses: ReturnType<typeof createPeerHarness>[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  for (const harness of harnesses.splice(0)) harness.cleanup();
});

const ORDERS = [
  { label: 'alice has the lower client ID', ids: { alice: 10, bob: 20 } },
  { label: 'alice has the higher client ID', ids: { alice: 20, bob: 10 } },
] as const;

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const CONTROL = `<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent>${p('S1')}${p('S2')}</w:sdtContent></w:sdt>`;

function mount(options: Parameters<typeof createDocxEditor>[0]): Editor {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return editor;
}

const texts = (editor: Editor) =>
  editor
    .surface!.session.paragraphIds()
    .map((id) => paragraphTextFromLayout(editor.surface!.layout(), id));

function paragraphId(editor: Editor, text: string): string {
  const surface = editor.surface!;
  return surface.session
    .paragraphIds()
    .find((id) => paragraphTextFromLayout(surface.layout(), id) === text)!;
}

async function editors2(ids: Readonly<Record<string, number>>) {
  const harness = createPeerHarness('unwrapped-control-editors', { offlineEditing: true }, ids);
  harnesses.push(harness);
  const pair = await harness.pair(zipDocument(p('one') + CONTROL + p('two')));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  });
  const sync = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = (expected: string[]) => {
    sync();
    expect(packageFingerprint(alice!.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob!.surface!.session.currentPackage())
    );
    expect(texts(alice!)).toEqual(expected);
    expect(texts(bob!)).toEqual(expected);
  };
  return { pair, alice: alice!, bob: bob!, sync, converge };
}

for (const { label, ids } of ORDERS) {
  test(`a paragraph added in a control survives a range delete of all its text (${label})`, async () => {
    const { pair, alice, bob, sync, converge } = await editors2(ids);
    pair.pause();
    const at = paragraphId(alice, 'S1');
    alice.surface!.setSelection({
      anchor: { paragraphId: at, offset: 2 },
      head: { paragraphId: at, offset: 2 },
    });
    alice.surface!.splitParagraph();
    alice.surface!.type('NEW');
    bob.surface!.setSelection({
      anchor: { paragraphId: paragraphId(bob, 'S1'), offset: 0 },
      head: { paragraphId: paragraphId(bob, 'S2'), offset: 2 },
    });
    bob.surface!.deleteBackward();
    expect(texts(bob)).toEqual(['one', '', '', 'two']);
    sync();
    pair.resume();
    const kept = ['one', '', 'NEW', '', 'two'];
    converge(kept);

    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converge(['one', 'S1', 'NEW', 'S2', 'two']);
    expect(bob.exec({ type: 'redo' }).ok).toBe(true);
    converge(kept);
    // Alice's typing, then her Enter.
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converge(['one', '', '', '', 'two']);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converge(['one', '', '', 'two']);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converge(kept);

    const reopened = mount({ document: new Uint8Array(await alice.save()) });
    expect(texts(reopened)).toEqual(kept);
    expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
      saveReopenDigest(alice.surface!.session.currentPackage())
    );
  });
}
