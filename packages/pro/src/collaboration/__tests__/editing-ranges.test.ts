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
const harness = createPeerHarness('editing-ranges', { offlineEditing: true });
const editors: ReturnType<typeof createDocxEditor>[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

function open(peer: Peer) {
  peer.detach();
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    fonts: [],
    modules: [collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds().at(-1)!;
  return {
    editor,
    container,
    surface,
    select(from: number, to = from) {
      surface.setSelection({
        anchor: { paragraphId, offset: from },
        head: { paragraphId, offset: to },
      });
    },
  };
}

const insert = { type: 'insertText', text: 'S' } as const;

test('two editors enforce the same exception as text moves and after reconnect', async () => {
  const peers = await harness.pair(
    docx(
      '<w:p><w:r><w:t>[</w:t></w:r><w:permStart w:id="7" w:edGrp="everyone"/>' +
        '<w:r><w:t>South</w:t></w:r><w:permEnd w:id="7"/><w:r><w:t>]</w:t></w:r></w:p>',
      '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>'
    )
  );
  const a = open(peers.alice);
  const b = open(peers.bob);
  const check = async (value: string) => {
    for (const peer of [peers.alice, peers.bob]) peer.room.session.flushPendingJournals();
    for (const { editor, surface, select } of [a, b]) {
      expect(surface.session.bodyText().split('\n').at(-1)).toBe(value);
      expect(editor.snapshot().documentProtection).toMatchObject({
        edit: 'readOnly',
        enforced: true,
      });
      select(0);
      expect(editor.exec(insert)).toMatchObject({ ok: false, code: 'locked' });
      select(value.length);
      expect(editor.can(insert).ok).toBe(false);
      select(value.length - 1);
      expect(editor.can(insert).ok).toBe(true);
      const again = createDocxEditor({
        container: document.createElement('div'),
        document: await editor.save(),
        fonts: [],
      });
      try {
        expect(again.surface!.session.bodyText()).toBe(surface.session.bodyText());
        const paragraphId = again.surface!.session.paragraphIds().at(-1)!;
        for (const offset of [0, 1, value.length - 1, value.length]) {
          const point = { paragraphId, offset };
          again.surface!.setSelection({ anchor: point, head: point });
          expect(again.can(insert).ok).toBe(offset > 0 && offset < value.length);
        }
      } finally {
        again.destroy();
      }
    }
  };
  await check('[South]');
  a.select(2, 4);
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
  b.select(6);
  b.surface.type('!');
  peers.resume();
  await check('[Sth!]');
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  await check('[South!]');
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  await check('[Sth!]');
  b.select(1, 5);
  expect(b.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  await check('[]');
  a.select(1);
  a.surface.type('East');
  await check('[East]');
  const joined = open(await harness.join(peers.alice, 'joined'));
  expect(joined.surface.session.bodyText()).toBe(a.surface.session.bodyText());
  joined.select(0);
  expect(joined.editor.can(insert).ok).toBe(false);
  joined.select(2);
  expect(joined.editor.can(insert).ok).toBe(true);
});
