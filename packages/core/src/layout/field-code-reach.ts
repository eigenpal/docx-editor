// Which story blocks can start or end inside a complex field's field codes (DOM-free).
//
// ECMA-376 Part 1: a complex field runs from a w:fldChar (CT_FldChar, §17.16.18) of type
// begin to its end (ST_FldCharType, §17.18.29). Its field codes, the w:instrText runs
// (CT_Text, §17.16.23), continue up to separate. A paragraph mark in the field codes is field
// code too, so layout can remove or join such a paragraph (`field-instruction-paragraphs.ts`).
//
// This reader gives a conservative answer for a block that layout has not reached. It reads
// each block once per list and view. An unclosed field generates no field (§17.16.18).
// If a block boundary lies in field codes, the same cursor continues to the end of the
// innermost field in codes. All boundaries in those codes share the answer. A malformed
// field that has an end still counts.
//
// A marker in an unresolved view or a nest past the depth limit makes the rest of the
// flow uncertain. In that case the caller can use the layout itself.
//
// Layout scans every field character of the tree in every review view, also one inside w:ins
// or w:del (CT_RunTrackChange, §§17.13.5.18, 17.13.5.14). A view changes that sequence only
// when it leaves a whole paragraph out: one whose mark a tracked w:ins, w:del, w:moveFrom or
// w:moveTo (CT_TrackChange, §§17.13.5.20, 17.13.5.15, 17.13.5.21, 17.13.5.26) removes, with
// nothing visible left in it. Only such a paragraph can make later blocks unknown, and only
// when its own field characters change the state of the fields around it.
//
// With the surface's view, the reader settles such a paragraph from the block list that layout
// builds for that view (`storyBlocks` for the body, `containerFlow` for another container).
// A paragraph that the list keeps, alone or as a member of a merge, keeps its field characters.
// A paragraph that the list leaves out loses them. The list is read once per view and block list.

import type { OoxmlElement, OoxmlNode, OoxmlPart } from '@docx-editor.dev/core/store';
import { collectFlowBlocks } from '../store/package/content-control-walk.ts';
import { FIELD, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import { MAX_FIELD_NESTING, type FldCharType } from '../store/package/field-nodes.ts';
import { containerFlow, flowInputId, flowViewKey } from './container-flow.ts';
import { cacheProjection } from './bounded-projection-cache.ts';
import { flowContainerOf } from './field-code-marks.ts';
import { fieldMarkersOf } from './field-instruction-paragraphs.ts';
import { numberingFlowBlocks } from './hidden-paragraph-mark.ts';
import type { ParagraphPlacementView } from './paragraph-placement.ts';
import { paragraphMarkRevisionsOf } from './revision-projection.ts';
import { markRemovedInMode } from './revision-visibility.ts';
import { paragraphMergeGroupOf, storyBlocks } from './story-roots.ts';

/** The view that layout lays the document out in, for a reader that settles tracked marks. */
export interface FieldCodeView {
  /** The part that layout lays out. */
  readonly part: OoxmlPart;
  /** The view and style inputs, the same values that key layout's block-list caches. */
  readonly view: ParagraphPlacementView;
  /** Run `read` in the field-result mode that layout runs in. */
  inLayoutScope<T>(read: () => T): T;
}

/** Ids of the paragraphs a flow list keeps: each block, and each member of a merge. */
function keptIds(flow: readonly OoxmlElement[]): ReadonlySet<string> {
  const found = new Set<string>();
  const add = (block: OoxmlElement): void => {
    found.add(block.id);
    for (const member of paragraphMergeGroupOf(block)?.members ?? []) add(member);
  };
  // A paragraph that a hidden mark or field codes remove keeps its field characters, so read
  // the list with those paragraphs put back.
  for (const block of numberingFlowBlocks(flow)) add(block);
  return found;
}

function viewKeyOf(view: FieldCodeView | undefined): string {
  if (!view) return '';
  const { displayMode, authorFilter, styles, numberingIndex } = view.view;
  const mode = view.inLayoutScope(() => flowViewKey(displayMode, authorFilter));
  return `${flowInputId(view.part)}|${flowInputId(styles)}|${flowInputId(numberingIndex)}|${mode}`;
}

/**
 * Whether layout keeps `paragraph` of `container` (null for the body) in `view`. Only a
 * paragraph whose mark the view removes can be left out, so only such a paragraph reads the
 * block list.
 */
function viewKeeps(
  cursor: Cursor,
  view: FieldCodeView,
  container: OoxmlElement | null,
  paragraph: OoxmlElement
): boolean {
  const { displayMode, authorFilter } = view.view;
  if (!markRemovedInMode(paragraph, displayMode, authorFilter)) return true;
  // The cursor and its probe share one membership check per view.
  if (cursor.kept) return cursor.kept.has(paragraph.id);
  const flow = view.inLayoutScope(() =>
    container
      ? containerFlow(container.children, displayMode, authorFilter)
      : storyBlocks(
          view.part,
          displayMode,
          authorFilter,
          view.view.styles,
          view.view.numberingIndex
        )
  );
  cursor.kept = keptIds(flow);
  return cursor.kept.has(paragraph.id);
}

type Marker = FldCharType | 'uncertain';
const markersByParagraph = new WeakMap<OoxmlNode, readonly Marker[]>();

/** Whether the field characters, applied alone, leave the fields around them unchanged. */
function balanced(markers: readonly FldCharType[]): boolean {
  let depth = 0;
  for (const marker of markers) {
    if (marker === 'begin') depth += 1;
    else if (depth === 0) return false;
    else if (marker === 'end') depth -= 1;
  }
  return depth === 0;
}

/**
 * The paragraph's field characters in document order, text boxes left out. A paragraph that a
 * review view can leave out of the flow ends with 'uncertain', unless its field characters
 * are balanced: then the fields around it are the same with or without it.
 */
function markersOf(paragraph: OoxmlNode): readonly Marker[] {
  const cached = markersByParagraph.get(paragraph);
  if (cached) return cached;
  const fields = fieldMarkersOf(paragraph).filter(
    (marker): marker is FldCharType => marker !== 'text'
  );
  const markers: readonly Marker[] =
    fields.length > 0 && paragraphMarkRevisionsOf(paragraph).length > 0 && !balanced(fields)
      ? [...fields, 'uncertain']
      : fields;
  markersByParagraph.set(paragraph, markers);
  return markers;
}

/**
 * The field characters of `block` that its own flow reads, `null` when the flow skips them,
 * or 'unknown' when only the view can tell and no view settles it.
 */
function flowMarkersOf(
  block: OoxmlElement,
  keeps: Keeps
): readonly FldCharType[] | null | 'unknown' {
  // A field in a table cell belongs to the cell's own flow.
  if (block.kind !== 'paragraph' || !(paragraphContentFlags(block) & FIELD)) return null;
  const markers = markersOf(block);
  if (markers.at(-1) !== 'uncertain') return markers as readonly FldCharType[];
  const kept = keeps(block);
  if (kept === false) return null;
  if (kept === undefined) return 'unknown';
  return markers.slice(0, -1) as readonly FldCharType[];
}

/**
 * A reader that runs ahead of the cursor and counts open fields, only to find where they end.
 * The layout scan acts only on a field that has an end (`scanFieldInstructionParagraphs`): an
 * unclosed field generates no field (§17.16.18), so it removes and joins nothing.
 */
interface Field {
  inCodes: boolean;
  closed: boolean;
}

interface Cursor {
  /** Membership of the flow with tracked marks resolved, only when needed. */
  kept?: ReadonlySet<string>;
  /** The next block to read. */
  next: number;
  /** At most MAX_FIELD_NESTING entries, including fields already in their results. */
  readonly open: Field[];
  /** The first block whose start the reader cannot classify. */
  uncertainFrom: number;
  /** Innermost field in codes at the start of each affected block. */
  readonly tops: Map<number, Field>;
}

const cursors = new WeakMap<readonly OoxmlElement[], Map<string, Cursor>>();

/** Settles a paragraph that a view can leave out: kept, left out, or unknown. */
type Keeps = (paragraph: OoxmlElement) => boolean | undefined;

function advance(cursor: Cursor, blocks: readonly OoxmlElement[], keeps: Keeps): void {
  const block = blocks[cursor.next++]!;
  const markers = flowMarkersOf(block, keeps);
  if (markers === 'unknown') {
    cursor.uncertainFrom = cursor.next;
    return;
  }
  if (markers) {
    for (const marker of markers) {
      if (marker === 'begin') {
        if (cursor.open.length === MAX_FIELD_NESTING) {
          cursor.uncertainFrom = cursor.next;
          return;
        }
        cursor.open.push({ inCodes: true, closed: false });
      } else if (marker === 'separate') {
        const field = cursor.open.at(-1);
        if (field) field.inCodes = false;
      } else if (marker === 'end') {
        const field = cursor.open.pop();
        if (field) field.closed = true;
      }
    }
  }
  // An outer field in codes can still contain the result of an inner one.
  // Its end must follow the end of every field nested in those codes.
  for (let i = cursor.open.length - 1; i >= 0; i--) {
    const field = cursor.open[i]!;
    if (field.inCodes) {
      cursor.tops.set(cursor.next, field);
      break;
    }
  }
}

function cursorOf(blocks: readonly OoxmlElement[], key: string): Cursor {
  let byView = cursors.get(blocks);
  if (!byView) cursors.set(blocks, (byView = new Map()));
  let cursor = byView.get(key);
  if (!cursor) {
    cursor = { next: 0, open: [], uncertainFrom: Infinity, tops: new Map() };
    // A reviewer can toggle many combinations of authors on one part.
    cacheProjection(byView, key, cursor);
  }
  return cursor;
}

function reaches(
  blocks: readonly OoxmlElement[],
  index: number,
  view: FieldCodeView | undefined,
  container: OoxmlElement | null
): boolean {
  const cursor = cursorOf(blocks, viewKeyOf(view));
  const keeps: Keeps = view
    ? (paragraph) => viewKeeps(cursor, view, container, paragraph)
    : () => undefined;
  // The state after the block is the state at the start of the next one.
  while (cursor.next <= index && cursor.next < blocks.length && cursor.uncertainFrom === Infinity) {
    advance(cursor, blocks, keeps);
  }
  if (cursor.uncertainFrom <= index + 1) return true;
  const reachesStart = (at: number): boolean => {
    const field = cursor.tops.get(at);
    if (!field) return false;
    while (!field.closed && cursor.next < blocks.length && cursor.uncertainFrom === Infinity) {
      advance(cursor, blocks, keeps);
    }
    return field.closed || cursor.uncertainFrom !== Infinity;
  };
  return reachesStart(index) || (index + 1 < blocks.length && reachesStart(index + 1));
}

/**
 * Whether the start or the end of `blocks[index]`, a block of the body flow, can be inside
 * field codes. A false answer proves that layout neither removes nor joins the block for a
 * complex field. Each block list keeps one cursor per view, so a jump reads only the blocks
 * after the farthest earlier query. Without `view`, a paragraph that a view can leave out makes
 * every later block unknown.
 */
export function fieldCodesCanReach(
  blocks: readonly OoxmlElement[],
  index: number,
  view?: FieldCodeView
): boolean {
  return reaches(blocks, index, view, null);
}

interface NestedFlow {
  readonly blocks: readonly OoxmlElement[];
  readonly positions: ReadonlyMap<string, number>;
}
const flows = new WeakMap<OoxmlNode, NestedFlow>();

/**
 * The same answer for a paragraph that is not a block of the body flow, such as a paragraph in
 * a w:tc (CT_Tc, §17.4.65). Read only the blocks of its own flow container (`flowContainerOf`).
 * False for a paragraph outside `part`.
 */
export function nestedFieldCodesCanReach(
  part: OoxmlPart,
  paragraphId: string,
  view?: FieldCodeView
): boolean {
  const container = flowContainerOf(part, paragraphId);
  if (!container || container.kind === 'textValue') return false;
  let flow = flows.get(container);
  if (!flow) {
    // Record positions while flattening the cell. Repeated jumps can land
    // anywhere in the same flow, including inside a block control.
    const positions = new Map<string, number>();
    const blocks = collectFlowBlocks(container.children, 0, (block) => {
      positions.set(block.id, positions.size);
      return true;
    });
    flow = { blocks, positions };
    flows.set(container, flow);
  }
  const index = flow.positions.get(paragraphId);
  return index !== undefined && reaches(flow.blocks, index, view, container);
}
