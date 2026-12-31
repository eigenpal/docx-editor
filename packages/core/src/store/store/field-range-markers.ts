// The range markers inside a field that is one character to an edit.
//
// `w:fldSimple` (CT_SimpleField, ECMA-376 Part 1, 17.16.19) and the result of a `w:fldChar`
// field (CT_FldChar, 17.16.18) can hold `w:bookmarkStart` and `w:bookmarkEnd` (17.13.6.2 and
// 17.13.6.1) and other range markers. The whole field is one character, so an edit that
// deletes or replaces it needs two things to treat the markers as it does around plain text
// (`tree-op-bookmark-edits.ts`):
//
// - where each marker stands in the field: before the result, after it, or between two parts;
// - the markers put in the place of a `w:fldSimple` that the edit removes, as the markers of a
//   `w:fldChar` field stay between the runs around it.

import { isFieldChrome, isFldChar, isFldSimple } from '../package/field-nodes.ts';
import { FieldResultsModeMemo } from '../package/field-result-mode.ts';
import {
  findNode,
  parentNodeOf,
  removeNode,
  replaceChildren,
  type EditOptions,
  type OoxmlEditResult,
} from '../package/ooxml-edit.ts';
import { MAX_INLINE_CONTAINER_DEPTH } from '../package/ooxml-shared.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlParagraphNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { isCommentAnchorRun, isRangeMarker } from './retained-range-markers.ts';
import { wmlAttribute } from './revision-address.ts';
import { paragraphOffsetIndex, type Segment } from './tree-op-segments.ts';

/** Whether a segment is a field: not text, a picture, or a note reference. */
const isFieldSegment = (segment: Segment): boolean =>
  segment.removeNodeIds !== undefined &&
  (isFldSimple(segment.node) || isFldChar(segment.node, 'begin'));

/** The range markers in one field, each with the number of result parts before it. */
interface OpenField {
  readonly segment: Segment;
  /** The node that ends the field: its `end` character, or the `w:fldSimple` itself. */
  readonly endId: string;
  readonly markers: { readonly node: OoxmlElement; readonly partsBefore: number }[];
  /**
   * The parts of the result. A `w:fldSimple` in the result of a `w:fldChar` field is a character
   * of its own, so it is its segment here. Every other part belongs to the field: null.
   */
  readonly parts: (Segment | null)[];
  /** The field that holds this one, when this one is a character of its own in it. */
  readonly outer: OpenField | null;
  nesting: number;
  inResult: boolean;
}

/** Where the range markers inside the fields of a paragraph stand. */
interface FieldMarkers {
  readonly offsets: Map<string, number>;
  /** The markers of a bookmark with no part of the result between its two markers. */
  readonly points: Set<string>;
}

/** Give the markers of a field that ended their offsets. */
function placeMarkers(field: OpenField, { offsets, points }: FieldMarkers): void {
  const { segment, parts, markers } = field;
  // For each number of parts, the last field among them that is a character of its own.
  const lastField: number[] = [-1];
  parts.forEach((part, index) => lastField.push(part ? index : lastField[index]!));
  const starts = new Map<
    string,
    { readonly nodeId: string; readonly offset: number; readonly partsBefore: number }
  >();
  for (const { node, partsBefore } of markers) {
    const inside = partsBefore === 0 ? 0 : partsBefore === parts.length ? 1 : 0.5;
    const id = wmlAttribute(node, 'id');
    let offset = segment.start + inside;
    if (node.kind === 'bookmarkStart') {
      // At the end of the result, the start is also after the last field in it.
      const before = partsBefore === parts.length ? parts[lastField[partsBefore]!]?.end : undefined;
      offset = parts[partsBefore]?.start ?? before ?? offset;
      if (id !== undefined) starts.set(id, { nodeId: node.id, offset, partsBefore });
    } else {
      // Only a field between the start and the end moves the end past it.
      const start = id === undefined ? undefined : starts.get(id);
      const last = lastField[partsBefore]!;
      if (last >= (start?.partsBefore ?? 0)) offset = parts[last]!.end;
      if (start) offset = Math.max(offset, start.offset);
      if (start?.partsBefore === partsBefore) points.add(start.nodeId).add(node.id);
    }
    offsets.set(node.id, offset);
  }
}

/**
 * The offset of each range marker inside a field that is one character. A marker before the
 * result has the field's start and a marker after it has the field's end. A marker between two
 * parts of the result has the middle of the character, so an edit of the whole field encloses it.
 * A marker beside a field in the result that is a character of its own has that field's edge.
 */
export function fieldMarkerOffsets(paragraph: OoxmlParagraphNode): ReadonlyMap<string, number> {
  return fieldMarkersOf(paragraph).offsets;
}

function fieldMarkersOf(paragraph: OoxmlParagraphNode): FieldMarkers {
  let markers = markersByParagraph.get(paragraph);
  if (!markers) markersByParagraph.set(paragraph, (markers = readFieldMarkers(paragraph)));
  return markers;
}

/** A paragraph node never changes, so its markers are read once for each field results mode. */
const markersByParagraph = new FieldResultsModeMemo<OoxmlParagraphNode, FieldMarkers>();

/** Whether a node in a run is not content: the run's properties and a saved page position. */
const showsNothing = (node: OoxmlNode): boolean =>
  node.kind === 'runProperties' ||
  (node.kind !== 'textValue' &&
    node.namespaceUri === WML_NAMESPACE_URI &&
    node.localName === 'lastRenderedPageBreak');

function readFieldMarkers(paragraph: OoxmlParagraphNode): FieldMarkers {
  const markers: FieldMarkers = { offsets: new Map(), points: new Set() };
  const fields = new Map(
    paragraphOffsetIndex(paragraph)
      .segments.filter(isFieldSegment)
      .map((segment) => [segment.node.id, segment])
  );
  if (fields.size === 0) return markers;
  let open: OpenField | null = null;
  const visit = (node: OoxmlNode, inRun: boolean, depth: number): void => {
    // A text box's paragraphs measure their own text.
    if (node.kind === 'textValue' || node.kind === 'paragraph') return;
    if (depth > MAX_INLINE_CONTAINER_DEPTH) return;
    const segment = fields.get(node.id);
    if (segment) {
      const simple = isFldSimple(node);
      if (open?.inResult) open.parts.push(segment);
      open = {
        segment,
        endId: simple ? node.id : segment.removeNodeIds!.at(-1)!,
        markers: [],
        parts: [],
        outer: open,
        nesting: 0,
        inResult: simple,
      };
    }
    if (open && isRangeMarker(node)) {
      open.markers.push({ node, partsBefore: open.parts.length });
      return;
    }
    if (inRun) {
      if (!open) return;
      if (isFieldChrome(node)) {
        if (isFldChar(node, 'begin')) open.nesting += 1;
        else if (isFldChar(node, 'end')) open.nesting -= 1;
        else if (open.nesting === 1 && isFldChar(node, 'separate')) open.inResult = true;
      } else if (open.inResult && !showsNothing(node)) open.parts.push(null);
    } else if (!isCommentAnchorRun(node)) {
      for (const child of node.children) visit(child, node.kind === 'run', depth + 1);
    }
    if (open?.endId === node.id) {
      placeMarkers(open, markers);
      open = open.outer;
    }
  };
  for (const child of paragraph.children) visit(child, false, 1);
  return markers;
}

/**
 * The offset where a bookmark that this marker starts or ends has its edge, or null for a marker
 * outside the text. A bookmark around a part of the result of a one-character field covers the
 * whole field. An empty bookmark in the result covers nothing: both edges are one point.
 */
export function bookmarkMarkerOffset(
  paragraph: OoxmlParagraphNode,
  marker: OoxmlNode
): number | null {
  const { offsets, points } = fieldMarkersOf(paragraph);
  const inField = offsets.get(marker.id);
  if (inField === undefined) return paragraphOffsetIndex(paragraph).spanOf(marker)?.start ?? null;
  const isPoint = points.has(marker.id);
  return marker.kind === 'bookmarkStart' || isPoint ? Math.floor(inField) : Math.ceil(inField);
}

/** The range markers and comment anchor runs in a `w:fldSimple`, in document order. */
function markersInside(field: OoxmlNode): OoxmlNode[] {
  const found: OoxmlNode[] = [];
  const visit = (node: OoxmlNode, depth: number): void => {
    if (node.kind === 'textValue' || depth > MAX_INLINE_CONTAINER_DEPTH) return;
    if (isRangeMarker(node) || isCommentAnchorRun(node)) found.push(node);
    else if (node.kind !== 'run') for (const child of node.children) visit(child, depth + 1);
  };
  visit(field, 0);
  return found;
}

/**
 * Remove one node of a deleted character. A `w:fldSimple` leaves its range markers in its place,
 * so a range that starts or ends outside the field keeps both markers. The rules for bookmarks
 * then remove the pairs that the deletion encloses.
 */
export function removeAtomNode(
  part: OoxmlPart,
  nodeId: string,
  options?: EditOptions
): OoxmlEditResult {
  const node = findNode(part, nodeId);
  const kept = node && isFldSimple(node) ? markersInside(node) : [];
  const parent = kept.length > 0 ? parentNodeOf(part, nodeId) : null;
  if (!parent) return removeNode(part, nodeId, options);
  const children = parent.children.flatMap((child) => (child.id === nodeId ? kept : [child]));
  return replaceChildren(part, parent.id, children, options);
}
