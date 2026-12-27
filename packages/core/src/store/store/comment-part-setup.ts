// The comment parts a write needs, created on their own commit in a collaboration session.
//
// A comment lives in the Comments part (ECMA-376 Part 1, 11.3.2; `w:comments`, `CT_Comments`,
// 17.13.4.6). Thread state lives in `commentsExtended.xml` (`w15:commentsEx`). A peer holds
// each part as one shared entry. When one participant's comment write also created the part,
// that participant's undo deleted the whole entry, with the records other participants had
// added to it since. Their markers then named comments that no part held.
//
// So in a session the part, its relationship, and its content type commit first, outside
// shared undo, like the setup styles in `surface-journaled-apply.ts`. The comment write then
// only appends records, and undo takes back only those records. Without a session the write
// stays one transaction, so a local undo still removes the part with the first comment.

import {
  hasCanonicalPrimitiveObservers,
  packageTransactionPublished,
  runObservedStoreTransaction,
  runOutsideSharedUndo,
} from '../package/canonical-primitive-capture.ts';
import { createCommentScanBudget } from '../package/comment-lifecycle-scan.ts';
import { indexCommentThread } from '../package/comment-lifecycle.ts';
import { withNewPart, withoutPart } from '../package/package-edit.ts';
import { findNode } from '../package/ooxml-edit.ts';
import { WML_NAMESPACE_URI } from '../package/ooxml-tree.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import { commentPackageContext } from './comment-package-edit.ts';
import {
  validateCommentAuthor,
  validateCommentDate,
  validateCommentText,
} from './comment-input-validate.ts';
import { commentsOfPart } from './comment-reads.ts';
import {
  COMMENTS_EXTENDED_REL,
  COMMENTS_EXTENDED_TYPE,
  COMMENTS_REL,
  COMMENTS_TYPE,
  W15_NAMESPACE_URI,
  commentsPartNameFor,
  extendedPartNameFor,
} from './comment-part-names.ts';
import {
  emptyPart,
  withMainDocumentRelationship,
  type AddCommentRequest,
} from './comment-writes.ts';
import type { TreeOpRejection } from './tree-op-types.ts';
import type { TreeDocumentStore } from './tree-store.ts';
import type { TreePackageStore } from './tree-package-store.ts';

/** Which comment parts the next write on a story needs. */
export interface CommentPartNeeds {
  /** The Comments part that holds `w:comment`. */
  readonly comments?: boolean;
  /** The `w15:commentsEx` part that holds thread state. */
  readonly extended?: boolean;
}

/** What {@link prepareSharedCommentParts} did: the parts it created, or why it refused. */
export type SharedCommentPartSetup =
  | { readonly ok: true; readonly created: readonly string[] }
  | { readonly ok: false; readonly reason: TreeOpRejection };

/**
 * In a collaboration session, create the missing comment parts that a write on
 * `storyPartName` needs, as their own commit outside shared undo.
 *
 * No session, or no missing part, creates nothing. When the write that follows refuses, pass
 * `created` to {@link discardSharedCommentParts}, so the refusal leaves no empty part.
 */
export function prepareSharedCommentParts(
  packageStore: TreePackageStore,
  store: TreeDocumentStore,
  storyPartName: string,
  needs: CommentPartNeeds
): SharedCommentPartSetup {
  if (!hasCanonicalPrimitiveObservers(packageStore)) return { ok: true, created: [] };
  const before = packageStore.currentPackage();
  const edit = missingPartsEdit(before, storyPartName, needs);
  if (!edit) return { ok: true, created: [] };
  const result = commitOutsideSharedUndo(packageStore, store, edit);
  if (!result.ok) return result;
  const after = packageStore.currentPackage();
  const created = [...after.parts.keys()].filter((name) => !before.parts.has(name));
  return { ok: true, created };
}

/**
 * Remove the parts {@link prepareSharedCommentParts} created for a write that then refused,
 * as their own commit outside shared undo. A part that holds a record by now stays.
 */
export function discardSharedCommentParts(
  packageStore: TreePackageStore,
  store: TreeDocumentStore,
  created: readonly string[]
): void {
  // A Relationships part the setup created goes last: it is empty only once its target is gone.
  const ordered = [...created].sort((a, b) => Number(isRelsPart(a)) - Number(isRelsPart(b)));
  const isEmpty = (pkg: OoxmlPackage, name: string): boolean => {
    const part = pkg.parts.get(name);
    return part !== undefined && part.root.children.length === 0;
  };
  const edit = (current: OoxmlPackage): OoxmlPackage =>
    ordered.reduce(
      (next, name) => (isEmpty(next, name) ? withoutPart(next, name).pkg : next),
      current
    );
  if (edit(packageStore.currentPackage()) === packageStore.currentPackage()) return;
  commitOutsideSharedUndo(packageStore, store, edit);
}

function isRelsPart(name: string): boolean {
  return name.endsWith('.rels');
}

/**
 * Commit one package edit on the story store, published as a journal outside shared undo.
 *
 * No `adoptGroupedPackageUnit`: the edit is not an undo step of its own, and local history
 * returns to the checkpoint taken before it.
 */
function commitOutsideSharedUndo(
  packageStore: TreePackageStore,
  store: TreeDocumentStore,
  edit: (pkg: OoxmlPackage) => OoxmlPackage
): { readonly ok: true } | { readonly ok: false; readonly reason: TreeOpRejection } {
  const checkpoint = store.checkpoint();
  store.graftPackage(() => packageStore.currentPackage());
  const result = runOutsideSharedUndo(() =>
    runObservedStoreTransaction(
      packageStore,
      () => {
        const committed = store.transact((transaction) => {
          commentPackageContext(transaction).applyPackage(edit);
        });
        if (!committed.ok) return committed;
        store.restoreHistoryStacks(checkpoint);
        packageStore.replacePackageShell(store.package);
        if (committed.change) packageStore.publishStoryWrite(committed.change);
        return committed;
      },
      packageTransactionPublished
    )
  );
  return result.ok ? { ok: true } : { ok: false, reason: result.reason };
}

/**
 * The parts that adding `request` on `storyPartName` needs, or null when the write refuses
 * anyway. The input checks of `addComment` run here first, so a refused input creates no
 * part. A reply needs only the thread part, and only when its parent exists.
 */
export function addCommentPartNeeds(
  pkg: OoxmlPackage,
  storyPartName: string,
  request: AddCommentRequest
): CommentPartNeeds | null {
  if (validateCommentAuthor(request.author) || validateCommentText(request.text)) return null;
  if (validateCommentDate(request.date)) return null;
  // An anchor that names no paragraph of the story refuses too. A refusal the write finds
  // later still removes the parts again (`discardSharedCommentParts`).
  if (!anchorParagraphsExist(pkg, storyPartName, request)) return null;
  const parentId = request.replyToCommentId;
  // Every new comment writes a thread record (`comment-writes.ts`), so both parts.
  if (parentId === undefined) return { comments: true, extended: true };
  const part = pkg.parts.get(commentsPartNameFor(pkg, storyPartName));
  if (!part || !commentsOfPart(part).some((comment) => comment.id === parentId)) return null;
  return { extended: true };
}

function anchorParagraphsExist(
  pkg: OoxmlPackage,
  storyPartName: string,
  request: AddCommentRequest
): boolean {
  const story = pkg.parts.get(storyPartName);
  if (!story) return false;
  const { anchor } = request;
  if (!(anchor.start >= 0) || !(anchor.end >= 0)) return false;
  return [anchor.paragraphId, anchor.endParagraphId ?? anchor.paragraphId].every(
    (id) => findNode(story, id)?.kind === 'paragraph'
  );
}

/**
 * Whether resolving `commentId` on `storyPartName` must first create the thread part: the
 * thread exists, the write marks it resolved, and no `w15:commentsEx` part holds its state.
 * Reopening a thread that has no thread part changes nothing, so it needs no part.
 */
export function resolveNeedsThreadPart(
  pkg: OoxmlPackage,
  storyPartName: string,
  commentId: string,
  resolved: boolean
): boolean {
  if (!resolved) return false;
  const indexed = indexCommentThread(pkg, commentId, { storyPartName }, createCommentScanBudget());
  return indexed.ok && indexed.extendedPartName === null;
}

/** `pkg` with the comment parts that a write on `storyPartName` needs. */
export function withCommentParts(
  pkg: OoxmlPackage,
  storyPartName: string,
  needs: CommentPartNeeds
): OoxmlPackage {
  return missingPartsEdit(pkg, storyPartName, needs)?.(pkg) ?? pkg;
}

/** The package edit that adds the missing parts, or null when nothing is missing. */
function missingPartsEdit(
  pkg: OoxmlPackage,
  storyPartName: string,
  needs: CommentPartNeeds
): ((pkg: OoxmlPackage) => OoxmlPackage) | null {
  const parts = [
    ...(needs.comments
      ? [
          {
            name: commentsPartNameFor(pkg, storyPartName),
            xml: `<w:comments xmlns:w="${WML_NAMESPACE_URI}"/>`,
            type: COMMENTS_TYPE,
            rel: COMMENTS_REL,
          },
        ]
      : []),
    ...(needs.extended
      ? [
          {
            name: extendedPartNameFor(pkg, storyPartName),
            xml: `<w15:commentsEx xmlns:w15="${W15_NAMESPACE_URI}"/>`,
            type: COMMENTS_EXTENDED_TYPE,
            rel: COMMENTS_EXTENDED_REL,
          },
        ]
      : []),
  ].filter((part) => !pkg.parts.has(part.name));
  if (parts.length === 0) return null;
  return (current) =>
    parts.reduce((next, part) => {
      if (next.parts.has(part.name)) return next;
      const root = emptyPart(part.name, part.xml);
      if (!root) return next;
      // The same relationship the comment write adds, so that write finds it and adds none.
      return withMainDocumentRelationship(
        withNewPart(next, part.name, root, part.type),
        part.rel,
        part.name
      );
    }, current);
}
