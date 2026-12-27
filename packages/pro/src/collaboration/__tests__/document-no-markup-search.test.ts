/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The `noMarkup` text projection with two participants. One participant's tracked deletion
// (`w:del`, CT_RunTrackChange, ECMA-376 Part 1, 17.13.5.14) leaves the other's search text, and
// a tracked edit of a match that covers it synchronizes, undoes, and survives save and reopen.

import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createServerAutomationHost, type AutomationHost } from '@docx-editor.dev/core/automation';
import { createBrowserAutomationHost, createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

function bodyOf(host: AutomationHost) {
  const document = host.execute({ operations: [{ op: 'getDocument' }] }).results[0];
  if (document?.status !== 'ok' || document.value.kind !== 'handle') throw new Error('no document');
  const body = host.execute({ operations: [{ op: 'getBody', document: document.value.handle }] })
    .results[0];
  if (body?.status !== 'ok' || body.value.kind !== 'handle') throw new Error('no body');
  return body.value.handle;
}

function read(host: AutomationHost, projection: 'noMarkup' | 'original'): string {
  const result = host.execute({
    operations: [{ op: 'getText', target: bodyOf(host), projection }],
  }).results[0];
  if (result?.status !== 'ok' || result.value.kind !== 'text') throw new Error('no text');
  return result.value.text;
}

function find(host: AutomationHost, text: string, projection: 'noMarkup' | 'allMarkup') {
  const result = host.execute({
    operations: [{ op: 'search', scope: { body: bodyOf(host) }, text, options: { projection } }],
  }).results[0];
  if (result?.status !== 'ok' || result.value.kind !== 'spans') throw new Error('no spans');
  return result.value.spans;
}

/** Replace the one `allMarkup` or `noMarkup` match of `from` as a tracked edit. */
function propose(
  host: AutomationHost,
  author: string,
  from: string,
  to: string,
  projection: 'noMarkup' | 'allMarkup' = 'allMarkup'
) {
  const spans = find(host, from, projection);
  expect(spans).toHaveLength(1);
  const response = host.execute({
    operations: [
      { op: 'setChangeTrackingMode', mode: 'TrackMineOnly', author },
      { op: 'replaceSpan', span: spans[0]!, text: to },
    ],
  });
  expect(response.ok).toBe(true);
}

test('a peer deletion leaves noMarkup text, and a tracked edit across it converges', async () => {
  const harness = createPeerHarness('no-markup-search', { offlineEditing: true });
  const pair = await harness.pair(
    zipDocument('<w:p><w:r><w:t>Vendor will provision Acme with parts.</w:t></w:r></w:p>')
  );
  const peers = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    return { container, editor, host: createBrowserAutomationHost(editor), room: peer.room };
  });
  const [alice, bob] = peers;
  const sync = () => {
    for (const peer of peers) peer.room.session.flushPendingJournals();
  };
  const texts = (projection: 'noMarkup' | 'original') =>
    peers.map((peer) => read(peer.host, projection));
  const both = (text: string) => [text, text];
  try {
    propose(alice!.host, 'Alice', 'provision ', '');
    sync();
    expect(texts('noMarkup')).toEqual(both('Vendor will Acme with parts.'));
    expect(find(bob!.host, 'will Acme', 'allMarkup')).toEqual([]);

    // Bob's match covers Alice's deletion while Alice edits the same paragraph.
    pair.pause();
    propose(bob!.host, 'Bob', 'will Acme', 'shall supply Acme', 'noMarkup');
    propose(alice!.host, 'Alice', 'parts', 'tools');
    sync();
    pair.resume();
    sync();
    expect(texts('noMarkup')).toEqual(both('Vendor shall supply Acme with tools.'));
    expect(texts('original')).toEqual(both('Vendor will provision Acme with parts.'));

    bob!.editor.exec({ type: 'undo' });
    sync();
    expect(texts('noMarkup')).toEqual(both('Vendor will Acme with tools.'));
    bob!.editor.exec({ type: 'redo' });
    sync();
    expect(texts('noMarkup')).toEqual(both('Vendor shall supply Acme with tools.'));

    const saved = new Uint8Array(await alice!.editor.save());
    const reopened = createServerAutomationHost(saved);
    if (!reopened.ok) throw new Error(reopened.reason);
    expect(read(reopened.host, 'noMarkup')).toBe('Vendor shall supply Acme with tools.');
    expect(find(reopened.host, 'Vendor shall supply Acme', 'noMarkup')).toHaveLength(1);
  } finally {
    for (const peer of peers) {
      peer.host.dispose?.();
      peer.editor.destroy();
      peer.container.remove();
    }
    harness.cleanup();
  }
});
