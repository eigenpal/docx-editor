/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, type Peer } from './document-peer-support.ts';
import { docx } from '../../../../core/src/editor/__tests__/replace-all-matches-fixture.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('saved-page-view', { offlineEditing: true });
const editors: ReturnType<typeof createDocxEditor>[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

function open(peer: Peer) {
  peer.detach();
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: peer.room.document,
    fonts: [],
    modules: [collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds().at(-1)!;
  return {
    editor,
    surface,
    select(from: number, to = from) {
      surface.setSelection({
        anchor: { paragraphId, offset: from },
        head: { paragraphId, offset: to },
      });
    },
  };
}

for (const [view, settings] of [
  ['compact', '<w:doNotDisplayPageBoundaries/>'],
  ['virtual', '<w:readModeInkLockDown w:actualPg="0" w:w="640" w:h="800" w:fontSz="150%"/>'],
] as const) {
  test(view + ' pages keep peer selections and history at the same model positions', async () => {
    const peers = await harness.pair(
      docx(
        '<w:p><w:r><w:t>Route</w:t><w:br w:type="page"/></w:r></w:p><w:p><w:r><w:t>South</w:t></w:r></w:p>',
        settings
      )
    );
    const a = open(peers.alice),
      b = open(peers.bob);
    const check = async (tail: string) => {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
      for (const { surface, editor } of [a, b]) {
        expect(surface.session.bodyText().split('\n').at(-1)).toBe(tail);
        const [first, second] = surface.layout().pages;
        expect(first!.box.width).toBe(view === 'virtual' ? 480 : 612);
        expect(second!.box.y).toBe(first!.box.height + (view === 'virtual' ? 24 : 0));
        const again = createDocxEditor({
          container: document.createElement('div'),
          document: await editor.save(),
          fonts: [],
        });
        try {
          expect(again.surface!.session.bodyText()).toBe(surface.session.bodyText());
          expect(again.surface!.layout().pages[1]!.box).toEqual(second!.box);
        } finally {
          again.destroy();
        }
      }
    };
    await check('South');
    a.select(1, 3);
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.awareness.clientID]),
      'test'
    );
    const remote = peers.bob.room.session.remoteSelections()[0]!;
    for (const edge of ['anchor', 'head'] as const) {
      const expected = caretAt(a.surface.layout(), a.surface.state().selection[edge]);
      expect(expected).toBeTruthy();
      expect(
        caretAt(b.surface.layout(), {
          paragraphId: remote[edge].nodeId,
          offset: remote[edge].offset,
        })
      ).toEqual(expected);
    }
    peers.pause();
    a.surface.deleteForward();
    b.select(5);
    b.surface.type('!');
    peers.resume();
    await check('Sth!');
    expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
    await check('South!');
    expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
    await check('Sth!');
    const joined = open(await harness.join(peers.alice, 'joined'));
    expect(joined.surface.session.bodyText()).toBe(a.surface.session.bodyText());
    expect(joined.surface.layout().pages[1]!.box).toEqual(a.surface.layout().pages[1]!.box);
  });
}
