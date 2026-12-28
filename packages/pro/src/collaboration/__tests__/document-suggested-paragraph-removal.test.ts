/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Paragraph removals that a browser runtime writes while its editor suggests, on two peers.
//
// The paragraph stays in the room with its text and its mark struck (`w:del` in `w:pPr/w:rPr`,
// CT_TrackChange, ECMA-376 Part 1 §17.13.5.15), so a peer can go on typing in it. Each test lets
// the peers diverge or decide, then checks that they converge and save the same bytes.

import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const ORIGINAL = ['one', 'two', 'three', 'four'];
const BODY = ORIGINAL.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('');

async function room() {
  const harness = createPeerHarness('suggested-paragraph-removal', { offlineEditing: true });
  const pair = await harness.pair(zipDocument(BODY));
  const mount = (peer: typeof pair.alice, author: string) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      author,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    editor.setMode('suggesting');
    return { peer, editor, container, runtime: DocxEditor.createBrowser(editor, { author }) };
  };
  const alice = mount(pair.alice, 'Alice');
  const bob = mount(pair.bob, 'Bob');
  const peers = [alice, bob];
  const sync = () => {
    for (const { peer } of peers) peer.room.session.flushPendingJournals();
  };
  return {
    alice,
    bob,
    sync,
    /** Work on both peers with the connection down, then connect them again. */
    async apart(work: () => Promise<void>) {
      pair.pause();
      await work();
      sync();
      pair.resume();
      sync();
    },
    /** The saved body of both peers, which must be equal. */
    async converged(): Promise<Uint8Array> {
      for (const { peer } of peers) expect(peer.room.session.statusSnapshot().status).toBe('ready');
      const [left, right] = await Promise.all(
        peers.map(async ({ editor }) => new Uint8Array(await editor.save()))
      );
      expect(xmlOf(left!)).toBe(xmlOf(right!));
      return left!;
    },
    close() {
      for (const { runtime, editor, container } of peers) {
        runtime.dispose();
        editor.destroy();
        container.remove();
      }
      harness.cleanup();
    },
  };
}

type Peer = Awaited<ReturnType<typeof room>>['alice'];

const xmlOf = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['word/document.xml']!);
const struckMarks = (xml: string, author: string) =>
  xml.match(new RegExp(`<w:rPr><w:del [^>]*"${author}"[^>]*/></w:rPr>`, 'g'))?.length ?? 0;

const removeAt = (peer: Peer, index: number) =>
  peer.runtime.run(async (context) => {
    const paragraphs = context.document.body.paragraphs.load('items');
    await context.sync();
    paragraphs.items[index]!.delete();
    await context.sync();
  });

const clear = (peer: Peer) =>
  peer.runtime.run(async (context) => {
    context.document.body.clear();
    await context.sync();
  });

const replaceAll = (peer: Peer, text: string) =>
  peer.runtime.run(async (context) => {
    context.document.body.insertText(text, 'Replace');
    await context.sync();
  });

const typeAt = (peer: Peer, index: number, text: string) =>
  peer.runtime.run(async (context) => {
    const paragraphs = context.document.body.paragraphs.load('items');
    await context.sync();
    paragraphs.items[index]!.insertText(text, 'End');
    await context.sync();
  });

async function decided(bytes: Uint8Array, decision: 'acceptAll' | 'rejectAll') {
  const runtime = await DocxEditor.createServer(bytes);
  try {
    return await runtime.run(async (context) => {
      context.document.body.revisions[decision]();
      await context.sync();
      const paragraphs = context.document.body.paragraphs.load('items/text');
      await context.sync();
      return paragraphs.items.map((paragraph) => paragraph.text);
    });
  } finally {
    runtime.dispose();
  }
}

test('a suggested paragraph deletion reaches the peer, who can decide it', async () => {
  for (const decision of ['accept', 'reject'] as const) {
    const r = await room();
    try {
      await removeAt(r.alice, 1);
      r.sync();
      expect(struckMarks(xmlOf(await r.converged()), 'Alice')).toBe(1);

      await r.bob.runtime.run(async (context) => {
        context.document.body.revisions[`${decision}All`]();
        await context.sync();
      });
      r.sync();
      const left = await decided(await r.converged(), 'acceptAll');
      expect(left).toEqual(decision === 'accept' ? ['one', 'three', 'four'] : ORIGINAL);
    } finally {
      r.close();
    }
  }
});

test('typing in a paragraph that a peer deletes at the same time stays a separate suggestion', async () => {
  const r = await room();
  try {
    await r.apart(async () => {
      await removeAt(r.alice, 1);
      await typeAt(r.bob, 1, ' more');
    });
    const saved = await r.converged();
    expect(struckMarks(xmlOf(saved), 'Alice')).toBe(1);
    expect(xmlOf(saved)).toMatch(/<w:ins [^>]*"Bob"[^>]*><w:r><w:t[^>]*> more</);
    expect(await decided(saved, 'rejectAll')).toEqual(ORIGINAL);
  } finally {
    r.close();
  }
});

test('two peers who delete the same paragraph at the same time converge', async () => {
  const r = await room();
  try {
    await r.apart(async () => {
      await removeAt(r.alice, 1);
      await removeAt(r.bob, 1);
    });
    const saved = await r.converged();
    expect(await decided(saved, 'rejectAll')).toEqual(ORIGINAL);
    expect(await decided(saved, 'acceptAll')).toEqual(['one', 'three', 'four']);
  } finally {
    r.close();
  }
});

test('a clear and a replacement converge, and each peer undoes only their own', async () => {
  const r = await room();
  try {
    await r.apart(async () => {
      await clear(r.alice);
      await typeAt(r.bob, 3, '!');
    });
    const cleared = await r.converged();
    expect(await decided(cleared, 'rejectAll')).toEqual(ORIGINAL);

    expect(r.alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    const undone = await r.converged();
    expect(struckMarks(xmlOf(undone), 'Alice')).toBe(0);
    expect(await decided(undone, 'acceptAll')).toEqual(['one', 'two', 'three', 'four!']);

    expect(r.alice.editor.exec({ type: 'redo' }).ok).toBe(true);
    r.sync();
    expect(struckMarks(xmlOf(await r.converged()), 'Alice')).toBe(3);

    expect(r.alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    await replaceAll(r.alice, 'new');
    r.sync();
    const replaced = await r.converged();
    expect(await decided(replaced, 'rejectAll')).toEqual(ORIGINAL);
    expect((await decided(replaced, 'acceptAll')).join('|')).toContain('new');
  } finally {
    r.close();
  }
});
