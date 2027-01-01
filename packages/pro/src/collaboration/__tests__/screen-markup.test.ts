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
const harness = createPeerHarness('screen-markup', { offlineEditing: true });
const editors: ReturnType<typeof createDocxEditor>[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

function open(peer: Peer, index = -1) {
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
  const paragraphId = surface.session.paragraphIds().at(index)!;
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

test('XML cues and proofing marks keep peer selections and history at the same model positions', async () => {
  const peers = await harness.pair(
    docx(
      '<w:p><w:customXml w:element="Guide"/><w:proofErr w:type="spellStart"/>' +
        '<w:r><w:t>South</w:t></w:r><w:proofErr w:type="spellEnd"/></w:p>',
      '<w:showXMLTags/><w:alwaysShowPlaceholderText/>'
    )
  );
  const a = open(peers.alice),
    b = open(peers.bob);
  const check = async (tail: string) => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    for (const { surface, editor, container } of [a, b]) {
      expect(surface.session.bodyText().split('\n').at(-1)).toBe(tail);
      expect(container.querySelector('[data-docx-xml="placeholder"]')?.textContent).toBe('Guide');
      expect(container.querySelectorAll('[data-docx-xml]')).toHaveLength(3);
      expect(container.querySelector('[data-docx-proof-error="spelling"]')).toBeTruthy();
      const restored = document.createElement('div');
      const again = createDocxEditor({
        container: restored,
        document: await editor.save(),
        fonts: [],
      });
      try {
        expect(again.surface!.session.bodyText()).toBe(surface.session.bodyText());
        expect(restored.querySelectorAll('[data-docx-xml]')).toHaveLength(3);
        expect(restored.querySelector('[data-docx-proof-error="spelling"]')).toBeTruthy();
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
  expect(joined.container.querySelectorAll('[data-docx-xml]')).toHaveLength(3);
  expect(joined.container.querySelector('[data-docx-proof-error="spelling"]')).toBeTruthy();
});

test('editing the last paragraph updates a block prompt in the first paragraph on both peers', async () => {
  const peers = await harness.pair(
    docx(
      '<w:customXml w:element="Trip"><w:customXmlPr><w:placeholder w:val="Choose"/>' +
        '</w:customXmlPr><w:p/><w:p/></w:customXml>'
    )
  );
  const a = open(peers.alice);
  const b = open(peers.bob);
  function check(text: string) {
    for (const peer of [peers.alice, peers.bob]) peer.room.session.flushPendingJournals();
    for (const { container, surface } of [a, b]) {
      // Read the published layout after the peer processes the remote edit.
      expect(surface.layout().revision).toBe(surface.session.packageRevision());
      expect(surface.session.bodyText().split('\n').at(-1)).toBe(text);
      expect(container.querySelector('[data-docx-xml="placeholder"]')?.textContent).toBe(
        text ? undefined : 'Choose'
      );
    }
  }
  check('');
  a.select(0);
  a.surface.type('Set');
  a.surface.flushPendingInput();
  check('Set');
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  check('');
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  check('Set');
});

test('peers edit and reopen the same cell inside an XML row', async () => {
  const peers = await harness.pair(
    docx(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
        '<w:customXml w:element="hours"><w:tr>' +
        '<w:customXml w:element="gate"><w:tc><w:p><w:r><w:t>North</w:t></w:r></w:p></w:tc></w:customXml>' +
        '<w:tc><w:p><w:r><w:t>Noon</w:t></w:r></w:p></w:tc>' +
        '</w:tr></w:customXml></w:tbl><w:p><w:r><w:t>End</w:t></w:r></w:p>',
      '<w:showXMLTags/>'
    )
  );
  const a = open(peers.alice, 0);
  const b = open(peers.bob, 0);
  const check = async (value: string) => {
    for (const peer of [peers.alice, peers.bob]) peer.room.session.flushPendingJournals();
    for (const { surface, editor, container } of [a, b]) {
      expect(surface.session.bodyText()).toBe(value + '\nNoon\nEnd');
      expect(container.querySelectorAll('[data-docx-xml]')).toHaveLength(4);
      const restored = document.createElement('div');
      const reopened = createDocxEditor({
        container: restored,
        document: await editor.save(),
        fonts: [],
      });
      try {
        expect(reopened.surface!.session.bodyText()).toBe(value + '\nNoon\nEnd');
        expect(restored.querySelectorAll('[data-docx-xml]')).toHaveLength(4);
      } finally {
        reopened.destroy();
      }
    }
  };
  await check('North');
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
    expect(remote[edge].nodeId).toBe(b.surface.session.paragraphIds()[0]!);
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
  await check('Nth!');
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  await check('North!');
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  await check('Nth!');
  const joined = open(await harness.join(peers.alice, 'joined'), 0);
  expect(joined.surface.session.bodyText()).toBe('Nth!\nNoon\nEnd');
  expect(joined.container.querySelectorAll('[data-docx-xml]')).toHaveLength(4);
});
