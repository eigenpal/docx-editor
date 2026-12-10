/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `exec({ type: 'insertText' })` with paragraph breaks in a collaboration session. Each break
// starts a paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22), never a line feed in `w:t`
// (CT_Text, §17.3.3.31). Both peers converge, also while the other peer edits the paragraph.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('insert-text-paragraph-breaks', { offlineEditing: true });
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
  return editor;
}

function select(editor: Editor, start: number, end = start, index = 0) {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

const markup = (editor: Editor) =>
  serializeOoxmlPart(mainPart(editor.surface!.session.currentPackage()));
/** No `w:t` holds a line feed or a carriage return. */
const cleanRuns = (editor: Editor) =>
  [...markup(editor).matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].every(
    (match) => !/[\r\n]|&#xD;/.test(match[1]!)
  );

const DOCUMENT = '<w:p><w:r><w:t xml:space="preserve">alpha beta</w:t></w:r></w:p>';

async function connectedPair() {
  const pair = await harness.pair(zipDocument(DOCUMENT));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [Editor, Editor];
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
  };
  return { pair, alice, bob, flush, converge };
}

for (const mode of ['edit', 'suggest'] as const) {
  test(`${mode}: paragraph breaks converge while the peer types in the same paragraph`, async () => {
    const { pair, alice, bob, flush, converge } = await connectedPair();
    for (const editor of [alice, bob]) {
      editor.surface!.setAuthor(editor === alice ? 'Alice' : 'Bob');
      editor.surface!.setEditingMode(mode);
    }

    pair.pause();
    select(alice, 5);
    expect(alice.exec({ type: 'insertText', text: '1\r\n2\n3' })).toEqual({
      ok: true,
      changed: true,
    });
    select(bob, 10);
    expect(bob.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    flush();
    pair.resume();
    converge();
    expect(bob.surface!.session.paragraphIds()).toHaveLength(3);
    expect(cleanRuns(alice) && cleanRuns(bob)).toBe(true);
    if (mode === 'edit') expect(bob.surface!.session.bodyText()).toBe('alpha1\n2\n3 beta!');

    // One undo takes the whole insert back on both peers, and redo restores it.
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converge();
    expect(bob.surface!.session.paragraphIds()).toHaveLength(1);
    if (mode === 'edit') expect(bob.surface!.session.bodyText()).toBe('alpha beta!');
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converge();
    expect(bob.surface!.session.paragraphIds()).toHaveLength(3);
  });
}

test('paragraph breaks converge while the peer deletes the paragraph text', async () => {
  const { pair, alice, bob, flush, converge } = await connectedPair();

  pair.pause();
  select(alice, 5);
  expect(alice.exec({ type: 'insertText', text: 'X\nY' }).ok).toBe(true);
  select(bob, 0, 10);
  bob.surface!.deleteBackward();
  flush();
  pair.resume();
  converge();
  expect(cleanRuns(alice) && cleanRuns(bob)).toBe(true);
  expect(bob.surface!.session.bodyText()).toBe(alice.surface!.session.bodyText());
});

test('a refused character changes nothing on either peer', async () => {
  const { alice, bob, converge } = await connectedPair();
  select(alice, 5);
  expect(alice.exec({ type: 'insertText', text: 'X\u0001\nY' })).toMatchObject({
    ok: false,
    code: 'invalidArgs',
  });
  converge();
  expect(bob.surface!.session.bodyText()).toBe('alpha beta');
});
