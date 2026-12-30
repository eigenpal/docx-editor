// Inline content controls at a caret edge: what Backspace and Delete remove as one unit.

import type { OoxmlElement, OoxmlNode, OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import {
  contentControlContentOf,
  declaredLockOf,
  holdsInlineWrappers,
  inlineContainersOf,
  isBoundContentControl,
  isContentControlNode,
} from './tree-op-nodes.ts';
import { holdsContentControl } from './tree-op-restricted-edge.ts';
import {
  paragraphOffsetIndex,
  segmentAncestryNodeId,
  segmentsOf,
  type Segment,
} from './tree-op-segments.ts';

/** One inline content control's identity and the UTF-16 span its content covers. */
export interface InlineControlSpan {
  readonly controlId: string;
  readonly start: number;
  readonly end: number;
}

function idsUnder(node: OoxmlNode, out: Set<string>): void {
  out.add(node.id);
  if (node.kind === 'textValue') return;
  for (const child of node.children) idsUnder(child, out);
}

function spanOf(container: OoxmlNode, segments: readonly Segment[]): InlineControlSpan | null {
  const ids = new Set<string>();
  idsUnder(container, ids);
  let start = Number.MAX_SAFE_INTEGER;
  let end = -1;
  for (const candidate of segments) {
    if (!ids.has(segmentAncestryNodeId(candidate))) continue;
    if (candidate.start < start) start = candidate.start;
    if (candidate.end > end) end = candidate.end;
  }
  if (end < 0) return null;
  return { controlId: container.id, start, end };
}

function spanOfControl(
  paragraph: OoxmlParagraphNode,
  segments: readonly Segment[],
  segment: Segment
): InlineControlSpan | null {
  const container = inlineContainersOf(paragraph, segmentAncestryNodeId(segment)).find(
    (ancestor) => ancestor.kind === 'contentControl'
  );
  return container ? spanOf(container, segments) : null;
}

/**
 * The outermost inline content controls (`w:sdt`, ECMA-376 Part 1, 17.5.2.31) wholly inside
 * `[start, end)` whose characters no edit may touch: `w:lock` (Part 1, 17.5.2.23) is
 * `contentLocked` or `sdtContentLocked`, or the control has a `w:dataBinding` (Part 1, 17.5.2.6). The store refuses to delete such a range as
 * text. It removes a `contentLocked` or bound control whole, and refuses a `sdtContentLocked` one.
 */
export function wholeProtectedControlsIn(
  paragraph: OoxmlParagraphNode,
  start: number,
  end: number
): InlineControlSpan[] {
  const segments = segmentsOf(paragraph);
  const found: InlineControlSpan[] = [];
  const visit = (node: OoxmlNode): void => {
    // A nested paragraph (a text box) is its own story, not this paragraph's offsets.
    if (node.kind === 'textValue' || node.kind === 'paragraph') return;
    if (
      node.kind === 'contentControl' &&
      (declaredLockOf(node).content || isBoundContentControl(node))
    ) {
      const span = spanOf(node, segments);
      if (span && span.start >= start && span.end <= end) {
        found.push(span);
        return;
      }
    }
    for (const child of node.children) visit(child);
  };
  for (const child of paragraph.children) visit(child);
  return found;
}

/**
 * The innermost inline content control whose content ends exactly at `offset` — the caret
 * at its right outer edge. What Backspace consults to delete the node as ONE unit
 * (pro-review-and-custom-nodes 4.6): deleting its last character from outside would either
 * strip one letter from a content-locked label (refused, so the key looks dead) or leave a
 * half-deleted chip whose tag still claims the full payload.
 */
export function inlineControlEndingAt(
  paragraph: OoxmlParagraphNode,
  offset: number
): InlineControlSpan | null {
  const segments = segmentsOf(paragraph);
  const before = [...segments].reverse().find((s) => s.end === offset && s.end > s.start);
  if (!before) return null;
  const span = spanOfControl(paragraph, segments, before);
  return span && span.end === offset ? span : null;
}

/** The forward-delete mirror: the control whose content STARTS exactly at `offset`. */
export function inlineControlStartingAt(
  paragraph: OoxmlParagraphNode,
  offset: number
): InlineControlSpan | null {
  const segments = segmentsOf(paragraph);
  const after = segments.find((s) => s.start === offset && s.end > s.start);
  if (!after) return null;
  const span = spanOfControl(paragraph, segments, after);
  return span && span.start === offset ? span : null;
}

/**
 * Whether a paragraph break at `offset` falls strictly inside an inline content control
 * (`w:sdt`, `CT_SdtRun`, ECMA-376 Part 1, 17.5.2.31), at any depth.
 *
 * A split there divides one control into two `w:sdt` elements. Both keep the same `w:id`,
 * which must be unique (`CT_SdtPr`, Part 1, 17.5.2.18), and the same tag, alias, and data
 * binding. A break at either edge of the control is beside it, not inside, so it is allowed.
 */
export function paragraphBreakSplitsInlineControl(
  paragraph: OoxmlParagraphNode,
  offset: number
): boolean {
  const segments = segmentsOf(paragraph);
  const visit = (node: OoxmlNode): boolean => {
    // A nested paragraph (a text box) is its own story, not this paragraph's offsets.
    if (node.kind === 'textValue' || node.kind === 'paragraph') return false;
    if (node.kind === 'contentControl') {
      const span = spanOf(node, segments);
      if (span && span.start < offset && offset < span.end) return true;
    }
    return node.children.some(visit);
  };
  return paragraph.children.some(visit);
}

/**
 * The element whose children a new inline wrapper around `[start, end)` rearranges: the
 * paragraph, or the `w:sdtContent` of the innermost inline content control that holds the
 * range. An empty range is a caret where a new control goes.
 *
 * Null when no place keeps every inline control whole: the range crosses a control's edge, or
 * it is part of a control that cannot hold a wrapper ({@link holdsInlineWrappers}). Cutting the
 * control there leaves two `w:sdt` elements (`CT_SdtRun`, ECMA-376 Part 1, 17.5.2.31) with one
 * `w:id`, which must be unique (17.5.2.18), and one `w:dataBinding` (17.5.2.6), so the stored
 * value becomes the text of one piece. A range that covers a control takes it whole.
 */
export function inlineWrapperHost(
  paragraph: OoxmlParagraphNode,
  start: number,
  end: number
): OoxmlElement | null {
  if (!holdsContentControl(paragraph)) return paragraph;
  const offsets = paragraphOffsetIndex(paragraph);
  let host: OoxmlElement = paragraph;
  // False when the range would divide a control under `node`.
  const visit = (node: OoxmlNode): boolean => {
    // A nested paragraph (a text box) is its own story, not this paragraph's offsets.
    if (node.kind === 'textValue' || node.kind === 'paragraph') return true;
    if (isContentControlNode(node)) {
      const span = offsets.spanOf(node);
      if (!span || span.end <= start || span.start >= end) return true;
      if (start <= span.start && span.end <= end) return true;
      if (start < span.start || end > span.end) return false;
      const content = contentControlContentOf(node);
      if (!content || !holdsInlineWrappers(node)) return false;
      host = content;
    }
    return node.children.every(visit);
  };
  return paragraph.children.every(visit) ? host : null;
}
