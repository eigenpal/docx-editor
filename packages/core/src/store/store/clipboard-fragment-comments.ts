// Comments on the clipboard.
//
// A comment travels with the text it is on: its range markers and its reference mark
// (`w:commentRangeStart`, `w:commentRangeEnd`, `w:commentReference`, ECMA-376 Part 1
// §§17.13.4.4, 17.13.4.3, 17.13.4.5), its `w:comment` (CT_Comment, §17.13.4.2), and its thread
// record. A copy of part of the range leaves the comment behind, so a paste never holds a range
// with one end. Replies are comments of their own on the same range, so a thread stays whole.
//
// A pasted comment is a new comment: it takes a fresh id and fresh paragraph ids, and keeps its
// author, date, text, and resolved state. Only the main story takes comments here.

import type { OoxmlPackage } from '../package/ooxml-package.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { withPart } from '../package/ooxml-package.ts';
import {
  commentsPartNameForStory,
  metadataPartNamesFor,
} from '../package/comment-lifecycle-scan.ts';
import { paraIdOf, withFreshParaIds } from '../package/para-id.ts';
import { withRewrittenAttribute } from './clipboard-fragment-identifiers.ts';
import { walkAll } from './clipboard-fragment-defaults.ts';
import { nextCommentIds } from './comment-id-mint.ts';
import { withCommentParts } from './comment-part-setup.ts';
import { commentsPartNameFor, extendedPartNameFor } from './comment-part-names.ts';
import { paraIdsInPackage, resolvedEntry, withW14Binding } from './comment-writes.ts';
import { commentMarkersOfParagraph, threadStateOfPart } from './comment-reads.ts';
import { attributeValueOf } from './tree-op-nodes.ts';
import { isParagraph } from './tree-op-segments.ts';

const NONE: ReadonlySet<string> = new Set();

const isComment = (node: OoxmlNode): node is OoxmlElement =>
  node.kind !== 'textValue' &&
  node.namespaceUri === WML_NAMESPACE_URI &&
  node.localName === 'comment';

/** The id of a comment marker, or null for any other node. */
export function commentMarkerId(node: OoxmlNode): string | null {
  if (node.kind === 'textValue' || node.namespaceUri !== WML_NAMESPACE_URI) return null;
  return node.localName === 'commentRangeStart' ||
    node.localName === 'commentRangeEnd' ||
    node.localName === 'commentReference'
    ? (attributeValueOf(node, 'id') ?? '')
    : null;
}

/** Remove only the excluded mark. Its run can also hold text or another reference. */
export function isLeftBehindCommentMark(node: OoxmlNode, kept: ReadonlySet<string>): boolean {
  const id = commentMarkerId(node);
  return id !== null && !kept.has(id);
}

/** The comments that `nodes` hold whole: one reference, and both ends of the range or none. */
function wholeCommentIds(nodes: readonly OoxmlNode[], known: ReadonlySet<string>): Set<string> {
  const marks = new Map<string, Record<string, number>>();
  walkAll(nodes, (node) => {
    const id = commentMarkerId(node);
    if (id === null || node.kind === 'textValue' || !known.has(id)) return;
    const counts = marks.get(id) ?? {};
    counts[node.localName] = (counts[node.localName] ?? 0) + 1;
    marks.set(id, counts);
  });
  const whole = new Set<string>();
  for (const [id, counts] of marks) {
    const { commentRangeStart: start = 0, commentRangeEnd: end = 0, commentReference = 0 } = counts;
    if (commentReference === 1 && start === end && start <= 1) whole.add(id);
  }
  return whole;
}

/**
 * The comments with a range end outside a copy from `start` in the paragraph `first` to `end` in
 * the paragraph `last`. A marker has no width, so the trim of the copy closes such a range on the
 * edge instead of removing it: only the offsets before the trim tell the two apart.
 */
export function commentsCutBy(
  first: OoxmlElement,
  start: number,
  last: OoxmlElement,
  end: number
): ReadonlySet<string> {
  const cut = new Set<string>();
  const add = (paragraph: OoxmlElement, outside: (offset: number) => boolean): void => {
    if (!isParagraph(paragraph)) return;
    for (const { commentId, offset } of commentMarkersOfParagraph(paragraph))
      if (outside(offset)) cut.add(commentId);
  };
  if (start > 0) add(first, (offset) => offset < start);
  add(last, (offset) => offset > end);
  return cut;
}

const commentsIn = (part: OoxmlPart): OoxmlElement[] =>
  part.root.children.flatMap((child) => (isComment(child) ? [child] : []));
const idOf = (comment: OoxmlElement): string => attributeValueOf(comment, 'id') ?? '';

/** The `w14:paraId` of a comment's last paragraph, which names its thread record. */
function threadKeyOf(comment: OoxmlElement): string | null {
  const last = comment.children.filter((child) => child.kind === 'paragraph').at(-1);
  return last ? (paraIdOf(last)?.toUpperCase() ?? null) : null;
}

/** The comments a copy takes along. */
export interface CopiedComments {
  readonly ids: ReadonlySet<string>;
  readonly part: OoxmlPart | null;
  readonly comments: readonly OoxmlElement[];
  /** The thread part with the records of these comments, or null when they have none. */
  readonly extended: OoxmlElement | null;
}

const NO_COMMENTS: CopiedComments = { ids: NONE, part: null, comments: [], extended: null };

/** The comments that the copied `nodes` of the story part `storyPart` hold whole, but `cut`. */
export function copiedComments(
  pkg: OoxmlPackage,
  storyPart: string,
  nodes: readonly OoxmlNode[],
  cut: ReadonlySet<string> = NONE
): CopiedComments {
  const name = storyPart === pkg.mainDocumentPart ? commentsPartNameForStory(pkg, storyPart) : null;
  const part = name === null ? undefined : pkg.parts.get(name);
  if (!part) return NO_COMMENTS;
  const all = commentsIn(part);
  const ids = wholeCommentIds(nodes, new Set(all.map(idOf).filter((id) => !cut.has(id))));
  if (ids.size === 0) return NO_COMMENTS;
  const seen = new Set<string>();
  const comments = all.filter((comment) => {
    const id = idOf(comment);
    if (!ids.has(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const keys = new Set(comments.map(threadKeyOf));
  const extendedName = metadataPartNamesFor(pkg, storyPart, name).extended;
  const extendedRoot = extendedName === null ? undefined : pkg.parts.get(extendedName)?.root;
  const records = extendedRoot?.children.filter(
    (child) =>
      child.kind !== 'textValue' &&
      keys.has(
        child.attributes.find(({ localName }) => localName === 'paraId')?.value.toUpperCase() ?? ''
      )
  );
  return {
    ids,
    part,
    comments,
    extended:
      extendedRoot && records?.length
        ? ({ ...extendedRoot, children: records } as OoxmlElement)
        : null,
  };
}

/** The part of a fragment that holds its comments, or null. */
export function fragmentCommentsPart(fragment: OoxmlPackage): OoxmlPart | null {
  const name = commentsPartNameForStory(fragment, fragment.mainDocumentPart);
  return (name === null ? null : fragment.parts.get(name)) ?? null;
}

/** The comments of `fragment` that `nodes` hold whole. */
export function pastedCommentIds(
  fragment: OoxmlPackage,
  nodes: readonly OoxmlNode[]
): ReadonlySet<string> {
  const part = fragmentCommentsPart(fragment);
  return part ? wholeCommentIds(nodes, new Set(commentsIn(part).map(idOf))) : NONE;
}

/** Comments on their way into the target: new ids, and where they go. */
export interface CommentImport {
  /** The target, with the parts the comments need. */
  readonly pkg: OoxmlPackage;
  readonly partName: string;
  readonly extendedPartName: string;
  /** The comment id in the fragment → the new id. */
  readonly ids: ReadonlyMap<string, string>;
  readonly bodies: readonly OoxmlElement[];
  readonly records: readonly OoxmlElement[];
}

/** Plan the import of the comments `kept` of `fragment` into the story part `owner`. */
export function planCommentImport(
  target: OoxmlPackage,
  owner: string,
  fragment: OoxmlPackage,
  kept: ReadonlySet<string>
): CommentImport | null {
  const source = fragmentCommentsPart(fragment);
  if (!source || kept.size === 0) return null;
  let pkg = withCommentParts(target, owner, { comments: true, extended: true });
  const partName = commentsPartNameFor(pkg, owner);
  const extendedPartName = extendedPartNameFor(pkg, owner);
  const part = pkg.parts.get(partName);
  if (!part || !pkg.parts.has(extendedPartName)) return null;
  const bound = withW14Binding(part);
  pkg = withPart(pkg, bound.part);

  const comments: OoxmlElement[] = [];
  const seen = new Set<string>();
  for (const comment of commentsIn(source)) {
    const id = idOf(comment);
    // The first of two comments with one id counts, as in a note.
    if (!kept.has(id) || seen.has(id)) continue;
    seen.add(id);
    comments.push(comment);
  }
  const minted = nextCommentIds(bound.part, comments.length);
  const ids = new Map(comments.map((comment, index) => [idOf(comment), minted[index]!]));
  const used = paraIdsInPackage(pkg);
  const counter = { value: 0 };
  const keys = new Map<string, string>();
  const bodies = comments.map((comment) => {
    const id = ids.get(idOf(comment))!;
    const fresh = withFreshParaIds(
      withRewrittenAttribute(comment, WML_NAMESPACE_URI, 'id', id),
      used,
      `${partName}#${id}`,
      counter,
      bound.prefix
    ) as OoxmlElement;
    keys.set(idOf(comment), threadKeyOf(fresh) ?? '');
    return fresh;
  });

  const extendedName = metadataPartNamesFor(
    fragment,
    fragment.mainDocumentPart,
    source.name
  ).extended;
  const extended = extendedName === null ? undefined : fragment.parts.get(extendedName);
  const states = extended ? threadStateOfPart(extended) : new Map();
  const newKeyOf = new Map<string, string>();
  for (const comment of comments) {
    const key = threadKeyOf(comment);
    if (key) newKeyOf.set(key, keys.get(idOf(comment))!);
  }
  const records = comments.flatMap((comment) => {
    const key = keys.get(idOf(comment));
    if (!key) return [];
    const state = states.get(threadKeyOf(comment) ?? '');
    return [
      resolvedEntry(
        `${extendedPartName}#ex-${key}`,
        key,
        // A reply whose parent stayed behind starts a thread of its own.
        state?.parentParaId ? newKeyOf.get(state.parentParaId) : undefined,
        state?.done === true
      ),
    ];
  });
  return { pkg, partName, extendedPartName, ids, bodies, records };
}
