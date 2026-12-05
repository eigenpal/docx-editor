// Journal capture for `addPackageComment`.
//
// `replacePackageShell` only assigns `this.pkg`. If the comment write did not record
// `putXmlPart` / `putRelationship` / `putContentTypeOverride` itself, a peer would receive
// story markers that name a comment the package does not hold.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { observeCanonicalPrimitiveJournal } from '../../collaboration/primitive-journal.ts';
import { flushPendingCanonicalJournals } from '../package/canonical-primitive-capture.ts';
import { readOoxmlPackage } from '../package/ooxml-package.ts';
import {
  isJournalOutsideUndo,
  type CanonicalPrimitiveJournal,
} from '../package/canonical-primitive-journal.ts';
import {
  addPackageComment,
  deletePackageComments,
  setPackageCommentResolved,
  setPackageCommentText,
  setPackageCommentTexts,
} from '../store/comment-package-write.ts';
import { TreePackageStore } from '../store/tree-package-store.ts';
import { W14, loadCommentFixture, markedComment } from './comment-lifecycle-test-support.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function documentBytes(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`
    ),
  });
}

function openStore(): TreePackageStore {
  const loaded = readOoxmlPackage(documentBytes());
  if (!loaded.ok) throw new Error(loaded.reason);
  const main = loaded.package.parts.get(loaded.package.mainDocumentPart);
  if (!main) throw new Error('missing main part');
  return new TreePackageStore(loaded.package, main);
}

function paragraphIdOf(part: OoxmlPart): string {
  const found: string[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'paragraph') found.push(node.id);
    if (node.kind === 'textValue') return;
    for (const child of node.children) visit(child);
  };
  visit(part.root);
  const id = found[0];
  if (!id) throw new Error('no paragraph');
  return id;
}

describe('addPackageComment journals the comments part, not only the story markers', () => {
  test('creating comments.xml records putXmlPart, putRelationship and putContentTypeOverride', () => {
    const store = openStore();
    const journals: CanonicalPrimitiveJournal[] = [];
    observeCanonicalPrimitiveJournal(store, (journal) => journals.push(journal));
    const result = addPackageComment(store, {
      anchor: { paragraphId: paragraphIdOf(store.bodyStore().part), start: 0, end: 5 },
      author: 'Ada',
      text: 'a remark',
    });
    expect(result.ok).toBe(true);
    flushPendingCanonicalJournals(store);
    // Two journals: the part setup outside shared undo, then the comment itself. An undo of
    // the comment must not delete a part that later comments of other participants share.
    expect(journals).toHaveLength(2);
    const [setup, comment] = journals as [CanonicalPrimitiveJournal, CanonicalPrimitiveJournal];
    expect(isJournalOutsideUndo(setup)).toBe(true);
    expect(isJournalOutsideUndo(comment)).toBe(false);
    const kinds = setup.effects.map((effect) => effect.kind);
    expect(kinds).toContain('putXmlPart');
    expect(kinds).toContain('putRelationship');
    expect(kinds).toContain('putContentTypeOverride');
    expect(
      setup.effects.some(
        (effect) => effect.kind === 'putXmlPart' && effect.name === '/word/comments.xml'
      )
    ).toBe(true);
    expect(
      setup.effects.some(
        (effect) =>
          effect.kind === 'putContentTypeOverride' && effect.partName === '/word/comments.xml'
      )
    ).toBe(true);
    const commentKinds = comment.effects.map((effect) => effect.kind);
    expect(commentKinds).not.toContain('putXmlPart');
    expect(commentKinds).not.toContain('putRelationship');
    expect(commentKinds).toContain('putNode');
    expect(commentKinds).toContain('spliceChildren');
  });

  test('without observers the part and the comment stay one transaction', () => {
    const store = openStore();
    const result = addPackageComment(store, {
      anchor: { paragraphId: paragraphIdOf(store.bodyStore().part), start: 0, end: 5 },
      author: 'Ada',
      text: 'a remark',
    });
    expect(result.ok).toBe(true);
    expect(store.currentPackage().parts.has('/word/comments.xml')).toBe(true);
    expect(store.undo()).not.toBeNull();
    expect(store.currentPackage().parts.has('/word/comments.xml')).toBe(false);
  });

  test('a refused comment creates no part', () => {
    const store = openStore();
    observeCanonicalPrimitiveJournal(store, () => {});
    const result = addPackageComment(store, {
      anchor: { paragraphId: paragraphIdOf(store.bodyStore().part), start: 0, end: 5 },
      author: '   ',
      text: 'a remark',
    });
    expect(result.ok).toBe(false);
    expect(store.currentPackage().parts.has('/word/comments.xml')).toBe(false);
  });

  test('an anchor that names no paragraph creates no part', () => {
    const store = openStore();
    const journals: CanonicalPrimitiveJournal[] = [];
    observeCanonicalPrimitiveJournal(store, (journal) => journals.push(journal));
    const result = addPackageComment(store, {
      anchor: { paragraphId: 'no-such-paragraph', start: 0, end: 5 },
      author: 'Ada',
      text: 'a remark',
    });
    expect(result.ok).toBe(false);
    flushPendingCanonicalJournals(store);
    expect(journals).toHaveLength(0);
    expect(store.currentPackage().parts.has('/word/comments.xml')).toBe(false);
  });

  test('a comment refused after the setup removes the part again, outside undo', () => {
    const store = openStore();
    const journals: CanonicalPrimitiveJournal[] = [];
    observeCanonicalPrimitiveJournal(store, (journal) => journals.push(journal));
    const before = store.currentPackage();
    // The input and the paragraph are valid, so the setup commits; the range is past the end
    // of the paragraph, so the write refuses after it.
    const result = addPackageComment(store, {
      anchor: { paragraphId: paragraphIdOf(store.bodyStore().part), start: 0, end: 5000 },
      author: 'Ada',
      text: 'a remark',
    });
    expect(result.ok).toBe(false);
    flushPendingCanonicalJournals(store);
    const after = store.currentPackage();
    expect(after.parts.has('/word/comments.xml')).toBe(false);
    expect([...after.parts.keys()].filter((name) => !before.parts.has(name))).toEqual([]);
    // A peer receives the part and then its removal, both outside shared undo.
    expect(journals.length).toBe(2);
    expect(journals.every(isJournalOutsideUndo)).toBe(true);
    expect(journals[1]!.effects.map((effect) => effect.kind)).toContain('deleteXmlPart');
    expect(store.undo()).toBeNull();
  });
});

describe('setPackageCommentResolved journals commentsExtended.xml', () => {
  test('creating commentsExtended.xml records putXmlPart, putRelationship and putContentTypeOverride', () => {
    const store = openStore();
    const journals: CanonicalPrimitiveJournal[] = [];
    observeCanonicalPrimitiveJournal(store, (journal) => journals.push(journal));
    const added = addPackageComment(store, {
      anchor: { paragraphId: paragraphIdOf(store.bodyStore().part), start: 0, end: 5 },
      author: 'Ada',
      text: 'a remark',
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    flushPendingCanonicalJournals(store);
    journals.length = 0;
    const resolved = setPackageCommentResolved(store, added.commentId, true);
    expect(resolved.ok).toBe(true);
    flushPendingCanonicalJournals(store);
    // The thread part commits first, outside shared undo; the resolve follows it.
    expect(journals).toHaveLength(2);
    const [setup, resolve] = journals as [CanonicalPrimitiveJournal, CanonicalPrimitiveJournal];
    expect(isJournalOutsideUndo(setup)).toBe(true);
    expect(isJournalOutsideUndo(resolve)).toBe(false);
    expect(resolve.effects.map((effect) => effect.kind)).not.toContain('putXmlPart');
    const kinds = setup.effects.map((effect) => effect.kind);
    expect(kinds).toContain('putXmlPart');
    expect(kinds).toContain('putRelationship');
    expect(kinds).toContain('putContentTypeOverride');
    expect(
      setup.effects.some(
        (effect) => effect.kind === 'putXmlPart' && effect.name === '/word/commentsExtended.xml'
      )
    ).toBe(true);
    expect(
      setup.effects.some(
        (effect) =>
          effect.kind === 'putContentTypeOverride' &&
          effect.partName === '/word/commentsextended.xml'
      )
    ).toBe(true);
  });

  test('reopening a resolved comment records setAttribute for done', () => {
    const store = openStore();
    const journals: CanonicalPrimitiveJournal[] = [];
    observeCanonicalPrimitiveJournal(store, (journal) => journals.push(journal));
    const added = addPackageComment(store, {
      anchor: { paragraphId: paragraphIdOf(store.bodyStore().part), start: 0, end: 5 },
      author: 'Ada',
      text: 'a remark',
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(setPackageCommentResolved(store, added.commentId, true).ok).toBe(true);
    flushPendingCanonicalJournals(store);
    journals.length = 0;
    const reopened = setPackageCommentResolved(store, added.commentId, false);
    expect(reopened.ok).toBe(true);
    if (reopened.ok) expect(reopened.changed).toBe(true);
    flushPendingCanonicalJournals(store);
    expect(journals).toHaveLength(1);
    expect(
      journals[0]!.effects.some(
        (effect) =>
          effect.kind === 'setAttribute' &&
          effect.qname.localName === 'done' &&
          effect.value === '0'
      )
    ).toBe(true);
  });
});

describe('setPackageCommentText journals the new body', () => {
  // A peer replays the journal. Without it, the peer keeps the old text under the same id, and
  // the two documents disagree on what the comment says.
  test('editing a comment records one journal with the new text, and the same text records none', () => {
    const store = openStore();
    const journals: CanonicalPrimitiveJournal[] = [];
    observeCanonicalPrimitiveJournal(store, (journal) => journals.push(journal));
    const added = addPackageComment(store, {
      anchor: { paragraphId: paragraphIdOf(store.bodyStore().part), start: 0, end: 5 },
      author: 'Ada',
      text: 'a remark',
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    flushPendingCanonicalJournals(store);
    journals.length = 0;

    const edited = setPackageCommentText(store, added.commentId, 'an edited remark');
    expect(edited).toMatchObject({ ok: true, changed: true });
    flushPendingCanonicalJournals(store);
    expect(journals).toHaveLength(1);
    // Each complete replacement has distinct paragraph nodes. Concurrent replacements
    // therefore arbitrate as complete drafts instead of merging their character sequences.
    expect(journals[0]!.effects.some((effect) => effect.kind === 'putNode')).toBe(true);
    expect(journals[0]!.effects.some((effect) => effect.kind === 'spliceChildren')).toBe(true);

    journals.length = 0;
    expect(setPackageCommentText(store, added.commentId, 'an edited remark')).toMatchObject({
      ok: true,
      changed: false,
    });
    flushPendingCanonicalJournals(store);
    expect(journals).toHaveLength(0);
  });

  test('a batch validates all targets and publishes one journal for multiple replacements', () => {
    const store = openStore();
    const journals: CanonicalPrimitiveJournal[] = [];
    observeCanonicalPrimitiveJournal(store, (journal) => journals.push(journal));
    const first = addPackageComment(store, {
      anchor: { paragraphId: paragraphIdOf(store.bodyStore().part), start: 0, end: 5 },
      author: 'Ada',
      text: 'First',
    });
    const second = addPackageComment(store, {
      anchor: { paragraphId: paragraphIdOf(store.bodyStore().part), start: 0, end: 5 },
      author: 'Ada',
      text: 'Second',
    });
    if (!first.ok || !second.ok) throw new Error('fixture comment creation failed');
    flushPendingCanonicalJournals(store);
    journals.length = 0;
    const before = store.package;
    expect(
      setPackageCommentTexts(store, [
        { commentId: first.commentId, text: 'Changed' },
        { commentId: 'missing', text: 'Unknown' },
      ])
    ).toMatchObject({ ok: false, reason: 'unknown-comment' });
    expect(store.package).toBe(before);
    flushPendingCanonicalJournals(store);
    expect(journals).toHaveLength(0);
    expect(
      setPackageCommentTexts(store, [
        { commentId: first.commentId, text: 'Changed' },
        { commentId: second.commentId, text: 'Second changed' },
      ])
    ).toMatchObject({ ok: true, changed: true });
    flushPendingCanonicalJournals(store);
    expect(journals).toHaveLength(1);
  });

  test('a comment loaded from the file is journaled as the nodes that replace its body', () => {
    // Its nodes carry the reader's ids, not the ones the write gives the new paragraph.
    const pkg = loadCommentFixture({
      body: markedComment('Hello', '1'),
      comments:
        `<w:comments xmlns:w="${W}" xmlns:w14="${W14}"><w:comment w:id="1" w:author="Ada">` +
        `<w:p w14:paraId="11111111"><w:r><w:t>a remark</w:t></w:r></w:p></w:comment></w:comments>`,
    });
    const store = new TreePackageStore(pkg, pkg.parts.get(pkg.mainDocumentPart)!);
    const journals: CanonicalPrimitiveJournal[] = [];
    observeCanonicalPrimitiveJournal(store, (journal) => journals.push(journal));
    expect(setPackageCommentText(store, '1', 'an edited remark')).toMatchObject({
      ok: true,
      changed: true,
    });
    flushPendingCanonicalJournals(store);
    expect(journals).toHaveLength(1);
    expect(journals[0]!.effects.some((effect) => effect.kind === 'putNode')).toBe(true);
  });
});

describe('deletePackageComments journals the stripped markers', () => {
  test('deleting a comment records spliceChildren and does not leave a commentReference', () => {
    const store = openStore();
    const journals: CanonicalPrimitiveJournal[] = [];
    observeCanonicalPrimitiveJournal(store, (journal) => journals.push(journal));
    const added = addPackageComment(store, {
      anchor: { paragraphId: paragraphIdOf(store.bodyStore().part), start: 0, end: 5 },
      author: 'Ada',
      text: 'a remark',
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    flushPendingCanonicalJournals(store);
    journals.length = 0;
    expect(deletePackageComments(store, [{ commentId: added.commentId }])).toBe(true);
    flushPendingCanonicalJournals(store);
    expect(journals).toHaveLength(1);
    expect(journals[0]!.effects.some((effect) => effect.kind === 'spliceChildren')).toBe(true);
  });
});
