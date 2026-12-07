/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Typed keys wait in the surface's type buffer and land at the selection. A peer's commit
// carries that selection only when its layout pass publishes. A snapshot read in between
// landed the buffer at the offset the caret had before the peer's text arrived (#2673).
// Typed text: ECMA-376 Part 1 §17.3.3.31 `t` (`CT_Text`) in §17.3.2.25 `r` (`CT_R`).
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  canonicalOoxmlFingerprint,
  paragraphTextOf,
  readOoxmlPackage,
} from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('concurrent-typing-buffer-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function pair() {
  const peers = await harness.pair(
    zipDocument('<w:p><w:r><w:t>Shared</w:t></w:r></w:p><w:sectPr/>')
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const deliver = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  return { alice, bob, deliver, pause: peers.pause, resume: peers.resume };
}

function caretAtEnd(editor: Editor): string {
  const match = editor.findMatches('Shared')[0]!;
  const end = { paragraphId: match.blockId, offset: match.start + match.length };
  editor.surface!.setSelection({ anchor: end, head: end });
  return match.blockId;
}

function textOf(editor: Editor, paragraphId: string): string {
  editor.surface!.layout();
  return paragraphTextOf(editor.surface!.session.part(), paragraphId) ?? '';
}

async function savedFingerprint(editor: Editor): Promise<string> {
  const loaded = readOoxmlPackage(new Uint8Array(await editor.save()));
  if (!loaded.ok) throw new Error(loaded.reason);
  return canonicalOoxmlFingerprint(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
}

const count = (text: string, token: string) => text.split(token).length - 1;

// Both role orders: the shared document orders two inserts at one offset by participant, so
// only one order puts the peer's text before the typist's own first keys.
for (const typistName of ['alice', 'bob'] as const) {
  test(`buffered typing after a peer's commit keeps its order (${typistName} types)`, async () => {
    const { alice, bob, deliver, pause, resume } = await pair();
    const [typist, peer] = typistName === 'alice' ? [alice, bob] : [bob, alice];
    const paragraphId = caretAtEnd(typist);
    caretAtEnd(peer);

    // Both type at the same place before either sees the other.
    pause();
    expect(typist.exec({ type: 'insertText', text: '[T' }).ok).toBe(true);
    expect(peer.exec({ type: 'insertText', text: '[P1]' }).ok).toBe(true);
    // The typist's next keys wait in the buffer while the peer's commit arrives.
    typist.surface!.enqueueType('1]');
    resume();
    deliver();
    // A host read the snapshot, as a framework adapter does on each change. The read must not
    // land the buffer at the caret's offset from before the peer's text.
    typist.snapshot();
    await settle();
    await settle();
    deliver();

    const typistText = textOf(typist, paragraphId);
    expect(textOf(peer, paragraphId)).toBe(typistText);
    expect(count(typistText, '[T1]')).toBe(1);
    expect(count(typistText, '[P1]')).toBe(1);
    expect(typistText.startsWith('Shared')).toBe(true);
    expect(typistText.length).toBe('Shared[T1][P1]'.length);
    expect(await savedFingerprint(typist)).toBe(await savedFingerprint(peer));

    // Undo removes only the typist's own text, on both participants. The peer's commit ended
    // the typing run, so the keys before it and the keys after it are two steps.
    for (const step of [0, 1]) expect(typist.exec({ type: 'undo' }).ok, `undo ${step}`).toBe(true);
    deliver();
    expect(textOf(typist, paragraphId)).toBe('Shared[P1]');
    expect(textOf(peer, paragraphId)).toBe('Shared[P1]');
    for (const step of [0, 1]) expect(typist.exec({ type: 'redo' }).ok, `redo ${step}`).toBe(true);
    deliver();
    expect(textOf(peer, paragraphId)).toBe(typistText);

    // A saved copy reopens with the same text.
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: new Uint8Array(await typist.save()),
    });
    editors.push(reopened);
    for (let attempt = 0; attempt < 50 && !reopened.surface; attempt += 1) await settle();
    expect(reopened.findMatches(typistText)).toHaveLength(1);
  });
}

// A host that moves the caret while keys wait lands them at the caret they were typed at.
test("buffered typing lands before a host selection move after a peer's commit", async () => {
  const { alice, bob, deliver, pause, resume } = await pair();
  // Both role orders: in one, the peer's text comes before the typist's first keys.
  for (const [round, typist, peer] of [
    [1, alice, bob],
    [2, bob, alice],
  ] as const) {
    const paragraphId = caretAtEnd(typist);
    caretAtEnd(peer);
    pause();
    expect(typist.exec({ type: 'insertText', text: `[T${round}` }).ok).toBe(true);
    expect(peer.exec({ type: 'insertText', text: `[P${round}]` }).ok).toBe(true);
    typist.surface!.enqueueType(']');
    resume();
    deliver();
    typist.surface!.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 0 },
    });
    await settle();
    deliver();
    const text = textOf(typist, paragraphId);
    expect(textOf(peer, paragraphId)).toBe(text);
    expect(count(text, `[T${round}]`)).toBe(1);
    expect(count(text, `[P${round}]`)).toBe(1);
    // The next round types after this one's text.
    for (const editor of [alice, bob]) {
      const end = { paragraphId, offset: text.length };
      editor.surface!.setSelection({ anchor: end, head: end });
    }
  }
});

// A host that writes back the caret it read, as a focus restore does, keeps the keys in order.
test("a same-position host write keeps buffered keys in order after a peer's commit", async () => {
  const { alice, bob, deliver, pause, resume } = await pair();
  for (const [round, typist, peer] of [
    [1, alice, bob],
    [2, bob, alice],
  ] as const) {
    const paragraphId = caretAtEnd(typist);
    caretAtEnd(peer);
    pause();
    expect(typist.exec({ type: 'insertText', text: `[S${round}` }).ok).toBe(true);
    expect(peer.exec({ type: 'insertText', text: `[Q${round}]` }).ok).toBe(true);
    // The host reads the caret before the key and the peer's commit, and writes it back after.
    const caret = typist.surface!.state().selection;
    typist.surface!.enqueueType('1');
    resume();
    deliver();
    typist.surface!.setSelection({ anchor: caret.anchor, head: caret.head });
    await settle();
    typist.surface!.enqueueType(']');
    await settle();
    deliver();
    const text = textOf(typist, paragraphId);
    expect(textOf(peer, paragraphId)).toBe(text);
    expect(count(text, `[S${round}1]`)).toBe(1);
    expect(count(text, `[Q${round}]`)).toBe(1);
  }
});

test('a host caret move during selection notification lands earlier keys at the mapped caret', async () => {
  const { alice, bob, deliver, pause, resume } = await pair();
  const paragraphId = caretAtEnd(alice);
  const start = { paragraphId, offset: 0 };
  bob.surface!.setSelection({ anchor: start, head: start });
  pause();
  expect(bob.exec({ type: 'insertText', text: 'XY' }).ok).toBe(true);
  alice.surface!.enqueueType('ab');
  resume();
  deliver();
  let moved = false;
  const off = alice.on('selectionChange', () => {
    if (moved) return;
    moved = true;
    alice.surface!.setSelection({ anchor: start, head: start });
  });
  try {
    alice.surface!.flushPendingInput();
    expect(moved).toBe(true);
    deliver();
    expect(textOf(alice, paragraphId)).toBe('XYSharedab');
    expect(textOf(bob, paragraphId)).toBe('XYSharedab');
    expect(alice.surface!.state().selection.head.offset).toBe(0);
  } finally {
    off();
  }
});

test('a host can set an absolute offset after a peer edit when no keys are buffered', async () => {
  const { alice, bob, deliver, pause, resume } = await pair();
  const paragraphId = caretAtEnd(alice);
  const start = { paragraphId, offset: 0 };
  bob.surface!.setSelection({ anchor: start, head: start });
  pause();
  expect(bob.exec({ type: 'insertText', text: 'XY' }).ok).toBe(true);
  resume();
  deliver();
  const target = { paragraphId, offset: 6 };
  alice.surface!.setSelection({ anchor: target, head: target });
  expect(textOf(alice, paragraphId)).toBe('XYShared');
  expect(alice.surface!.state().selection.head.offset).toBe(6);
});

test('a host can apply an absolute offset even when it matches the caret before pending typing', async () => {
  const { alice, bob, deliver, pause, resume } = await pair();
  const paragraphId = caretAtEnd(alice);
  const start = { paragraphId, offset: 0 };
  bob.surface!.setSelection({ anchor: start, head: start });
  pause();
  expect(bob.exec({ type: 'insertText', text: 'XY' }).ok).toBe(true);
  alice.surface!.enqueueType('ab');
  resume();
  deliver();
  const target = { paragraphId, offset: 6 };
  alice.surface!.setSelection({ anchor: target, head: target }, { flushPendingInput: true });
  deliver();
  expect(textOf(alice, paragraphId)).toBe('XYSharedab');
  expect(textOf(bob, paragraphId)).toBe('XYSharedab');
  expect(alice.surface!.state().selection.head.offset).toBe(6);
});
