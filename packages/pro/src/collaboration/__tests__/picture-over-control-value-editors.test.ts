/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A picture that replaces a control value (`w:sdt`, ECMA-376 Part 1, 17.5.2) in a shared room.
// The room gives the new picture a shared id, and the caret must still land after the picture:
// the next letter goes there on both editors, also when the other participant typed in the
// control before the two met.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, selectedDrawingOverlayTargetOf } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('picture-over-control', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const opened: { editor: Editor; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor, container } of opened.splice(0)) {
    editor.destroy();
    container.remove();
  }
  harness.cleanup();
});

const image = {
  type: 'insertImage' as const,
  data: Uint8Array.from(
    atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
    ),
    (char) => char.charCodeAt(0)
  ),
  mime: 'image/png' as const,
  widthPoints: 12,
  heightPoints: 12,
};
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const inline = (content: string, kind = '<w:text/>') =>
  `<w:sdt><w:sdtPr>${kind}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const beside = (content: string) => `<w:p>${run('q')}${content}${run('z')}</w:p>`;

const CONTROLS = {
  plain: { body: beside(inline(run('Ada'))), start: 1, left: 'q', right: 'z' },
  rich: { body: beside(inline(run('Ada'), '<w:richText/>')), start: 1, left: 'q', right: 'z' },
  nested: {
    body: beside(inline(inline(run('Ada')), '<w:richText/>')),
    start: 1,
    left: 'q',
    right: 'z',
  },
  block: {
    body: inline(`<w:p>${run('Ada')}</w:p>`, '<w:richText/>'),
    start: 0,
    left: '',
    right: '',
  },
  none: { body: beside(run('Ada')), start: 1, left: 'q', right: 'z' },
};

function open(peer: Peer): Editor {
  peer.detach();
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    author: 'Ann',
    imageDecodePort: {
      decode: async () => ({ pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 }),
    },
    modules: [collaborationModule({ session: peer.room.session })],
  });
  opened.push({ editor, container });
  return editor;
}

function select(editor: Editor, start: number, end = start) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

async function room(body: string) {
  const peers = await harness.pair(zipDocument(`${body}<w:sectPr/>`));
  const alice = open(peers.alice);
  const bob = open(peers.bob);
  const converge = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
    expect(bob.surface!.session.bodyText()).toBe(alice.surface!.session.bodyText());
    return alice.surface!.session.bodyText().trim();
  };
  return { peers, alice, bob, converge };
}

for (const [name, { body, start, left, right }] of Object.entries(CONTROLS)) {
  test(`${name}: the caret lands after the picture, and the next letter goes there`, async () => {
    const { alice, bob, converge } = await room(body);
    select(alice, start, start + 3);
    expect((await alice.executeImageCommand(image)).ok).toBe(true);
    const { anchor, head } = alice.surface!.state().selection;
    expect([anchor.offset, head.offset]).toEqual([start + 1, start + 1]);
    expect(converge()).toBe(`${left}\uFFFC${right}`);

    expect(alice.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    expect(converge()).toBe(`${left}\uFFFC!${right}`);

    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect(converge()).toBe(`${left}Ada${right}`);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    expect(converge()).toBe(`${left}\uFFFC${right}`);
    expect(bob.surface!.state().lastRejection).toBeNull();
  });

  test(`${name}: a letter after the picture keeps the other participant's text`, async () => {
    const { peers, alice, bob, converge } = await room(body);
    peers.pause();
    select(alice, start, start + 3);
    expect((await alice.executeImageCommand(image)).ok).toBe(true);
    select(bob, start + 2);
    expect(bob.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    peers.resume();
    converge();
    expect(alice.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    const text = converge();
    for (const kept of ['\uFFFC', 'Z', '!', left, right]) expect(text).toContain(kept);
  });
}

for (const [name, { body, start }] of Object.entries(CONTROLS))
  test(`${name}: a suggested picture takes the caret, and the next letter follows it`, async () => {
    const { alice, converge } = await room(body);
    alice.surface!.setEditingMode('suggest');
    select(alice, start, start + 3);
    expect((await alice.executeImageCommand(image)).ok).toBe(true);
    expect(alice.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    expect(converge()).toContain('\uFFFC!');
  });

test('a chart inserted in a control value is selected', async () => {
  const { alice, converge } = await room(CONTROLS.plain.body);
  select(alice, 2);
  expect(alice.exec({ type: 'insertChart', chartType: 'columnClustered' })).toMatchObject({
    ok: true,
  });
  expect(converge()).toBe('qA\uFFFCdaz');
  expect(selectedDrawingOverlayTargetOf(alice.surface!)).not.toBeNull();
});
