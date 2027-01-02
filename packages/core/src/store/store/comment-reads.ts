// Comment anchors, comment bodies, and the sibling parts that hold thread state.
//
// An anchor is a RANGE over stable node identities plus UTF-16 offsets, in the same offset
// space layout and tree ops use. `w:commentRangeStart` / `w:commentRangeEnd` are empty elements
// that can sit between runs or whole blocks. A lone w:commentReference inside a run
// anchors a point. None of these markers contributes a character.
//
// ECMA-376 governs the anchor: `CT_Comment` (§17.13.4.2) carries `@w:id`, `@w:author`,
// `@w:initials` and `@w:date` and a body, and `CT_Markup`-derived range markers (§17.13.4.4,
// §17.13.4.3) place it. It defines NEITHER threading nor a resolved flag — a comment in Part 1
// is flat and open. Both live in namespaces outside Part 1, so this reader treats them as
// optional evidence rather than as structure the standard promises:
//
//   - `commentsExtended.xml`, `w15:commentEx` `@paraIdParent` / `@done`, keyed by `w14:paraId`.
//   - `@w16cid:parentId` on `w:comment`, naming the parent's `w:id` directly.
//
// A file using neither can still state a reply in Part 1 terms alone, by anchoring it over
// exactly the characters the parent covers — the ranges are the only part of a thread that
// survives the loss of the extension parts. Read all three, explicit before inferred;
// a comment whose text merely opens with "Reply:" is prose and is never treated as structure.
//
// IT LIVES IN THE STORE LANE, so every lane reads a reviewer's remarks through one derivation.
// The paginated surface, the review rail and the automation host all ask "what comments does
// this document hold", and the answer is a property of the canonical tree rather than of any one
// of their views — layout re-exports what is here rather than owning it. The bounded whole-part
// walk covers body, furniture, every normal note, separator and continuation-separator content,
// and nested textboxes without making any one layout story model the store's authority.

import {
  emptyNamespaceScope,
  isMcAlternateContent,
  namespaceScopeForNode,
  selectedRunLevelMcBranch,
} from '../package/drawing-projection.ts';
import { isFldSimple } from '../package/field-nodes.ts';
import { FieldResultsModeMemo } from '../package/field-result-mode.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlParagraphNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { isInlineRunContainer, MAX_INLINE_CONTAINER_DEPTH } from '../package/ooxml-shared.ts';
import {
  chargePart,
  chargeVisit,
  type CommentScanBudget,
  MAX_COMMENT_SCAN_DEPTH,
  recordParaId,
  type ScannedOwnerIds,
  createCommentScanBudget,
  walkCharged,
} from '../package/comment-lifecycle-scan.ts';
import { paragraphOffsetIndex, transientParagraphOffsetIndex } from './tree-op-segments.ts';
import { contentControlContentOf, isContentControlNode } from './tree-op-nodes.ts';
import { createRecentRootCache } from './recent-root-cache.ts';
import { createSubtreeAggregateMemo, keepsSubtreeMemo } from '../package/subtree-memo-policy.ts';

/** The `w15` namespace: `commentsExtended.xml` — thread parent and resolved state. */
export const W15_NAMESPACE_URI = 'http://schemas.microsoft.com/office/word/2012/wordml';
/** The `w14` namespace, where `paraId` lives. */
const W14_NAMESPACE_URI = 'http://schemas.microsoft.com/office/word/2010/wordml';
/**
 * The `w16cid` namespace: `@parentId` on `w:comment`, a thread link by comment id.
 *
 * Outside ECMA-376 Part 1, like `w14` and `w15`. Carried in an `mc:Ignorable` namespace, which
 * is exactly the contract that lets this reader use it when present and ignore it when not.
 */
const W16CID_NAMESPACE_URI = 'http://schemas.microsoft.com/office/word/2016/wordml/cid';

/** A position in one story: a paragraph node id plus a UTF-16 offset inside it. */
export interface CommentPosition {
  readonly paragraphId: string;
  readonly offset: number;
}

// The physical edge belongs only to this read. Keep it off the public
// position, which counts UTF-16 characters even when tags are visible.
const displacedEdges = new WeakMap<CommentPosition, number>();

export function commentXmlDepth(position: CommentPosition): number | undefined {
  return displacedEdges.get(position);
}

/**
 * Where a comment is anchored, as a range.
 *
 * A single reference without range markers has equal start and end positions.
 * An incomplete range stays orphaned so callers can distinguish it from a point.
 */
export interface CommentAnchor {
  readonly commentId: string;
  /** Canonical name of the part the range lives in, so a header comment is attributable. */
  readonly partName: string;
  readonly start: CommentPosition;
  readonly end: CommentPosition;
  readonly orphaned: boolean;
  /** A lone reference supplies the position. A complete range can also have equal ends. */
  readonly referenceOnly?: true;
}

/** One comment as authored in `word/comments.xml`. */
export interface CommentRecord {
  readonly id: string;
  readonly author: string;
  readonly initials?: string;
  readonly date?: string;
  /** Body paragraphs, as tree nodes, so the surface renders measured text rather than a string. */
  readonly blocks: readonly OoxmlElement[];
  /** `w14:paraId` of the last body paragraph — the key thread state is stored under. */
  readonly paraId?: string;
  /** `@w16cid:parentId` — the `w:id` of the comment this replies to, when the file names it. */
  readonly parentCommentId?: string;
}

/** Thread state for one comment, read from `commentsExtended.xml`. */
export interface CommentThreadState {
  /** `@w15:paraIdParent` — the comment this one replies to, absent for a top-level comment. */
  readonly parentParaId?: string;
  readonly done: boolean;
}

function attribute(
  node: OoxmlElement,
  namespaceUri: string,
  localName: string
): string | undefined {
  for (const entry of node.attributes) {
    if (entry.localName === localName && entry.namespaceUri === namespaceUri) return entry.value;
  }
  return undefined;
}

function wml(node: OoxmlElement, localName: string): string | undefined {
  return attribute(node, WML_NAMESPACE_URI, localName);
}

interface MarkerPoint {
  readonly commentId: string;
  readonly kind: 'start' | 'end';
  readonly offset: number;
}

interface CommentPoint {
  readonly commentId: string;
  readonly kind: MarkerPoint['kind'] | 'reference';
  /** An atomic field hides its contents. Its markers still rule out a standalone reference. */
  readonly offset: number | null;
}

interface ParagraphMarks {
  readonly ranges: readonly MarkerPoint[];
  readonly all: readonly CommentPoint[];
}

const NO_MARKS: ParagraphMarks = { ranges: [], all: [] };

/**
 * Comment range markers inside one paragraph, with the model offset each sits at.
 *
 * Offsets come from `paragraphOffsetIndex` — `segmentsOf`'s own walk — rather than from a
 * private character count. A marker occupies no characters, so it takes the offset of the
 * boundary it sits on, and that boundary is only right if everything before it measured what
 * the ops and the caret say it measures. The private count got two things wrong: it never
 * descended into `w:hyperlink`, so a comment after a link anchored short by the link's length
 * and markers written INSIDE one — which is how files mark a comment on link text —
 * yielded no anchor at all and reported the comment orphaned; and it gave a note reference or
 * an atomic field nothing where the model gives them one unit each.
 */
function markersInParagraphWithPolicy(
  paragraph: OoxmlParagraphNode,
  retainAcrossReads: boolean
): ParagraphMarks {
  // Paragraph-local by construction, like the offset index it reads — an unchanged
  // paragraph's markers sit at the offsets they sat at last time. Every full anchor pass
  // otherwise re-walked all paragraphs of the story, comments or none.
  const cached = retainAcrossReads ? markerPointsCache.get(paragraph) : undefined;
  if (cached) return cached;
  const points = computeMarkersInParagraph(paragraph, retainAcrossReads);
  if (retainAcrossReads) markerPointsCache.set(paragraph, points);
  return points;
}

/**
 * @internal The comment range markers inside one paragraph, with the offset each sits at; the
 * same reading a full anchor pass takes of that paragraph.
 */
export function commentMarkersOfParagraph(paragraph: OoxmlParagraphNode): readonly MarkerPoint[] {
  // The local edit and clipboard readers need range ends only. A reference can
  // be in another paragraph entirely. Only the story can resolve a point.
  return markersInParagraphWithPolicy(paragraph, true).ranges;
}

/** Marker points per immutable paragraph node. */
const markerPointsCache = new FieldResultsModeMemo<OoxmlParagraphNode, ParagraphMarks>();

function computeMarkersInParagraph(
  paragraph: OoxmlParagraphNode,
  retainAcrossReads: boolean
): ParagraphMarks {
  // Read offsets only when the first marker appears. Most paragraphs have none.
  let offsets: ReturnType<typeof paragraphOffsetIndex> | undefined;
  let ranges: MarkerPoint[] | undefined;
  let all: CommentPoint[] | undefined;
  function add(node: OoxmlElement, kind: CommentPoint['kind']) {
    const commentId = wml(node, 'id');
    if (commentId === undefined) return;
    offsets ??= retainAcrossReads
      ? paragraphOffsetIndex(paragraph)
      : transientParagraphOffsetIndex(paragraph);
    const span = offsets.spanOf(node);
    if (!span || kind === 'reference') {
      // Keep paragraphs with hidden markers in the source list for both field views.
      (all ??= ranges?.slice() ?? []).push({ commentId, kind, offset: span?.start ?? null });
    } else {
      const marker = { commentId, kind, offset: span.start };
      (ranges ??= []).push(marker);
      all?.push(marker);
    }
  }
  const walk = (children: readonly OoxmlNode[], depth: number): void => {
    if (depth >= MAX_INLINE_CONTAINER_DEPTH) return;
    for (const child of children) {
      if (child.kind === 'textValue') continue;
      if (child.kind === 'commentRangeStart' || child.kind === 'commentRangeEnd') {
        add(child, child.kind === 'commentRangeStart' ? 'start' : 'end');
        continue;
      }
      // w:commentReference (CT_Markup, §17.13.4.5) sits directly in w:r
      // (CT_R, §17.3.2.25), possibly between two w:t (CT_Text, §17.3.3.31).
      if (child.kind === 'run') {
        for (const node of child.children) {
          if (node.kind === 'commentReference') add(node, 'reference');
        }
        continue;
      }
      // A link is a run container like a revision wrapper, and either can hold the other.
      // Depth is bounded for the same reason the layout walk bounds it: nesting is the
      // cheapest unbounded axis in an attacker-controlled file.
      // A w:fldSimple (CT_SimpleField, §17.16.19) exposes offsets only for
      // editable results. A hidden result cannot supply a guessed position.
      if (isInlineRunContainer(child) || isFldSimple(child)) {
        walk(child.children, depth + 1);
        continue;
      }
      if (!isContentControlNode(child)) continue;
      const content = contentControlContentOf(child);
      if (content) walk(content.children, depth + 1);
    }
  };
  walk(paragraph.children, 0);
  if (!ranges && !all) return NO_MARKS;
  return { ranges: ranges ?? NO_MARKS.ranges, all: all ?? ranges! };
}

/**
 * Every comment anchor in one story, in document order.
 *
 * Overlapping and nested ranges are supported because each anchor is resolved independently —
 * files contain both, and a model that assumed ranges nest cleanly would mis-anchor them.
 *
 * A marker with no matching end or start identifies a single point (§§17.13.4.3–4).
 * Flag the incomplete range without extending it to a different comment.
 */
export function commentAnchorsOfStory(part: OoxmlPart): CommentAnchor[] {
  return commentAnchorsOfStoryWithPolicy(part, true);
}

/** Export-only cold derivation that does not populate interactive comment memos. @internal */
export function commentAnchorsOfStoryTransient(part: OoxmlPart): CommentAnchor[] {
  return commentAnchorsOfStoryWithPolicy(part, false);
}

function commentAnchorsOfStoryWithPolicy(
  part: OoxmlPart,
  retainAcrossReads: boolean
): CommentAnchor[] {
  const anchors: CommentAnchor[] = [];
  const sources = anchorSources(part, retainAcrossReads);
  visitAnchors(sources, retainAcrossReads, (commentId, start, end, source) => {
    const partName = part.name;
    anchors.push(
      source === 'reference'
        ? { commentId, partName, start, end, orphaned: false, referenceOnly: true }
        : { commentId, partName, start, end, orphaned: source === 'incomplete' }
    );
  });
  return anchors;
}

/** Exact start/end of one comment's range markers under an owner root. */
export interface CommentMarkerSpan {
  readonly startParagraphId: string;
  readonly startOffset: number;
  readonly endParagraphId: string;
  readonly endOffset: number;
}

/**
 * Thread resolution must compare the exact ranges the cards show, including
 * overlapping inline and block pairs. Charge every node in this owner story
 * before reading offsets. A truncated scan never produces a partial thread.
 */
export function collectOwnerCommentSpans(
  root: OoxmlNode,
  budget: CommentScanBudget
): {
  readonly spans: Map<string, CommentMarkerSpan>;
  readonly truncated: boolean;
  readonly ownerIds?: ScannedOwnerIds;
} {
  const spans = new Map<string, CommentMarkerSpan>();
  const ids = new Set<string>();
  const sources = sourcesIn(root, 0, false, { retain: false, choices: 0, scan: { budget, ids } });
  if (!budget.truncated && root.kind !== 'textValue') {
    visitAnchors(resolveBlockEdges(root, 0, sources), false, (id, start, end, source) => {
      if (source === 'incomplete' || (source === 'reference' && spans.has(id))) return;
      spans.set(id, {
        startParagraphId: start.paragraphId,
        startOffset: start.offset,
        endParagraphId: end.paragraphId,
        endOffset: end.offset,
      });
    });
  }
  if (budget.truncated) return { spans, truncated: true };
  return { spans, truncated: false, ownerIds: { root, values: ids } };
}

type AnchorOrigin = 'pair' | 'reference' | 'incomplete';

function visitAnchors(
  sources: readonly AnchorSource[],
  retainAcrossReads: boolean,
  emit: (id: string, start: CommentPosition, end: CommentPosition, source: AnchorOrigin) => void
): void {
  const offsetsOf = retainAcrossReads ? paragraphOffsetIndex : transientParagraphOffsetIndex;
  // A reference can precede its range. Once a possible point appears, hold
  // subsequent results in source order until we have seen the whole story.
  interface Anchor {
    readonly commentId: string;
    readonly start: CommentPosition;
    readonly end: CommentPosition;
    readonly source: AnchorOrigin;
  }
  const pending: (Anchor | undefined)[] = [];
  function range(
    commentId: string,
    start: CommentPosition,
    end: CommentPosition,
    source: AnchorOrigin
  ) {
    if (pending.length) pending.push({ commentId, start, end, source });
    else emit(commentId, start, end, source);
  }
  function collect(sources: readonly AnchorSource[]) {
    const open = new Map<string, CommentPosition>();
    // Keep references local to the story. A range marker or a repeated
    // reference rules out a unique point, even when its paragraph is missing.
    const pointIndex = new Map<string, number | null>();
    function excludePoint(id: string) {
      const index = pointIndex.get(id);
      if (index != null) pending[index] = undefined;
      pointIndex.set(id, null);
    }
    let previousEnd: OoxmlParagraphNode | undefined;
    let length = 0;
    function put(commentId: string, kind: CommentPoint['kind'], position: CommentPosition) {
      if (kind === 'reference' && !pointIndex.has(commentId)) {
        pointIndex.set(commentId, pending.length);
        pending.push({ commentId, start: position, end: position, source: 'reference' });
        return;
      }
      excludePoint(commentId);
      if (kind === 'reference') return;
      if (kind === 'start') {
        open.set(commentId, position);
        return;
      }
      const start = open.get(commentId);
      open.delete(commentId);
      range(commentId, start ?? position, position, start ? 'pair' : 'incomplete');
    }
    for (const source of sources) {
      if (source.kind === 'story') {
        collect(source.sources);
      } else if (source.kind === 'paragraph') {
        for (const point of markersInParagraphWithPolicy(source, retainAcrossReads).all) {
          if (point.offset === null) excludePoint(point.commentId);
          else put(point.commentId, point.kind, { paragraphId: source.id, offset: point.offset });
        }
      } else if (!source.paragraph) {
        excludePoint(source.commentId);
      } else {
        // Many comments can end together. The transient reader has no offset cache.
        if (source.kind === 'end' && previousEnd !== source.paragraph) {
          previousEnd = source.paragraph;
          length = offsetsOf(previousEnd).length;
        }
        const position = {
          paragraphId: source.paragraph.id,
          offset: source.kind === 'start' ? 0 : length,
        };
        if (retainAcrossReads && source.xmlDepth !== undefined)
          displacedEdges.set(position, source.xmlDepth);
        put(source.commentId, source.kind, position);
      }
    }
    for (const [commentId, start] of open) range(commentId, start, start, 'incomplete');
  }
  collect(sources);
  for (const anchor of pending) {
    if (anchor) emit(anchor.commentId, anchor.start, anchor.end, anchor.source);
  }
}

type AnchorSource =
  | OoxmlParagraphNode
  | BlockEdge
  | { readonly kind: 'story'; readonly sources: readonly AnchorSource[]; readonly size: number };

interface BlockEdge {
  readonly kind: 'start' | 'end';
  readonly commentId: string;
  readonly marker: OoxmlNode;
  readonly paragraph?: OoxmlParagraphNode;
  readonly xmlDepth?: number;
}

// A w:commentRangeStart / w:commentRangeEnd (CT_MarkupRange, ECMA-376
// Part 1 §§17.13.4.4, 17.13.4.3) can surround whole blocks. An adjacent
// w:customXml (CT_CustomXmlBlock, §17.5.1.6) contributes no characters.
// w:displacedByCustomXml (ST_DisplacedByCustomXml, §17.18.13) orders the
// tags at that edge. Keep their order in the tree and read the enclosed text.
// w:sdtContent (CT_SdtContentBlock, §17.5.2.34), w:tbl (CT_Tbl, §17.4.37),
// w:tr (CT_Row, §17.4.78) and w:tc (CT_Tc, §17.4.65) can also contain markers.
function blockContainer(node: OoxmlElement) {
  if (node.namespaceUri !== WML_NAMESPACE_URI) return false;
  // Tracked run content can wrap a range marker between blocks (CT_RunTrackChange,
  // w:ins §17.13.5.18, w:del §17.13.5.14, w:moveFrom §17.13.5.22, w:moveTo §17.13.5.25).
  if (node.localName !== 'customXml' && isInlineRunContainer(node)) return true;
  switch (node.localName) {
    case 'body':
    case 'hdr':
    case 'ftr':
    case 'footnote':
    case 'endnote':
    case 'txbxContent':
    case 'customXml':
    case 'sdtContent':
    case 'tbl':
    case 'tr':
    case 'tc':
      return true;
    default:
      return false;
  }
}

// Keep each w:footnote and w:endnote (CT_FtnEdn, §§17.11.10, 17.11.2),
// including separators, and w:txbxContent (CT_TxbxContent, §20.4.2.38) separate.
function separateStory(node: OoxmlElement) {
  return (
    node.kind === 'note' ||
    (node.namespaceUri === WML_NAMESPACE_URI && node.localName === 'txbxContent')
  );
}

// A marker can sit just inside a wrapper whose last paragraph precedes it.
// Resolve the entire story's block boundaries together. Skip runs, properties,
// and each nested story. No walk is needed for the usual inline-only case.
function resolveBlockEdges(
  root: OoxmlElement,
  depth: number,
  sources: readonly AnchorSource[]
): readonly AnchorSource[] {
  if (!sources.some((s) => s.kind === 'start' || s.kind === 'end')) return sources;
  const edges = new Map<OoxmlNode, OoxmlParagraphNode>();
  const pending = new Map<string, OoxmlNode>();
  let displaced: Map<OoxmlNode, number> | undefined;
  let previous: OoxmlParagraphNode | undefined;
  let previousXmlDepth = 0;
  function visit(node: OoxmlNode, level: number, xmlDepth: number) {
    if (level > MAX_STORY_WALK_DEPTH || node.kind === 'textValue') return;
    if (node.kind === 'paragraph') {
      // A drawing's text box inside this w:p (CT_P, §17.3.1.22) has its own story.
      if (pending.size) {
        for (const marker of pending.values()) {
          edges.set(marker, node);
          // No opening block tag intervenes when the paragraph is
          // already inside the same XML as the start marker.
          const outer = displaced?.get(marker);
          if (outer !== undefined && xmlDepth <= outer) displaced!.delete(marker);
        }
        pending.clear();
      }
      previous = node;
      previousXmlDepth = xmlDepth;
      return;
    }
    if (node.kind === 'commentRangeStart' || node.kind === 'commentRangeEnd') {
      const commentId = wml(node, 'id');
      if (commentId === undefined) return;
      if (node.kind === 'commentRangeStart') {
        pending.set(commentId, node);
        if (wml(node, 'displacedByCustomXml') === 'next')
          (displaced ??= new Map()).set(node, xmlDepth);
      } else if (!pending.delete(commentId) && previous) {
        // With no intervening paragraph, a pair cannot cover neighboring text.
        edges.set(node, previous);
        if (previousXmlDepth > xmlDepth && wml(node, 'displacedByCustomXml') === 'prev')
          (displaced ??= new Map()).set(node, xmlDepth);
      }
      return;
    }
    if (node !== root) {
      if (separateStory(node)) return;
      if (!blockContainer(node) && !isContentControlNode(node)) return;
    }
    if (node.namespaceUri === WML_NAMESPACE_URI && node.localName === 'customXml') xmlDepth++;
    for (const child of node.children) visit(child, level + 1, xmlDepth);
  }
  visit(root, depth, 0);
  return sources.map((s) =>
    s.kind === 'start' || s.kind === 'end'
      ? { ...s, paragraph: edges.get(s.marker), xmlDepth: displaced?.get(s.marker) }
      : s
  );
}

const MAX_STORY_WALK_DEPTH = MAX_COMMENT_SCAN_DEPTH;
const NO_SOURCES: readonly AnchorSource[] = Object.freeze([]);

// An embedded story wraps many sources in a single entry. Count the contents
// against the per-revision limit, including stories below a table or control.
function sourceCount(sources: readonly AnchorSource[]): number {
  let count = sources.length;
  for (const source of sources) {
    if (source.kind === 'story') count += source.size;
  }
  return count;
}

// The root and body change on each edit. Keep only the most recent roots.
// Keep paragraph identities so each field view reads its own lengths.
const markedSourcesByRoot = createRecentRootCache<readonly AnchorSource[]>(8);
const sourceMemo = createSubtreeAggregateMemo<{
  readonly depth: number;
  readonly sources: readonly AnchorSource[];
}>();
const NO_MARKED_ENTRIES = Array.from({ length: MAX_STORY_WALK_DEPTH + 1 }, (_, depth) =>
  Object.freeze({ depth, sources: NO_SOURCES })
);

function anchorSources(part: OoxmlPart, retain: boolean): readonly AnchorSource[] {
  const cached = retain ? markedSourcesByRoot.get(part.root) : undefined;
  if (cached) return cached;
  const sources = resolveBlockEdges(
    part.root,
    0,
    sourcesIn(part.root, 0, false, { retain, choices: 0 })
  );
  if (retain) markedSourcesByRoot.set(part.root, sources);
  return sources;
}

interface AnchorPass {
  readonly retain: boolean;
  readonly scan?: { readonly budget: CommentScanBudget; readonly ids: Set<string> };
  choices: number;
}

// Edits replace the root and body. Reuse unchanged descendants at the same
// depth, since the traversal limit depends on it. Do not retain individual runs.
// The transient export path visits every paragraph without using memos.
function sourcesIn(
  node: OoxmlNode,
  depth: number,
  insideParagraph: boolean,
  pass: AnchorPass,
  inherited = emptyNamespaceScope()
): readonly AnchorSource[] {
  const { retain, scan } = pass;
  const budget = scan?.budget;
  if (budget && (budget.truncated || !chargeVisit(budget))) return NO_SOURCES;
  if (node.kind === 'textValue') return NO_SOURCES;
  if (scan) recordParaId(node, scan.ids);
  if (depth > MAX_STORY_WALK_DEPTH) {
    if (budget) budget.truncated = true;
    return NO_SOURCES;
  }
  // w:comment (CT_Comment, §17.13.4.2) holds the discussion. Ignore any
  // w:commentReference inside it (§17.13.4.5). A budgeted owner scan must
  // still count every node and collect paragraph IDs in the part.
  const commentContent = node.kind === 'comments' || node.kind === 'comment';
  if (commentContent && !scan) return NO_SOURCES;
  const memoize = retain && !insideParagraph && depth >= 2 && keepsSubtreeMemo(node);
  const cached = memoize ? sourceMemo.get(node) : undefined;
  if (cached && cached.depth === depth) return cached.sources;
  const choicesBefore = pass.choices;
  const scope = namespaceScopeForNode(inherited, node);
  const nestedStory = separateStory(node);
  const inline = !nestedStory && (insideParagraph || node.kind === 'paragraph');
  let selected: OoxmlNode | null | undefined;
  let found: AnchorSource[] | undefined;
  if (
    node.kind === 'paragraph' &&
    (!retain || markersInParagraphWithPolicy(node, true).all.length)
  ) {
    found = [node];
  }
  for (const child of node.children) {
    if (
      !inline &&
      depth < MAX_STORY_WALK_DEPTH &&
      (child.kind === 'commentRangeStart' || child.kind === 'commentRangeEnd') &&
      blockContainer(node)
    ) {
      if (scan) {
        if (!chargeVisit(scan.budget)) return NO_SOURCES;
        recordParaId(child, scan.ids);
      }
      const commentId = wml(child, 'id');
      if (commentId !== undefined) {
        (found ??= []).push({
          kind: child.kind === 'commentRangeStart' ? 'start' : 'end',
          commentId,
          marker: child,
        });
      }
      continue;
    }
    const inner = sourcesIn(child, depth + 1, inline, pass, scope);
    if (budget?.truncated) return NO_SOURCES;
    if (!inner.length || commentContent) continue;
    // ECMA-376 Part 3 §§7.5–7.7 and 9.3. Only the selected mc:Choice or
    // mc:Fallback owns the visible text box. Count ids in both copies above.
    if (isMcAlternateContent(node)) {
      if (selected === undefined) {
        selected = selectedRunLevelMcBranch(node, inherited).branch;
        pass.choices++;
      }
      if (child !== selected) continue;
    }
    found ??= [];
    for (const source of inner) found.push(source);
  }
  // An unmatched start in a note or text box cannot pair with another story's end.
  const sources: readonly AnchorSource[] =
    found && nestedStory
      ? [
          {
            kind: 'story',
            sources: resolveBlockEdges(node, depth, found),
            size: sourceCount(found),
          },
        ]
      : (found ?? NO_SOURCES);
  // An inherited prefix can change which copy is visible with the same nodes.
  // Cache only answers that did not depend on a compatibility choice.
  if (memoize && pass.choices === choicesBefore) {
    sourceMemo.set(
      node,
      sources === NO_SOURCES ? NO_MARKED_ENTRIES[depth]! : { depth, sources },
      sourceCount(sources)
    );
  }
  return sources;
}

/**
 * The comments in `word/comments.xml`, in authored order.
 *
 * Every value here comes from a file an attacker fully controls, so nothing is interpreted:
 * author, initials and date are carried verbatim for a surface that will set them as TEXT.
 */
export function commentsOfPart(part: OoxmlPart): CommentRecord[] {
  const comments: CommentRecord[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'comment') {
      const record = commentRecordOf(node);
      if (record) comments.push(record);
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(part.root);
  return comments;
}

/**
 * One `w:comment` (`CT_Comment`, ECMA-376 Part 1, 17.13.4.2) as a record, or `undefined` when
 * it has no `@w:id`.
 *
 * A reply-rich thread holds tens of thousands of these, so each comment reads its attribute
 * list once and its children once. Each attribute keeps its first value, as `attribute` does.
 * Optional fields are assigned only when present, in the order the record type declares them.
 */
function commentRecordOf(node: OoxmlElement): CommentRecord | undefined {
  let id: string | undefined;
  let author: string | undefined;
  let initials: string | undefined;
  let date: string | undefined;
  let rawParent: string | undefined;
  for (const entry of node.attributes) {
    if (entry.namespaceUri === WML_NAMESPACE_URI) {
      switch (entry.localName) {
        case 'id':
          id ??= entry.value;
          break;
        case 'author':
          author ??= entry.value;
          break;
        case 'initials':
          initials ??= entry.value;
          break;
        case 'date':
          date ??= entry.value;
          break;
      }
    } else if (entry.namespaceUri === W16CID_NAMESPACE_URI && entry.localName === 'parentId') {
      rawParent ??= entry.value;
    }
  }
  if (id === undefined) return undefined;
  const blocks: OoxmlElement[] = [];
  let last: OoxmlElement | undefined;
  for (const child of node.children) {
    if (child.kind === 'paragraph') {
      blocks.push(child);
      last = child;
    } else if (child.kind === 'table') {
      blocks.push(child);
    }
  }
  const paraId = last ? attribute(last, W14_NAMESPACE_URI, 'paraId') : undefined;
  const record: {
    id: string;
    author: string;
    initials?: string;
    date?: string;
    // Optional until it is set below, so it keeps its place after `date` in key order.
    blocks?: readonly OoxmlElement[];
    paraId?: string;
    parentCommentId?: string;
  } = { id, author: author ?? '' };
  if (initials !== undefined) record.initials = initials;
  if (date !== undefined) record.date = date;
  record.blocks = blocks;
  if (paraId !== undefined) record.paraId = paraId;
  // A comment naming ITSELF as parent is a file defect, not a cycle to propagate.
  if (rawParent !== undefined && rawParent !== id) record.parentCommentId = rawParent;
  return record as CommentRecord;
}

/**
 * Thread state by `w14:paraId`, from `commentsExtended.xml`.
 *
 * The part being PRESENT is not evidence of threading. `issue-68-large-comments-suggestions.docx`
 * ships it with 212 entries carrying `@w15:done` and not one `@w15:paraIdParent`, so it records
 * resolved state for a flat list. Absent parent means top-level, and that is a fact about the
 * file rather than a default this code chose.
 */
export function threadStateOfPart(part: OoxmlPart): Map<string, CommentThreadState> {
  const states = new Map<string, CommentThreadState>();
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.namespaceUri === W15_NAMESPACE_URI && node.localName === 'commentEx') {
      // One read of the attribute list, each attribute at its first value as `attribute`
      // returns it, and no temporary objects: a reply-rich thread has a record per reply.
      let paraId: string | undefined;
      let parent: string | undefined;
      let done: string | undefined;
      for (const entry of node.attributes) {
        if (entry.namespaceUri !== W15_NAMESPACE_URI) continue;
        if (entry.localName === 'paraId') paraId ??= entry.value;
        else if (entry.localName === 'paraIdParent') parent ??= entry.value;
        else if (entry.localName === 'done') done ??= entry.value;
      }
      if (paraId !== undefined) {
        // `@w15:done` is `ST_OnOff`: absent reads as false, and only the true spellings
        // count. A file writing `done="0"` means unresolved, not resolved.
        const resolved = done === '1' || done === 'true' || done === 'on';
        states.set(
          paraId.toUpperCase(),
          parent === undefined
            ? { done: resolved }
            : { parentParaId: parent.toUpperCase(), done: resolved }
        );
      }
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(part.root);
  return states;
}

/**
 * Whether the package holds any `w:comment` record — the cheap gate before a reap.
 *
 * Overflow cannot prove the package is comment-free, so it returns true and the reap still
 * runs rather than skipping cleanup.
 */
export function hasAnyComment(pkg: OoxmlPackage): boolean {
  const budget = createCommentScanBudget();
  for (const part of pkg.parts.values()) {
    if (!part.name.endsWith('.xml')) continue;
    if (!chargePart(budget)) return true;
    let found = false;
    const finished = walkCharged(part.root, budget, (node) => {
      if (node.kind !== 'comment') return false;
      found = true;
      return true;
    });
    if (found) return true;
    if (!finished) return true;
  }
  return false;
}
