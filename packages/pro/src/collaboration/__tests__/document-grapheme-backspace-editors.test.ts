/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Backspace removes an emoji cluster whole and a combining mark on its own. Two editors on one
// room must converge on those wider and narrower deletions through concurrent edits, history,
// deletion of the same character by the other participant, reconnect, and save and reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('grapheme-backspace-editors', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const opened: { editor: Editor; container: HTMLElement }[] = [];
const EMOJI = '\u{1F44D}\u{1F3FD}';
const MARKED = '\u{915}\u{93F}';
const source = () =>
  zipDocument(
    `<w:p><w:r><w:t>a${EMOJI}b</w:t></w:r></w:p>` +
      `<w:p><w:r><w:t>c${MARKED}d</w:t></w:r></w:p><w:sectPr/>`
  );

afterEach(() => {
  for (const { editor, container } of opened.splice(0)) {
    editor.destroy();
    container.remove();
  }
  harness.cleanup();
});

function open(peer: Peer): Editor {
  peer.detach();
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    modules: [collaborationModule({ session: peer.room.session })],
  });
  opened.push({ editor, container });
  return editor;
}

function caret(editor: Editor, paragraph: number, offset: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

test('emoji and mark deletions converge through concurrent edits, history, and reopen', async () => {
  const peers = await harness.pair(source());
  const alice = open(peers.alice);
  const bob = open(peers.bob);
  const same = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
  };

  peers.pause();
  caret(alice, 0, 1 + EMOJI.length);
  alice.surface!.deleteBackward();
  caret(bob, 1, 1 + MARKED.length);
  bob.surface!.deleteBackward();
  peers.resume();
  same();
  expect(alice.surface!.session.bodyText()).toBe('ab\nc\u{915}d');

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  same();
  expect(bob.surface!.session.bodyText()).toBe(`a${EMOJI}b\nc\u{915}d`);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  same();

  const container = document.createElement('div');
  document.body.append(container);
  const reopened = createDocxEditor({ container, document: await alice.save() });
  opened.push({ editor: reopened, container });
  expect(reopened.surface!.session.bodyText()).toBe('ab\nc\u{915}d');

  bob.destroy();
  harness.leave(peers.bob);
  const joined = open(await harness.join(peers.alice, 'joined'));
  expect(packageFingerprint(joined.surface!.session.currentPackage())).toBe(
    packageFingerprint(alice.surface!.session.currentPackage())
  );
});

test('both editors delete the same emoji at once and converge without a half pair', async () => {
  const peers = await harness.pair(source());
  const alice = open(peers.alice);
  const bob = open(peers.bob);
  peers.pause();
  caret(alice, 0, 1 + EMOJI.length);
  alice.surface!.deleteBackward();
  caret(bob, 0, 1);
  bob.surface!.deleteForward();
  peers.resume();
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
    packageFingerprint(bob.surface!.session.currentPackage())
  );
  expect(alice.surface!.session.bodyText()).toBe('ab\nc\u{915}\u{93F}d');
});
