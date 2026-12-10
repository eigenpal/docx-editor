/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A paragraph break inside an inline content control refuses on the peer that tries it, and
// both peers keep one control with one `w:id` (CT_SdtPr, ECMA-376 Part 1, 17.5.2.18).

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('control-paragraph-break', { offlineEditing: true });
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

function select(editor: Editor, start: number, end = start) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

const markup = (editor: Editor) =>
  serializeOoxmlPart(mainPart(editor.surface!.session.currentPackage()));
const controls = (editor: Editor) => markup(editor).split('<w:sdt>').length - 1;
const ids = (editor: Editor) => markup(editor).split('<w:id w:val="5"/>').length - 1;

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
// `A ` + control(`value`) + ` B`: the control covers offsets 2 to 7.
const DOCUMENT =
  '<w:p>' +
  run('A ') +
  '<w:sdt><w:sdtPr><w:id w:val="5"/><w:tag w:val="value"/></w:sdtPr><w:sdtContent>' +
  run('value') +
  '</w:sdtContent></w:sdt>' +
  run(' B') +
  '</w:p>';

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
  test(`${mode}: a refused multi-line paste and Enter leave one control while the peer types`, async () => {
    const { pair, alice, bob, flush, converge } = await connectedPair();
    for (const editor of [alice, bob]) {
      editor.surface!.setAuthor(editor === alice ? 'Alice' : 'Bob');
      editor.surface!.setEditingMode(mode);
    }

    pair.pause();
    select(alice, 3, 5);
    expect(alice.exec({ type: 'pasteWithoutFormatting', text: 'one\ntwo' })).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    select(alice, 4);
    alice.surface!.splitParagraph();
    select(bob, 4);
    bob.surface!.type('Y');
    flush();
    pair.resume();
    converge();
    expect(bob.surface!.session.paragraphIds()).toHaveLength(1);
    expect(bob.surface!.session.bodyText()).toBe('A vaYlue B');
    expect([controls(alice), controls(bob), ids(alice), ids(bob)]).toEqual([1, 1, 1, 1]);

    // The refusals made no undo step: Alice has nothing to undo.
    expect(alice.exec({ type: 'undo' })).toMatchObject({ ok: false, reason: 'nothing to undo' });
    converge();
    expect(bob.surface!.session.bodyText()).toBe('A vaYlue B');
  });
}

test('Enter at the trailing edge splits beside the control while the peer types in it', async () => {
  const { pair, alice, bob, flush, converge } = await connectedPair();

  pair.pause();
  select(alice, 7);
  alice.surface!.splitParagraph();
  select(bob, 4);
  bob.surface!.type('Y');
  flush();
  pair.resume();
  converge();
  expect(bob.surface!.session.paragraphIds()).toHaveLength(2);
  expect([controls(alice), controls(bob), ids(bob)]).toEqual([1, 1, 1]);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.surface!.session.paragraphIds()).toHaveLength(1);
  expect(bob.surface!.session.bodyText()).toBe('A vaYlue B');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(bob.surface!.session.paragraphIds()).toHaveLength(2);
  expect(controls(bob)).toBe(1);
});

test('a refused break converges while the peer deletes the control', async () => {
  const { pair, alice, bob, flush, converge } = await connectedPair();

  pair.pause();
  select(alice, 4);
  alice.surface!.splitParagraph();
  expect(alice.surface!.session.paragraphIds()).toHaveLength(1);
  select(bob, 1, 8);
  bob.surface!.deleteBackward();
  flush();
  pair.resume();
  converge();
  expect(bob.surface!.session.bodyText()).toBe('AB');
  expect([controls(alice), controls(bob)]).toEqual([0, 0]);
});
