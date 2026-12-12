/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A new comment on the exact range of an existing comment starts its own thread. Each new
// comment (ECMA-376 Part 1, 17.13.4.2, `CT_Comment`) writes its own `w15:commentEx` record, so
// no reader infers a reply from the coincident range, in the room and after save and reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collectReviewItems, revisionItemsOf, findNode } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('comment-same-range', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

function mount(document: Uint8Array, peer?: Peer): Editor {
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    document,
    container,
    author: 'Reviewer',
    modules: [
      {
        id: 'review',
        review: {
          displayModes: ['all-markup', 'proposed', 'original'],
          collectReviewItems,
          revisionItemsOfParagraph: (part, paragraphId) => {
            const paragraph = findNode(part, paragraphId);
            return paragraph?.kind === 'paragraph'
              ? revisionItemsOf({ ...part, root: paragraph })
              : [];
          },
        },
      },
      ...(peer ? [collaborationModule({ session: peer.room.session })] : []),
    ],
  });
  editors.push(editor);
  return editor;
}

async function pairOfEditors() {
  const pair = await harness.pair(zipDocument('<w:p><w:r><w:t>Alpha Bravo</w:t></w:r></w:p>'));
  pair.alice.detach();
  pair.bob.detach();
  const alice = mount(pair.alice.room.document, pair.alice);
  const bob = mount(pair.bob.room.document, pair.bob);
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
  };
  return { ...pair, alice, bob, flush, converge };
}

/** Select "Alpha", the same five characters each time. */
function selectAlpha(editor: Editor): void {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: 0 },
    head: { paragraphId, offset: 5 },
  });
}

/** Each comment as [text, parent text or null, reply count], in review order. */
function threads(editor: Editor): [string, string | null, number][] {
  const comments = editor.getReviewItems().filter((item) => item.kind === 'comment');
  const textOf = new Map(comments.map((item) => [item.id, item.text]));
  return comments.map((item) => [
    item.text,
    item.parentId === undefined ? null : (textOf.get(item.parentId) ?? '?'),
    item.replyIds.length,
  ]);
}

async function reopened(editor: Editor): Promise<{ editor: Editor; extended: string }> {
  const bytes = new Uint8Array(await editor.save());
  const extended = strFromU8(unzipSync(bytes)['word/commentsExtended.xml'] ?? new Uint8Array());
  return { editor: mount(bytes), extended };
}

test('a comment on the range of a resolved thread starts its own thread for every peer', async () => {
  const { alice, bob, converge } = await pairOfEditors();
  selectAlpha(alice);
  expect(alice.addComment('First comment').ok).toBe(true);
  converge();
  const first = bob.getReviewItems().find((item) => item.kind === 'comment')!;
  expect(bob.replyToReviewItem(first.key, 'A reply').ok).toBe(true);
  expect(alice.setCommentResolved(first.key, true).ok).toBe(true);
  converge();

  selectAlpha(bob);
  expect(bob.addComment('Second comment').ok).toBe(true);
  converge();
  const expected: [string, string | null, number][] = [
    ['First comment', null, 1],
    ['A reply', 'First comment', 0],
    ['Second comment', null, 0],
  ];
  expect(threads(alice)).toEqual(expected);
  expect(threads(bob)).toEqual(expected);

  // Undo and redo of the new comment travel to the other peer and keep the old thread whole.
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(threads(alice)).toEqual(expected.slice(0, 2));
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(threads(alice)).toEqual(expected);

  for (const editor of [alice, bob]) {
    const cold = await reopened(editor);
    expect(threads(cold.editor)).toEqual(expected);
    // One record per comment; only the reply names a parent.
    expect(cold.extended.match(/<w15:commentEx\b/g)).toHaveLength(3);
    expect(cold.extended.match(/w15:paraIdParent=/g)).toHaveLength(1);
  }
});

test('concurrent comments on the same range stay separate threads', async () => {
  const { alice, bob, pause, resume, converge } = await pairOfEditors();
  pause();
  selectAlpha(alice);
  selectAlpha(bob);
  expect(alice.addComment('From Alice').ok).toBe(true);
  expect(bob.addComment('From Bob').ok).toBe(true);
  resume();
  converge();
  for (const editor of [alice, bob]) {
    const rows = threads(editor);
    expect(rows.map(([text]) => text).sort()).toEqual(['From Alice', 'From Bob']);
    for (const [, parent, replies] of rows) {
      expect(parent).toBeNull();
      expect(replies).toBe(0);
    }
  }
  const cold = await reopened(alice);
  expect(threads(cold.editor).every(([, parent]) => parent === null)).toBe(true);
  expect(cold.extended.match(/<w15:commentEx\b/g)).toHaveLength(2);
});
