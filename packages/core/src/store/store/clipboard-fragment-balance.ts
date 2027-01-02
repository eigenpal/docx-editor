// Balance rules for the blocks a clipboard fragment carries: complex fields and bookmarks whose
// partner did not travel, and inline content controls that an edge trim changed. Split out of
// `clipboard-fragment-extract.ts`.

import type { OoxmlElement, OoxmlNode } from '../package/ooxml-tree.ts';
import {
  rewriteBlocksSteps,
  rewriteNodesSteps,
  walkNodesSteps,
} from './clipboard-fragment-walk.ts';
import { isClipboardDrawing, needsClipboardScan } from './clipboard-deferral-policy.ts';
import { isInlineContainerProperty } from '../package/inline-container-properties.ts';
import { commentMarkerId } from './clipboard-fragment-comments.ts';
import { attributeValueOf, contentControlContentOf } from './tree-op-nodes.ts';
import { holdsContentControl } from './tree-op-restricted-edge.ts';
import {
  isParagraph,
  paragraphLength,
  paragraphOffsetIndex,
  type OffsetSpan,
  type Segment,
} from './tree-op-segments.ts';

function withChildren(node: OoxmlElement, children: readonly OoxmlNode[]): OoxmlElement {
  return { ...node, children } as OoxmlElement;
}

interface FieldRun {
  readonly nodeId: string;
  readonly type: 'begin' | 'separate' | 'end' | 'instr';
}

/**
 * What the travelling blocks hold, read in one walk. It describes exactly the blocks it was read
 * from: blocks that a pass rebuilt need a new scan.
 */
export interface FragmentScan {
  readonly hasDrawing: boolean;
  /** Complex-field characters and instructions (`w:fldChar`, CT_FldChar, ECMA-376 Part 1
   *  §17.16.18; `w:instrText`, CT_Text, §17.16.23) of the outermost runs, in document order. */
  readonly fields: readonly FieldRun[];
  /** Ids of `w:bookmarkStart` (CT_Bookmark, §17.13.6.2) and `w:bookmarkEnd` (CT_MarkupRange,
   *  §17.13.6.1). */
  readonly bookmarkStarts: ReadonlySet<string>;
  readonly bookmarkEnds: ReadonlySet<string>;
  /** `w:footnoteReference` and `w:endnoteReference` (CT_FtnEdnRef, §§17.11.14, 17.11.7). */
  readonly noteReferences: readonly OoxmlNode[];
}

/** Read `blocks` for the balance rules and the note closure. */
export function* scanFragmentSteps(blocks: readonly OoxmlNode[]): Generator<void, FragmentScan> {
  let hasDrawing = false;
  const fields: FieldRun[] = [];
  const bookmarkStarts = new Set<string>();
  const bookmarkEnds = new Set<string>();
  const noteReferences: OoxmlNode[] = [];
  // Depth of the run being walked. A run inside it, such as one in a text box, keeps its own
  // field: only the outermost runs take part in the balance.
  let runDepth = Infinity;
  yield* walkNodesSteps(blocks, (node, depth) => {
    if (node.kind === 'textValue') return;
    if (!needsClipboardScan(node)) return 'skip';
    hasDrawing ||= isClipboardDrawing(node);
    if (depth <= runDepth) runDepth = Infinity;
    if (node.kind === 'run' && runDepth === Infinity) {
      runDepth = depth;
      for (const child of node.children) {
        if (child.kind === 'fldChar') {
          const type = attributeValueOf(child, 'fldCharType');
          fields.push({
            nodeId: child.id,
            type: type === 'separate' || type === 'end' ? type : 'begin',
          });
        } else if (child.kind === 'instrText') {
          fields.push({ nodeId: child.id, type: 'instr' });
        }
      }
      return;
    }
    if (node.kind === 'bookmarkStart' || node.kind === 'bookmarkEnd') {
      const id = attributeValueOf(node, 'id');
      if (id !== undefined) (node.kind === 'bookmarkStart' ? bookmarkStarts : bookmarkEnds).add(id);
      return;
    }
    if (node.kind === 'noteReference') noteReferences.push(node);
  });
  return { fields, bookmarkStarts, bookmarkEnds, noteReferences, hasDrawing };
}

/**
 * Keep complex fields balanced ACROSS the whole fragment (review finding 4). A field's
 * `begin` and `end` legally live in different paragraphs — a TOC field spans dozens — so
 * balance is judged over the travelling blocks in document order, not per sibling list.
 * A field cut at either edge drops its machinery (`w:fldChar`, `w:instrText`) and keeps
 * its cached result runs. Answers `blocks` itself when every field is whole.
 */
export function* balanceFieldsSteps(
  blocks: readonly OoxmlNode[],
  sequence: FragmentScan['fields']
): Generator<void, readonly OoxmlNode[]> {
  if (sequence.length === 0) return blocks;

  const drop = new Set<string>();
  const stack: Array<{ readonly beginId: string; separateId: string | null; instrIds: string[] }> =
    [];
  // Machinery seen at depth zero with no owning `begin` in the fragment — a field whose
  // begin was cut away. Its instructions drop; its result (after the free separate) stays.
  let freeSeparateId: string | null = null;
  let freeInstrIds: string[] = [];

  for (const run of sequence) {
    if (run.type === 'begin') {
      stack.push({ beginId: run.nodeId, separateId: null, instrIds: [] });
      continue;
    }
    if (run.type === 'separate') {
      const top = stack[stack.length - 1];
      if (top) top.separateId = run.nodeId;
      else freeSeparateId = run.nodeId;
      continue;
    }
    if (run.type === 'instr') {
      const top = stack[stack.length - 1];
      if (top) top.instrIds.push(run.nodeId);
      else if (freeSeparateId === null) freeInstrIds.push(run.nodeId);
      continue;
    }
    // end
    const top = stack.pop();
    if (top) continue; // matched — the whole field travels intact
    drop.add(run.nodeId);
    if (freeSeparateId !== null) drop.add(freeSeparateId);
    for (const id of freeInstrIds) drop.add(id);
    freeSeparateId = null;
    freeInstrIds = [];
  }
  // Unclosed begins: drop their machinery; result content after their separate stays.
  for (const open of stack) {
    drop.add(open.beginId);
    if (open.separateId !== null) drop.add(open.separateId);
    for (const id of open.instrIds) drop.add(id);
  }
  if (freeSeparateId !== null) drop.add(freeSeparateId);
  for (const id of freeInstrIds) drop.add(id);
  if (drop.size === 0) return blocks;

  return yield* rewriteBlocksSteps(blocks, (node) => (drop.has(node.id) ? null : node));
}

/** The inline content controls that an edge trim does not leave whole, by node id. */
export interface TrimmedControls {
  /** Controls that the range does not touch. */
  readonly outside: ReadonlySet<string>;
  /** Controls that the range holds only a part of. */
  readonly cut: ReadonlySet<string>;
}

/**
 * The inline content controls (`w:sdt`, CT_SdtRun, ECMA-376 Part 1, §17.5.2.31) that a copy from
 * `start` in the paragraph `first` to `end` in the paragraph `last` does not hold whole. Read this
 * before the trim: a control that loses its text shows its placeholder (§17.5.2.39), so after the
 * trim it does not look empty.
 */
export function controlsTrimmedBy(
  first: OoxmlElement,
  start: number,
  last: OoxmlElement,
  end: number
): TrimmedControls {
  const outside = new Set<string>();
  const cut = new Set<string>();
  const add = (
    paragraph: OoxmlElement,
    misses: (span: OffsetSpan) => boolean,
    crosses: (span: OffsetSpan) => boolean
  ): void => {
    if (!isParagraph(paragraph) || !holdsContentControl(paragraph)) return;
    const offsets = paragraphOffsetIndex(paragraph);
    // A complex field (§17.16.18) is one unit at its first node. What its result holds has no
    // width of its own at the end of the field, so a control there takes the place of the field.
    const fieldAt = new Map(offsets.segments.map((segment) => [segment.node.id, segment]));
    let field: Segment | undefined;
    const visit = (node: OoxmlNode): void => {
      // A nested paragraph (a text box) is its own story, not this paragraph's offsets.
      if (node.kind === 'textValue' || node.kind === 'paragraph') return;
      if (node.kind === 'fldChar') {
        field ??= fieldAt.get(node.id);
        if (field?.removeNodeIds?.at(-1) === node.id) field = undefined;
        return;
      }
      const own = node.kind === 'contentControl' && offsets.spanOf(node);
      const span = own && { start: field?.start ?? own.start, end: own.end };
      if (span && misses(span)) {
        outside.add(node.id);
        return;
      }
      if (span) {
        // A control that this edge leaves whole keeps all that it holds.
        if (!crosses(span)) return;
        cut.add(node.id);
      }
      node.children.forEach(visit);
    };
    paragraph.children.forEach(visit);
  };
  if (start > 0)
    add(
      first,
      (span) => span.end <= start,
      (span) => span.start < start
    );
  if (!isParagraph(last) || end < paragraphLength(last))
    add(
      last,
      (span) => span.start >= end,
      (span) => span.end > end
    );
  return { outside, cut };
}

/** The comment marks in `node` (§§17.13.4.3 to 17.13.4.5), without the content beside them. */
function commentMarksIn(node: OoxmlNode): readonly OoxmlNode[] {
  if (node.kind === 'textValue' || node.kind === 'paragraph') return [];
  if (commentMarkerId(node) !== null) return [node];
  const marks = node.children.flatMap(commentMarksIn);
  return node.kind === 'run' && marks.length > 0 ? [withChildren(node, marks)] : marks;
}

const isCommentMark = (node: OoxmlNode): boolean =>
  commentMarkerId(node) !== null ||
  (node.kind === 'run' && node.children.every((child) => commentMarkerId(child) !== null));

/**
 * Inline-SDT edge rule (review finding 7): a control outside the copied range disappears, and one
 * that the range cuts unwraps to its covered runs. Fully covered controls are untouched. A comment
 * on the copied text can have a mark in a control that disappears, so its marks stay.
 */
function resolveEdgeInlineSdts(
  paragraph: OoxmlElement,
  { outside, cut }: TrimmedControls
): OoxmlElement {
  const resolve = (node: OoxmlNode): readonly OoxmlNode[] => {
    if (node.kind === 'textValue' || node.kind === 'paragraph') return [node];
    if (outside.has(node.id)) return commentMarksIn(node);
    if (cut.has(node.id)) {
      const content = contentControlContentOf(node);
      if (content) return content.children.flatMap(resolve);
    }
    const children = node.children.flatMap(resolve);
    if (
      children.length === node.children.length &&
      children.every((c, i) => c === node.children[i])
    )
      return [node];
    // A link or a revision that only held a dropped control goes with it.
    const content = children.filter((child) => !isInlineContainerProperty(node, child));
    return content.every(isCommentMark) ? content : [withChildren(node, children)];
  };
  return withChildren(paragraph, paragraph.children.flatMap(resolve));
}

/**
 * Apply the edge rule to the edge paragraphs `edgeIds`. Each one is a block of its own, or is in a
 * table (`w:tbl`, §17.4.37) or a block control that the range takes a part of.
 */
export function* resolveEdgeControlsSteps(
  blocks: readonly OoxmlNode[],
  edgeIds: ReadonlySet<string>,
  trimmed: TrimmedControls
): Generator<void, readonly OoxmlNode[]> {
  if (trimmed.outside.size === 0 && trimmed.cut.size === 0) return blocks;
  return yield* rewriteBlocksSteps(blocks, (node) => {
    if (node.kind !== 'paragraph') return node;
    return edgeIds.has(node.id) ? resolveEdgeInlineSdts(node, trimmed) : undefined;
  });
}

/**
 * Drop bookmark markers whose partner did not travel (unbalanced starts and ends). Answers
 * `blocks` itself when every marker has its partner.
 */
export function* balanceBookmarksSteps(
  blocks: readonly OoxmlNode[],
  { bookmarkStarts, bookmarkEnds }: Pick<FragmentScan, 'bookmarkStarts' | 'bookmarkEnds'>
): Generator<void, readonly OoxmlNode[]> {
  const balanced = new Set([...bookmarkStarts].filter((id) => bookmarkEnds.has(id)));
  if (balanced.size === bookmarkStarts.size && balanced.size === bookmarkEnds.size) return blocks;

  const kept = yield* rewriteNodesSteps(blocks, (node) => {
    if (!needsClipboardScan(node)) return undefined;
    if (node.kind !== 'bookmarkStart' && node.kind !== 'bookmarkEnd') return node;
    const id = attributeValueOf(node, 'id');
    return id !== undefined && balanced.has(id) ? undefined : null;
  });
  return kept.map((block, index) => block ?? blocks[index]!);
}
