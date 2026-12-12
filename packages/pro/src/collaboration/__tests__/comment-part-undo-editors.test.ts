/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Undo of the comment write that created a comment part keeps the records other participants
// added to that part since. In a session the Comments part (ECMA-376 Part 1, 11.3.2;
// `w:comments`, `CT_Comments`, 17.13.4.6) and the thread part commit first, outside shared
// undo, so undo takes back only the records of the write.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collectReviewItems, revisionItemsOf, findNode } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('comment-part-undo', { offlineEditing: true });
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

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A comment on "Alpha" in `comments.xml`, and no thread part. */
const LEGACY_COMMENT = zipDocument(
  '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Alpha</w:t></w:r><w:commentRangeEnd w:id="0"/>' +
    '<w:r><w:commentReference w:id="0"/></w:r><w:r><w:t xml:space="preserve"> Bravo</w:t></w:r></w:p>',
  {
    overrides:
      '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>',
    documentRels:
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId9" Type="${R}/comments" Target="comments.xml"/></Relationships>`,
    extraXml: {
      'word/comments.xml': `<w:comments xmlns:w="${W}"><w:comment w:id="0" w:author="Ada"><w:p><w:r><w:t>Loaded</w:t></w:r></w:p></w:comment></w:comments>`,
    },
  }
);

async function pairOfEditors(
  document = zipDocument('<w:p><w:r><w:t>Alpha Bravo</w:t></w:r></w:p>')
) {
  const pair = await harness.pair(document);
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

async function reopened(
  editor: Editor
): Promise<{ editor: Editor; files: Set<string>; threadRecords: number }> {
  const bytes = new Uint8Array(await editor.save());
  const files = unzipSync(bytes);
  const extended = strFromU8(files['word/commentsExtended.xml'] ?? new Uint8Array());
  return {
    editor: mount(bytes),
    files: new Set(Object.keys(files)),
    // The records themselves: a reader also infers a reply from a shared range.
    threadRecords: extended.match(/<w15:commentEx\b/g)?.length ?? 0,
  };
}

function selectBravo(editor: Editor): void {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: 6 },
    head: { paragraphId, offset: 11 },
  });
}

function commentKey(editor: Editor, text: string): string {
  return editor.getReviewItems().find((item) => item.kind === 'comment' && item.text === text)!.key;
}

function resolvedTexts(editor: Editor): string[] {
  return editor
    .getReviewItems()
    .filter((item) => item.kind === 'comment' && item.resolved)
    .map((item) => item.text);
}

test('undo of the comment that created the comments part keeps a later comment of a peer', async () => {
  const { alice, bob, converge } = await pairOfEditors();
  selectAlpha(alice);
  expect(alice.addComment('From Alice').ok).toBe(true);
  converge();
  selectBravo(bob);
  expect(bob.addComment('From Bob').ok).toBe(true);
  converge();

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  for (const editor of [alice, bob]) expect(threads(editor)).toEqual([['From Bob', null, 0]]);
  const cold = await reopened(bob);
  expect(cold.files.has('word/comments.xml')).toBe(true);
  expect(threads(cold.editor)).toEqual([['From Bob', null, 0]]);

  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  for (const editor of [alice, bob]) {
    expect(threads(editor)).toEqual([
      ['From Alice', null, 0],
      ['From Bob', null, 0],
    ]);
  }
});

test('undo of the resolve that created the thread part keeps a later reply of a peer', async () => {
  const { alice, bob, converge } = await pairOfEditors();
  selectAlpha(alice);
  expect(alice.addComment('First').ok).toBe(true);
  selectBravo(alice);
  expect(alice.addComment('Second').ok).toBe(true);
  converge();
  expect(alice.setCommentResolved(commentKey(alice, 'First'), true).ok).toBe(true);
  converge();
  expect(bob.replyToReviewItem(commentKey(bob, 'Second'), 'Reply').ok).toBe(true);
  converge();

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  const expected: [string, string | null, number][] = [
    ['First', null, 0],
    ['Second', null, 1],
    ['Reply', 'Second', 0],
  ];
  for (const editor of [alice, bob]) {
    expect(threads(editor)).toEqual(expected);
    expect(resolvedTexts(editor)).toEqual([]);
  }
  const cold = await reopened(alice);
  expect(threads(cold.editor)).toEqual(expected);
  // Every comment keeps its record; only the resolve was taken back.
  expect(cold.threadRecords).toBe(3);

  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  for (const editor of [alice, bob]) {
    expect(threads(editor)).toEqual(expected);
    expect(resolvedTexts(editor)).toEqual(['First']);
  }
});

test('concurrent first comments in a room both survive, and each undo takes only its own', async () => {
  const { alice, bob, flush, converge } = await pairOfEditors();
  selectAlpha(alice);
  expect(alice.addComment('From Alice').ok).toBe(true);
  selectBravo(bob);
  expect(bob.addComment('From Bob').ok).toBe(true);
  flush();
  converge();
  for (const editor of [alice, bob]) {
    expect(
      threads(editor)
        .map(([text]) => text)
        .sort()
    ).toEqual(['From Alice', 'From Bob']);
  }
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  for (const editor of [alice, bob]) expect(threads(editor)).toEqual([['From Alice', null, 0]]);
});

test('undo of the comment that created the thread part keeps a later comment of a peer', async () => {
  const { alice, bob, converge } = await pairOfEditors(LEGACY_COMMENT);
  selectBravo(alice);
  expect(alice.addComment('From Alice').ok).toBe(true);
  converge();
  selectBravo(bob);
  expect(bob.addComment('From Bob').ok).toBe(true);
  converge();

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  const expected: [string, string | null, number][] = [
    ['Loaded', null, 0],
    ['From Bob', null, 0],
  ];
  for (const editor of [alice, bob]) expect(threads(editor)).toEqual(expected);
  const cold = await reopened(bob);
  expect(threads(cold.editor)).toEqual(expected);
  // Bob's record stays in the thread part; the loaded comment never had one.
  expect(cold.threadRecords).toBe(1);

  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  for (const editor of [alice, bob]) {
    expect(threads(editor).map(([text]) => text)).toEqual(['Loaded', 'From Alice', 'From Bob']);
  }
});

test('undo of the reply that created the thread part keeps a later resolve of a peer', async () => {
  const { alice, bob, converge } = await pairOfEditors(LEGACY_COMMENT);
  // The file has no thread part, so the first reply creates it.
  expect(alice.replyToReviewItem(commentKey(alice, 'Loaded'), 'Reply').ok).toBe(true);
  converge();
  selectBravo(bob);
  expect(bob.addComment('From Bob').ok).toBe(true);
  converge();
  expect(bob.setCommentResolved(commentKey(bob, 'From Bob'), true).ok).toBe(true);
  converge();

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  for (const editor of [alice, bob]) {
    expect(threads(editor).map(([text]) => text)).toEqual(['Loaded', 'From Bob']);
    expect(resolvedTexts(editor)).toEqual(['From Bob']);
  }
  const cold = await reopened(bob);
  expect(threads(cold.editor).map(([text]) => text)).toEqual(['Loaded', 'From Bob']);
  expect(resolvedTexts(cold.editor)).toEqual(['From Bob']);

  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  for (const editor of [alice, bob]) {
    expect(threads(editor)).toEqual([
      ['Loaded', null, 1],
      ['Reply', 'Loaded', 0],
      ['From Bob', null, 0],
    ]);
  }
});
