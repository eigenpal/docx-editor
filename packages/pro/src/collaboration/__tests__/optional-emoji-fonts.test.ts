/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import {
  composeFontOrigins,
  defineFontResolver,
  createDocxEditor,
} from '@docx-editor.dev/core/editor';
import { caretAt, selectionRects } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

import { emojiFonts } from '../../../../fonts/src/emoji.ts';
import { packagedFonts } from '../../../../fonts/src/index.ts';
import { readFileSync } from 'node:fs';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('optional-emoji-fonts', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const loaded = new Set<string>();
const fetcher = (async (input: RequestInfo | URL) => {
  const file = String(input).split('/').pop()!;
  const name = String(input).startsWith('https://cdn.jsdelivr.net/') ? 'test/emoji' : 'assets';
  const bytes = readFileSync(new URL(`../../../../fonts/${name}/${file}`, import.meta.url));
  loaded.add(file);
  return new Response(new Uint8Array(bytes));
}) as typeof fetch;
const origins = [packagedFonts({ fetcher, loading: 'lazy' }), emojiFonts({ fetcher })];
const fonts = defineFontResolver((request) =>
  composeFontOrigins(origins, request, {
    onOriginFailure(error) {
      throw error;
    },
  })
);
async function ready() {
  for (let i = 0; i < 100; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (loaded.has('TwemojiMozilla.ttf') && editors.every((e) => !e.fontMeasurement().resolving))
      return;
  }
  throw Error('Emoji fonts did not load');
}
function select(editor: Editor, from: number, to = from) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

test('optional emoji survive concurrent edits, remote selections and history', async () => {
  const peers = await harness.pair(zipDocument('<w:p><w:r><w:t>AB😀CD</w:t></w:r></w:p>'));
  const views = [document.createElement('div'), document.createElement('div')];
  const [alice, bob] = [peers.alice, peers.bob].map((peer, index) => {
    peer.detach();
    const editor = createDocxEditor({
      fonts,
      container: views[index]!,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const converged = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const a = alice.surface!.session.currentPackage(),
      b = bob.surface!.session.currentPackage();
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
  };
  await ready();
  const remoteGeometry = () => {
    const publish = () =>
      applyAwarenessUpdate(
        peers.bob.awareness,
        encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
        'test'
      );
    select(alice, 4);
    publish();
    const caret = peers.bob.room.session.remoteSelections()[0]!;
    expect(caret.head.offset).toBe(4);
    expect(
      caretAt(bob.surface!.layout(), {
        paragraphId: caret.head.nodeId,
        offset: caret.head.offset,
      })
    ).toEqual(caretAt(alice.surface!.layout(), alice.surface!.state().selection.head));
    select(alice, 2, 6);
    publish();
    const range = peers.bob.room.session.remoteSelections()[0]!;
    expect([range.anchor.offset, range.head.offset]).toEqual([2, 6]);
    const remote = {
      anchor: { paragraphId: range.anchor.nodeId, offset: range.anchor.offset },
      head: { paragraphId: range.head.nodeId, offset: range.head.offset },
    };
    expect(
      selectionRects(bob.surface!.layout(), remote, bob.surface!.session.paragraphIds())
    ).toEqual(
      selectionRects(
        alice.surface!.layout(),
        alice.surface!.state().selection,
        alice.surface!.session.paragraphIds()
      )
    );
    expect(views[1]!.querySelectorAll('.docx-remote-selection-rect').length).toBeGreaterThan(0);
  };

  converged();
  remoteGeometry();
  peers.pause();
  select(alice, 2, 4);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  select(bob, 4);
  expect(bob.exec({ type: 'insertText', text: '🌳' }).ok).toBe(true);
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  peers.resume();
  converged();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  const reopened = createDocxEditor({
    fonts,
    container: document.createElement('div'),
    document: await alice.save(),
  });
  editors.push(reopened);
  await ready();
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(alice.surface!.session.currentPackage())
  );
});
