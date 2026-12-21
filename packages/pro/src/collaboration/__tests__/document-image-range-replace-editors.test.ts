/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A picture inserted over a selected text range replaces the range in one transaction. Two
// editors on one room must converge on that write through concurrent edits, history,
// deletion of the replaced words by the other participant, reconnect, and save and reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { listBookmarks } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('image-range-replace-editors', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const opened: { editor: Editor; container: HTMLElement }[] = [];
const png = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (char) => char.charCodeAt(0)
);
const image = {
  type: 'insertImage' as const,
  data: png,
  mime: 'image/png' as const,
  widthPoints: 12,
  heightPoints: 12,
};
const source = () =>
  zipDocument(
    '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>' + '<w:p><w:r><w:t>Bravo</w:t></w:r></w:p><w:sectPr/>'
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
    imageDecodePort: {
      decode: async () => ({ pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 }),
    },
    modules: [collaborationModule({ session: peer.room.session })],
  });
  opened.push({ editor, container });
  return editor;
}

function select(editor: Editor, paragraph: number, offset: number, end = offset) {
  const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset: end },
  });
}

test('a picture that replaces a range converges through concurrent edits, history, and reopen', async () => {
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
  select(alice, 0, 1, 4);
  expect(await alice.executeImageCommand(image)).toEqual({ ok: true, changed: true });
  select(bob, 1, 0);
  expect(bob.exec({ type: 'insertText', text: 'C' }).ok).toBe(true);
  peers.resume();
  same();
  expect(bob.surface!.session.bodyText()).toBe('A￼a\nCBravo');

  // One undo step takes the picture out and brings the replaced words back, on both editors.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  same();
  expect(bob.surface!.session.bodyText()).toBe('Alpha\nCBravo');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  same();
  expect(bob.surface!.session.bodyText()).toBe('A￼a\nCBravo');

  const container = document.createElement('div');
  document.body.append(container);
  const reopened = createDocxEditor({ container, document: await alice.save() });
  opened.push({ editor: reopened, container });
  expect(reopened.surface!.session.bodyText()).toBe('A￼a\nCBravo');
  expect(container.querySelector('[data-drawing-node-id]')).not.toBeNull();

  bob.destroy();
  harness.leave(peers.bob);
  const joined = open(await harness.join(peers.alice, 'joined'));
  expect(packageFingerprint(joined.surface!.session.currentPackage())).toBe(
    packageFingerprint(alice.surface!.session.currentPackage())
  );
});

test('a picture replaces a range while the other editor deletes those words', async () => {
  const peers = await harness.pair(source());
  const alice = open(peers.alice);
  const bob = open(peers.bob);

  peers.pause();
  select(alice, 0, 1, 4);
  expect((await alice.executeImageCommand(image)).ok).toBe(true);
  select(bob, 0, 0, 5);
  expect(bob.exec({ type: 'deleteText' }).ok).toBe(true);
  peers.resume();
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  const left = alice.surface!.session.currentPackage();
  expect(packageFingerprint(left)).toBe(packageFingerprint(bob.surface!.session.currentPackage()));
  expect(alice.surface!.session.bodyText()).toBe(bob.surface!.session.bodyText());
  expect(alice.surface!.session.bodyText()).not.toContain('lph');
});

test('a remote edit during the decode makes a range replacement stale and changes nothing', async () => {
  const peers = await harness.pair(source());
  const alice = open(peers.alice);
  const bob = open(peers.bob);
  select(alice, 0, 1, 4);
  const pending = alice.executeImageCommand(image);
  select(bob, 0, 0);
  expect(bob.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
  peers.bob.room.session.flushPendingJournals();
  const before = packageFingerprint(alice.surface!.session.currentPackage());
  expect((await pending).ok).toBe(false);
  expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(before);
  expect(alice.surface!.session.bodyText()).toBe('ZAlpha\nBravo');
});

for (const marked of [false, true])
  test(
    'a picture replacement across body paragraphs keeps the collaboration checks' +
      (marked ? ' with bookmarks' : ''),
    async () => {
      // w:bookmarkStart (CT_Bookmark, §17.13.6.2) and w:bookmarkEnd
      // (CT_MarkupRange, §17.13.6.1) stay on the complete collaboration plan.
      const blocks = Array.from({ length: 36 }, (_, id) => {
        const word = '<w:r><w:t>Alpha</w:t></w:r>';
        return marked
          ? '<w:p><w:bookmarkStart w:id="' +
              id +
              '" w:name="Item' +
              id +
              '"/>' +
              word +
              '<w:bookmarkEnd w:id="' +
              id +
              '"/></w:p>'
          : '<w:p>' + word + '</w:p>';
      }).join('');
      const peers = await harness.pair(zipDocument(blocks + '<w:sectPr/>'));
      const alice = open(peers.alice);
      const bob = open(peers.bob);
      const surface = alice.surface!;
      const ids = surface.session.paragraphIds();
      surface.setSelection({
        anchor: { paragraphId: ids[34]!, offset: 4 },
        head: { paragraphId: ids[0]!, offset: 1 },
      });
      const before = packageFingerprint(surface.session.currentPackage());
      expect(alice.canExecuteImageCommand(image)).toEqual({ ok: true });
      expect(packageFingerprint(surface.session.currentPackage())).toBe(before);
      peers.pause();
      expect(await alice.executeImageCommand(image)).toEqual({ ok: true, changed: true });
      select(bob, 35, 0);
      expect(bob.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
      peers.resume();
      const same = (bookmarks: number) => {
        peers.alice.room.session.flushPendingJournals();
        peers.bob.room.session.flushPendingJournals();
        const left = surface.session.currentPackage();
        const right = bob.surface!.session.currentPackage();
        expect(listBookmarks(surface.session.part())).toHaveLength(marked ? bookmarks : 0);
        expect(packageFingerprint(left)).toBe(packageFingerprint(right));
        expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
      };
      same(3);
      expect(surface.session.bodyText()).toBe('A\ufffca\nZAlpha');
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      same(36);
      expect(surface.session.bodyText()).toBe('Alpha\n'.repeat(35) + 'ZAlpha');
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      same(3);
      expect(surface.session.bodyText()).toBe('A\ufffca\nZAlpha');
    }
  );
