// The comment thread reads as they were before one-pass reads, kept as the reference that the
// cold-read tests compare against. A w:comment (CT_Comment, ECMA-376 Part 1, 17.13.4.2) has no
// parent pointer; the thread links come from extension parts outside Part 1.

import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { WML_NAMESPACE_URI } from '../package/ooxml-tree.ts';
import { answersComment } from '../package/comment-lifecycle-thread.ts';
import type { CommentRecord, CommentThreadState } from '../store/comment-reads.ts';
import type { LinkableReviewItem } from '../store/review-reads.ts';

const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const W16CID = 'http://schemas.microsoft.com/office/word/2016/wordml/cid';

function attribute(node: OoxmlElement, namespaceUri: string, localName: string) {
  for (const entry of node.attributes) {
    if (entry.localName === localName && entry.namespaceUri === namespaceUri) return entry.value;
  }
  return undefined;
}

export function referenceCommentsOfPart(part: OoxmlPart): CommentRecord[] {
  const comments: CommentRecord[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'comment') {
      const id = attribute(node, WML_NAMESPACE_URI, 'id');
      if (id !== undefined) {
        const blocks: OoxmlElement[] = [];
        for (const child of node.children) {
          if (child.kind === 'paragraph' || child.kind === 'table') blocks.push(child);
        }
        const initials = attribute(node, WML_NAMESPACE_URI, 'initials');
        const date = attribute(node, WML_NAMESPACE_URI, 'date');
        let last: OoxmlElement | undefined;
        for (let index = blocks.length - 1; index >= 0; index -= 1) {
          if (blocks[index]?.kind !== 'paragraph') continue;
          last = blocks[index];
          break;
        }
        const paraId = last ? attribute(last, W14, 'paraId') : undefined;
        const rawParent = attribute(node, W16CID, 'parentId');
        const parentCommentId = rawParent === id ? undefined : rawParent;
        comments.push({
          id,
          author: attribute(node, WML_NAMESPACE_URI, 'author') ?? '',
          ...(initials === undefined ? {} : { initials }),
          ...(date === undefined ? {} : { date }),
          blocks,
          ...(paraId === undefined ? {} : { paraId }),
          ...(parentCommentId === undefined ? {} : { parentCommentId }),
        });
      }
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(part.root);
  return comments;
}

export function referenceThreadStateOfPart(part: OoxmlPart): Map<string, CommentThreadState> {
  const states = new Map<string, CommentThreadState>();
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.namespaceUri === W15 && node.localName === 'commentEx') {
      const paraId = attribute(node, W15, 'paraId');
      if (paraId !== undefined) {
        const parent = attribute(node, W15, 'paraIdParent');
        const done = attribute(node, W15, 'done');
        states.set(paraId.toUpperCase(), {
          ...(parent === undefined ? {} : { parentParaId: parent.toUpperCase() }),
          done: done === '1' || done === 'true' || done === 'on',
        });
      }
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(part.root);
  return states;
}

type Anchor = Parameters<typeof import('../store/review-reads.ts').commentItemsOf>[1][number];

export function referenceCommentItemsOf(
  comments: readonly CommentRecord[],
  anchors: readonly Anchor[],
  threadState: ReadonlyMap<string, CommentThreadState>
) {
  const anchorById = new Map(anchors.map((anchor) => [anchor.commentId, anchor]));
  const byParaId = new Map<string, CommentRecord>();
  const byId = new Map<string, CommentRecord>();
  for (const comment of comments) {
    if (comment.paraId) byParaId.set(comment.paraId.toUpperCase(), comment);
    byId.set(comment.id, comment);
  }
  const firstOnSpan = new Map<string, string>();
  const coincidentParent = new Map<string, string>();
  for (const comment of comments) {
    const anchor = anchorById.get(comment.id);
    if (!anchor || anchor.orphaned) continue;
    if (
      anchor.start.paragraphId === anchor.end.paragraphId &&
      anchor.start.offset === anchor.end.offset
    ) {
      continue;
    }
    const span =
      `${anchor.start.paragraphId}:${anchor.start.offset}` +
      `|${anchor.end.paragraphId}:${anchor.end.offset}`;
    if (!firstOnSpan.has(span)) firstOnSpan.set(span, comment.id);
    else coincidentParent.set(comment.id, firstOnSpan.get(span)!);
  }
  const parentOf = new Map<string, string>();
  const inferredParent = new Map<string, string>();
  for (const comment of comments) {
    const state = comment.paraId ? threadState.get(comment.paraId.toUpperCase()) : undefined;
    const stated = state?.parentParaId ? byParaId.get(state.parentParaId) : undefined;
    const named = comment.parentCommentId ? byId.get(comment.parentCommentId) : undefined;
    const parent = stated ?? named;
    if (parent && parent.id !== comment.id) parentOf.set(comment.id, parent.id);
    const shared = state === undefined && !parent ? coincidentParent.get(comment.id) : undefined;
    if (shared !== undefined && byId.has(shared)) inferredParent.set(comment.id, shared);
  }
  for (const [child, parent] of inferredParent) {
    if (!answersComment(parent, child, parentOf)) parentOf.set(child, parent);
  }
  // Preserve the original document-order tie break in this small reference.
  for (const child of [...parentOf.keys()]) {
    const seen = new Set([child]);
    let cursor = parentOf.get(child);
    while (cursor !== undefined && !seen.has(cursor)) {
      seen.add(cursor);
      cursor = parentOf.get(cursor);
    }
    if (cursor !== undefined) parentOf.delete(child);
  }
  const repliesOf = new Map<string, string[]>();
  for (const { id: child } of comments) {
    const parent = parentOf.get(child);
    if (parent === undefined) continue;
    const bucket = repliesOf.get(parent);
    if (bucket) bucket.push(child);
    else repliesOf.set(parent, [child]);
  }
  return comments.map((comment) => {
    const anchor = anchorById.get(comment.id);
    const state = comment.paraId ? threadState.get(comment.paraId.toUpperCase()) : undefined;
    const parentId = parentOf.get(comment.id);
    return {
      kind: 'comment' as const,
      id: comment.id,
      comment,
      range: anchor ? { partName: anchor.partName, start: anchor.start, end: anchor.end } : null,
      resolved: state?.done ?? false,
      ...(parentId === undefined ? {} : { parentId }),
      replyIds: repliesOf.get(comment.id) ?? [],
      orphaned: anchor === undefined || anchor.orphaned,
    };
  });
}

/** The comment links of `linkRevisionReplies` before one-pass reads, without revision ids. */
export function referenceRevisionThreads(
  items: readonly LinkableReviewItem[]
): Map<string, string[]> {
  const retained = new Set<string>();
  for (const item of items) if (item.kind === 'comment') retained.add(item.id);
  const normalized = items.map((item) => {
    if (item.kind !== 'comment') return item;
    const replyIds = (item.replyIds ?? []).filter((id) => retained.has(id));
    const parentWasRemoved = item.parentId !== undefined && !retained.has(item.parentId);
    return { ...item, replyIds, parentId: parentWasRemoved ? undefined : item.parentId };
  });
  const key = (range: NonNullable<LinkableReviewItem['range']>) =>
    `${range.partName}\u0000${range.start.paragraphId}:${range.start.offset}` +
    `|${range.end.paragraphId}:${range.end.offset}`;
  const bySpan = new Map<string, { id: string; nesting: number }>();
  for (const item of normalized) {
    if (item.kind !== 'revision') continue;
    for (const range of item.ranges ?? []) {
      if (
        range.start.paragraphId === range.end.paragraphId &&
        range.start.offset === range.end.offset
      ) {
        continue;
      }
      const held = bySpan.get(key(range));
      const nesting = item.nesting ?? 0;
      if (held === undefined || nesting > held.nesting)
        bySpan.set(key(range), { id: item.id, nesting });
    }
  }
  const repliesOfComment = new Map<string, readonly string[]>();
  for (const item of normalized) {
    if (item.kind === 'comment' && item.replyIds && item.replyIds.length > 0)
      repliesOfComment.set(item.id, item.replyIds);
  }
  const threads = new Map<string, string[]>();
  for (const item of normalized) {
    if (item.kind !== 'comment' || item.parentId !== undefined || item.orphaned || !item.range) {
      continue;
    }
    const revision = bySpan.get(key(item.range))?.id;
    if (revision === undefined) continue;
    const out: string[] = [];
    const seen = new Set<string>([item.id]);
    const queue = [...(repliesOfComment.get(item.id) ?? [])];
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (seen.has(next)) continue;
      seen.add(next);
      out.push(next);
      queue.push(...(repliesOfComment.get(next) ?? []));
    }
    const bucket = threads.get(revision) ?? [];
    bucket.push(item.id, ...out);
    threads.set(revision, bucket);
  }
  return threads;
}
