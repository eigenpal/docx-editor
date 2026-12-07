/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A host `change` listener that throws while an edit commits (#2683). The listener ran inside
// the store transaction, so its error skipped the collaboration journal and the post-edit
// caret: the peer never received the text, and the buffered keys landed a second time.
// Typed text: ECMA-376 Part 1 §17.3.3.31 `t` (`CT_Text`) in §17.3.2.25 `r` (`CT_R`).
import { afterEach, expect, spyOn, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { DocxEditor } from '@docx-editor.dev/editor-api';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  canonicalOoxmlFingerprint,
  paragraphTextOf,
  readOoxmlPackage,
} from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('typing-listener-error-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const HOST_ERROR = new Error('host listener failed');

function mountEditor(peer: Peer, container = document.createElement('div')): Editor {
  peer.detach();
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    modules: [collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  return editor;
}

const seed = () => zipDocument('<w:p><w:r><w:t>Shared</w:t></w:r></w:p><w:sectPr/>');

async function pair() {
  const peers = await harness.pair(seed());
  const alice = mountEditor(peers.alice);
  const bob = mountEditor(peers.bob);
  const deliver = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  return { alice, bob, deliver, pause: peers.pause, resume: peers.resume };
}

function caretAt(editor: Editor, offset: number): string {
  const paragraphId = editor.findMatches('Shared')[0]!.blockId;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
  return paragraphId;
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

/** Arms one throw in the next `change` event `editor` emits. */
function throwOnNextChange(editor: Editor): () => number {
  let armed = true;
  let heard = 0;
  editor.on('change', () => {
    if (!armed) return;
    armed = false;
    heard += 1;
    throw HOST_ERROR;
  });
  return () => heard;
}

/** Runs `run` and returns what it threw, or `undefined`. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

const LANDS = {
  // Buffered keys, flushed after a peer's commit moved the caret's paragraph.
  buffered: (editor: Editor, text: string) => {
    editor.surface!.enqueueType(text);
    return thrownBy(() => editor.surface!.flushPendingInput());
  },
  // The automation command, which commits at once.
  command: (editor: Editor, text: string) =>
    thrownBy(() => editor.exec({ type: 'insertText', text })),
};

for (const [lane, land] of Object.entries(LANDS)) {
  test(`a throwing change listener keeps ${lane} typing whole on both peers`, async () => {
    const { alice, bob, deliver, pause, resume } = await pair();
    const paragraphId = caretAt(alice, 6);
    caretAt(bob, 0);

    // A peer edits the same paragraph while the typist's keys are on the way.
    pause();
    expect(bob.exec({ type: 'insertText', text: '[P]' }).ok).toBe(true);
    resume();
    deliver();
    await settle();
    const heard = throwOnNextChange(alice);

    // The listener's own error reaches the caller once, after the commit completed.
    expect(land(alice, 'ab')).toBe(HOST_ERROR);
    expect(heard()).toBe(1);
    expect(alice.surface!.state().selection.head.offset).toBe('[P]Sharedab'.length);
    alice.surface!.flushPendingInput();
    // Later keys follow the first ones.
    alice.surface!.enqueueType('c');
    alice.surface!.flushPendingInput();
    await settle();
    deliver();
    expect(textOf(alice, paragraphId)).toBe('[P]Sharedabc');
    expect(textOf(bob, paragraphId)).toBe('[P]Sharedabc');
    expect(await savedFingerprint(alice)).toBe(await savedFingerprint(bob));

    // Undo removes the typist's keys on both peers, and keeps the peer's text.
    for (let step = 0; step < 4 && textOf(alice, paragraphId) !== '[P]Shared'; step += 1) {
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    }
    expect(textOf(alice, paragraphId)).toBe('[P]Shared');
    deliver();
    expect(textOf(bob, paragraphId)).toBe('[P]Shared');
    for (let step = 0; step < 4 && textOf(alice, paragraphId) !== '[P]Sharedabc'; step += 1) {
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    }
    expect(textOf(alice, paragraphId)).toBe('[P]Sharedabc');
    deliver();
    expect(textOf(bob, paragraphId)).toBe('[P]Sharedabc');

    // A saved copy reopens with the text once.
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: new Uint8Array(await alice.save()),
    });
    editors.push(reopened);
    for (let attempt = 0; attempt < 50 && !reopened.surface; attempt += 1) await settle();
    expect(reopened.findMatches('[P]Sharedabc')).toHaveLength(1);
    expect(reopened.findMatches('abab')).toHaveLength(0);
  });
}

// A split or paste with buffered keys ahead of it, while a `change` listener throws. Each
// `paragraphsChange` lists the shared ids that the collaboration session gives the new
// paragraphs, and every listed id reads back in the listener (§17.3.1.22 `p`, `CT_P`).
const STRUCTURAL = {
  splitParagraph: { command: { type: 'splitParagraph' }, after: ['Shab', 'ared'] },
  paste: {
    command: { type: 'paste', text: 'One\nTwo', html: '<p>One</p><p>Two</p>' },
    after: ['ShabOne', 'Twoared'],
  },
} as const;

for (const [name, { command, after }] of Object.entries(STRUCTURAL)) {
  test(`a throwing change listener keeps buffered keys and a ${name} whole on both peers`, async () => {
    const { alice, bob, deliver } = await pair();
    caretAt(alice, 2);
    const unread: string[] = [];
    const sources = new Set<string>();
    const follow = (editor: Editor) =>
      editor.on('paragraphsChange', (event) => {
        sources.add(`${editor === alice ? 'alice' : 'bob'}:${event.source}`);
        for (const id of [...event.added, ...event.changed]) {
          if (!editor.getParagraphText(id)) unread.push(id);
        }
      });
    follow(alice);
    follow(bob);
    alice.surface!.enqueueType('ab');
    const heard = throwOnNextChange(alice);
    expect(thrownBy(() => alice.exec(command))).toBe(HOST_ERROR);
    expect(heard()).toBe(1);
    deliver();
    await settle();
    deliver();
    const texts = (editor: Editor) => editor.getParagraphs().map((p) => p.text);
    expect(texts(alice)).toEqual([...after]);
    expect(texts(bob)).toEqual([...after]);
    expect(unread).toEqual([]);
    expect(sources).toEqual(new Set(['alice:local', 'bob:remote']));
    // The caret follows the edit, and later keys land there on both peers.
    alice.surface!.enqueueType('c');
    alice.surface!.flushPendingInput();
    deliver();
    expect(texts(bob)).toEqual(texts(alice));
    expect(texts(alice).join('')).toContain(name === 'paste' ? 'Twocared' : 'cared');
    expect(await savedFingerprint(alice)).toBe(await savedFingerprint(bob));

    // Undo removes the edit on both peers, and redo brings it back.
    for (let step = 0; step < 6 && texts(alice).join('|') !== 'Shared'; step += 1) {
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    }
    deliver();
    expect(texts(alice)).toEqual(['Shared']);
    expect(texts(bob)).toEqual(['Shared']);
    for (let step = 0; step < 6 && texts(bob).length === 1; step += 1) {
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      deliver();
    }
    expect(texts(bob)).toEqual(texts(alice));
    expect(unread).toEqual([]);

    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: new Uint8Array(await bob.save()),
    });
    editors.push(reopened);
    for (let attempt = 0; attempt < 50 && !reopened.surface; attempt += 1) await settle();
    expect(reopened.getParagraphs().map((p) => p.text)).toEqual(texts(alice));
  });
}

async function expectRemoteError(run: () => Promise<void>): Promise<void> {
  // Observe the uncaught error without letting the test runner treat it as its own failure.
  const enqueue = globalThis.queueMicrotask.bind(globalThis);
  const reported: unknown[] = [];
  const microtasks = spyOn(globalThis, 'queueMicrotask').mockImplementation((callback) =>
    enqueue(() => {
      try {
        callback();
      } catch (error) {
        if (error !== HOST_ERROR) throw error;
        reported.push(error);
      }
    })
  );
  try {
    await run();
    await settle();
    expect(reported).toEqual([HOST_ERROR]);
  } finally {
    microtasks.mockRestore();
  }
}

test("a remote listener error cannot interrupt the sender's command or move its caret", async () => {
  const { alice, bob, deliver } = await pair();
  const id = caretAt(alice, 6);
  const heard = throwOnNextChange(bob);
  await expectRemoteError(async () => {
    expect(alice.exec({ type: 'insertText', text: 'A' }).ok).toBe(true);
    expect(alice.surface!.state().selection.head.offset).toBe(7);
    expect(alice.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
    deliver();
    await settle();
    expect(heard()).toBe(1);
    expect(textOf(alice, id)).toBe('SharedAB');
    expect(textOf(bob, id)).toBe('SharedAB');
    expect(await savedFingerprint(alice)).toBe(await savedFingerprint(bob));
  });
});

test("a visible editor's listener error does not stop a headless agent's next sync", async () => {
  const peers = await harness.pair(seed());
  const visible = mountEditor(peers.alice);
  peers.bob.detach();
  const { document, session } = peers.bob.room;
  const agent = await DocxEditor.createCollaborative(document, session);
  try {
    const heard = throwOnNextChange(visible);
    await expectRemoteError(async () => {
      await agent.run(async (context) => {
        const paragraph = context.document.body.paragraphs.getFirst();
        paragraph.insertText('[AI] ', 'Start');
        await context.sync();
        paragraph.insertText(' [2]', 'End');
        await context.sync();
      });
      session.flushPendingJournals();
      expect(visible.getParagraphs().map((p) => p.text)).toEqual(['[AI] Shared [2]']);
      expect(heard()).toBe(1);
    });
  } finally {
    agent.dispose();
  }
});

for (const event of ['change', 'paragraphsChange'] as const) {
  test(`a delayed peer update with a throwing ${event} handler leaves the receiver editable`, async () => {
    const { alice, bob, deliver, pause, resume } = await pair();
    const id = caretAt(alice, 6);
    pause();
    const off = bob.on(event, () => {
      off();
      throw HOST_ERROR;
    });
    expect(alice.exec({ type: 'insertText', text: 'A' }).ok).toBe(true);
    deliver();
    expect(textOf(bob, id)).toBe('Shared');
    await expectRemoteError(async () => {
      resume();
      await settle();
      expect(bob.surface!.collaborationSession()!.status()).toBe('ready');
      expect(textOf(bob, id)).toBe('SharedA');
      caretAt(bob, 7);
      expect(bob.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
      deliver();
      expect(textOf(bob, id)).toBe('SharedAB');
      expect(textOf(alice, id)).toBe('SharedAB');
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      deliver();
      expect(textOf(alice, id)).toBe('SharedA');
      expect(bob.exec({ type: 'redo' }).ok).toBe(true);
      deliver();
      expect(textOf(alice, id)).toBe('SharedAB');
      expect(await savedFingerprint(alice)).toBe(await savedFingerprint(bob));
    });
  });
}

test('a delayed page resize keeps the receiver editable when a fit-zoom selection listener throws', async () => {
  const peers = await harness.pair(
    zipDocument(
      '<w:p><w:r><w:t>Shared</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>'
    )
  );
  const alice = mountEditor(peers.alice);
  const viewport = document.createElement('div');
  viewport.className = 'docx-editor__scroll-container';
  Object.defineProperty(viewport, 'clientWidth', { value: 900 });
  const container = document.createElement('div');
  viewport.append(container);
  document.body.append(viewport);
  try {
    const bob = mountEditor(peers.bob, container);
    expect(bob.setZoomMode({ type: 'fit', fit: 'pageWidth' }).ok).toBe(true);
    const before = bob.snapshot().zoom;
    peers.pause();
    const off = bob.on('selectionChange', () => {
      off();
      throw HOST_ERROR;
    });
    expect(alice.exec({ type: 'setPageSetup', orientation: 'landscape' }).ok).toBe(true);
    peers.alice.room.session.flushPendingJournals();
    expect(bob.snapshot().zoom).toBe(before);
    await expectRemoteError(async () => {
      peers.resume();
      await settle();
      expect(peers.bob.room.session.status()).toBe('ready');
      expect(bob.snapshot().zoom).toBeLessThan(before);
      const id = caretAt(bob, 6);
      expect(bob.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
      peers.bob.room.session.flushPendingJournals();
      expect(textOf(alice, id)).toBe('SharedZ');
      expect(textOf(bob, id)).toBe('SharedZ');
      expect(await savedFingerprint(alice)).toBe(await savedFingerprint(bob));
    });
  } finally {
    viewport.remove();
  }
});
