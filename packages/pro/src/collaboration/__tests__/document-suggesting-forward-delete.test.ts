/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A participant presses Delete again and again in suggesting mode. Each press strikes the next
// character as a tracked deletion (`w:del`, ECMA-376 Part 1, 17.13.5.14), and the caret moves
// past it, so the next press reaches the next character. Both replicas converge through a peer
// typing in the same paragraph, decisions on the deletion, undo and redo, a reconnect, and
// save and reopen.
import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';
import { packageFingerprint } from './document-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const BODY = '<w:p><w:r><w:t xml:space="preserve">Head tail</w:t></w:r></w:p>';

type Editor = ReturnType<typeof createDocxEditor>;

async function room(body = BODY) {
  const harness = createPeerHarness('suggesting-forward-delete', { offlineEditing: true });
  const pair = await harness.pair(zipDocument(body));
  const containers: HTMLElement[] = [];
  const mount = (peer: Peer, author: string): Editor => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    containers.push(container);
    return createDocxEditor({
      author,
      container,
      fonts: [],
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
  };
  const alice = mount(pair.alice, 'Alice');
  const bob = mount(pair.bob, 'Bob');
  expect(bob.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  const sync = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  return {
    pair,
    alice,
    bob,
    sync,
    close() {
      alice.destroy();
      bob.destroy();
      for (const container of containers) container.remove();
      harness.cleanup();
    },
  };
}

function caret(editor: Editor, offset: number): void {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

const text = (editor: Editor) => editor.surface!.session.bodyText();
const caretOffset = (editor: Editor) => editor.surface!.state().selection.head.offset;

async function markup(editor: Editor): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** The struck text of each `w:del`, in document order. */
async function struck(editor: Editor): Promise<string[]> {
  const xml = await markup(editor);
  return [...xml.matchAll(/<w:delText[^>]*>([^<]*)<\/w:delText>/g)].map((match) => match[1]!);
}

function expectConverged(r: Awaited<ReturnType<typeof room>>): void {
  r.sync();
  expect(text(r.alice)).toBe(text(r.bob));
  expect(packageFingerprint(r.alice.surface!.session.currentPackage())).toBe(
    packageFingerprint(r.bob.surface!.session.currentPackage())
  );
}

test('repeated Delete strikes the next character on both peers, and undo takes the run back', async () => {
  const r = await room();
  try {
    caret(r.bob, 1);
    for (let i = 0; i < 3; i++) r.bob.surface!.deleteForward();
    expect(caretOffset(r.bob)).toBe(4);
    expectConverged(r);
    expect(await struck(r.alice)).toEqual(['ead']);
    expect(await markup(r.alice)).toMatch(/<w:del [^>]*w:author="Bob"/);

    // One undo takes back the run of Deletes, and one redo strikes it again.
    r.bob.surface!.undo();
    expectConverged(r);
    expect(await struck(r.alice)).toEqual([]);
    r.bob.surface!.redo();
    expectConverged(r);
    expect(await struck(r.alice)).toEqual(['ead']);

    // Save and reopen keeps the proposal.
    const reopened = createDocxEditor({
      author: 'Dana',
      container: document.body.appendChild(document.createElement('div')),
      fonts: [],
      document: new Uint8Array(await r.alice.save()),
    });
    try {
      expect(await struck(reopened)).toEqual(['ead']);
      expect(text(reopened)).toBe('Head tail');
    } finally {
      reopened.destroy();
    }
  } finally {
    r.close();
  }
});

test('a peer types in the same paragraph between presses', async () => {
  const r = await room();
  try {
    caret(r.bob, 1);
    r.bob.surface!.deleteForward();
    r.sync();
    caret(r.alice, 7);
    r.alice.surface!.type('X');
    r.sync();
    r.bob.surface!.deleteForward();
    r.bob.surface!.deleteForward();
    expectConverged(r);
    expect(text(r.alice)).toBe('Head taXil');
    expect(await struck(r.alice)).toEqual(['ead']);
    expect(caretOffset(r.bob)).toBe(4);
  } finally {
    r.close();
  }
});

for (const decision of ['accept', 'reject'] as const) {
  test(`the other peer ${decision}s the strikes between presses`, async () => {
    const r = await room();
    try {
      caret(r.bob, 1);
      r.bob.surface!.deleteForward();
      r.bob.surface!.deleteForward();
      r.sync();
      const decided = r.alice.exec({
        type: decision === 'accept' ? 'acceptAllRevisions' : 'rejectAllRevisions',
      });
      expect(decided.ok).toBe(true);
      r.sync();
      // The next press strikes "d", the character after the decided text.
      r.bob.surface!.deleteForward();
      expectConverged(r);
      expect(text(r.alice)).toBe(decision === 'accept' ? 'Hd tail' : 'Head tail');
      expect(await struck(r.alice)).toEqual(['d']);
    } finally {
      r.close();
    }
  });
}

test('presses made offline converge after reconnect', async () => {
  const r = await room();
  try {
    r.pair.pause();
    caret(r.bob, 1);
    for (let i = 0; i < 3; i++) r.bob.surface!.deleteForward();
    caret(r.alice, 9);
    r.alice.surface!.type('s');
    r.sync();
    r.pair.resume();
    expectConverged(r);
    expect(text(r.alice)).toBe('Head tails');
    expect(await struck(r.alice)).toEqual(['ead']);
    expect(caretOffset(r.bob)).toBe(4);
  } finally {
    r.close();
  }
});

test('Delete at a paragraph end strikes the mark, then continues in the next paragraph', async () => {
  const r = await room(BODY + '<w:p><w:r><w:t>Next</w:t></w:r></w:p>');
  try {
    caret(r.bob, 9);
    r.bob.surface!.deleteForward();
    r.bob.surface!.deleteForward();
    expectConverged(r);
    const xml = await markup(r.alice);
    expect(xml).toMatch(/<w:pPr><w:rPr><w:del [^>]*w:author="Bob"/);
    expect(await struck(r.alice)).toEqual(['N']);
    // The mark and the character are two undo steps, as a Backspace join and the characters
    // after it are.
    r.bob.surface!.undo();
    expectConverged(r);
    expect(await struck(r.alice)).toEqual([]);
    r.bob.surface!.undo();
    expectConverged(r);
    expect(await markup(r.alice)).not.toContain('<w:del ');
    r.bob.surface!.redo();
    r.bob.surface!.redo();
    expectConverged(r);
    expect(await struck(r.alice)).toEqual(['N']);
    expect(r.alice.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
    expectConverged(r);
    expect(await markup(r.bob)).not.toContain('<w:del ');
  } finally {
    r.close();
  }
});

test('Delete steps over a mark another author deleted, and the mark keeps that author', async () => {
  const struckMark =
    '<w:pPr><w:rPr><w:del w:id="3" w:author="Ann" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr>';
  const r = await room(
    `<w:p>${struckMark}<w:r><w:t>Head tail</w:t></w:r></w:p><w:p><w:r><w:t>Next</w:t></w:r></w:p>`
  );
  try {
    caret(r.bob, 9);
    r.bob.surface!.deleteForward();
    r.bob.surface!.deleteForward();
    expectConverged(r);
    const xml = await markup(r.alice);
    expect(xml).toMatch(/<w:pPr><w:rPr><w:del [^>]*w:author="Ann"/);
    expect(await struck(r.alice)).toEqual(['N']);
    expect(r.alice.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    expectConverged(r);
    expect(text(r.bob)).toBe('Head tailext');
  } finally {
    r.close();
  }
});

test('Backspace steps back over a mark another author deleted', async () => {
  const struckMark =
    '<w:pPr><w:rPr><w:del w:id="3" w:author="Ann" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr>';
  const r = await room(
    `<w:p>${struckMark}<w:r><w:t>Head tail</w:t></w:r></w:p><w:p><w:r><w:t>Next</w:t></w:r></w:p>`
  );
  try {
    const next = r.bob.surface!.session.paragraphIds()[1]!;
    r.bob.surface!.setSelection({
      anchor: { paragraphId: next, offset: 0 },
      head: { paragraphId: next, offset: 0 },
    });
    r.bob.surface!.deleteBackward();
    r.bob.surface!.deleteBackward();
    expectConverged(r);
    expect(await markup(r.alice)).toMatch(/<w:pPr><w:rPr><w:del [^>]*w:author="Ann"/);
    expect(await struck(r.alice)).toEqual(['l']);
  } finally {
    r.close();
  }
});

test('word deletion forward removes your own insertion and strikes the original text', async () => {
  const r = await room('<w:p><w:r><w:t xml:space="preserve">Head tail</w:t></w:r></w:p>');
  try {
    caret(r.bob, 0);
    r.bob.surface!.type('Ne');
    caret(r.bob, 0); // Before "NeHead": the word holds the insertion and original text.
    r.bob.surface!.deleteWordForward();
    expectConverged(r);
    expect(text(r.alice)).toBe('Head tail');
    expect(await struck(r.alice)).toEqual(['Head']);
    expect(caretOffset(r.bob)).toBe(4);
  } finally {
    r.close();
  }
});
