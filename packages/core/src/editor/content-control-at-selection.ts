import { isContentControl } from '../store/package/content-control-walk.ts';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { contentControlRecordsInPart } from '../layout/content-control-boundary-layout.ts';
// The content control a selection is IN, for the chrome's active state.
//
// A caret answers with one point. A range that selects a prompt whole runs from the
// control's start to its end, and the head's point sits on the control's outer edge, just
// outside the fragment the hit test consults — so the control that was clearly just clicked
// read as "no control at the caret", its chrome went dark, and its button hid. The range's
// ends are probed a hair inside the selection instead, so a selected prompt keeps its control
// active. Its own module because the surface sits at its line cap.

import type { SemanticLayout, ContentControlBoundaryRecord } from '../layout/semantic-records.ts';
import type { SemanticSelection, SemanticPosition } from '../layout/semantic-interaction.ts';
import { caretAt, contentControlAtSemantic } from '../layout/semantic-interaction.ts';
import type { TextMeasurer } from '../layout/semantic-records.ts';

/** A quarter point inside the fragment edge: enough to be inside, too small to cross a glyph. */
const INSIDE = 0.25;

/**
 * Deleted text (`w:del`, ECMA-376 Part 1 §17.13.5.14) that the view hides has no width. A caret
 * at its far side then has the x of an inline control that touches it, outside the control's
 * range, and text typed there cannot go in that control. The model ranges of `part` answer then.
 */
export function contentControlAtSelection(
  layout: SemanticLayout,
  selection: SemanticSelection,
  measurer: TextMeasurer,
  part: OoxmlPart
): ContentControlBoundaryRecord | null {
  const found = contentControlAtPoint(layout, selection, measurer);
  const { anchor, head } = selection;
  const range = found?.range;
  if (!range || range.paragraphId !== head.paragraphId || anchor.paragraphId !== head.paragraphId)
    return found;
  // A caret can be at either edge. A range must hold a character of the control at one of its ends.
  const from = Math.min(anchor.offset, head.offset);
  const to = Math.max(anchor.offset, head.offset);
  const holds = (offset: number) => range.start <= offset && offset < range.end;
  const inside =
    from === to
      ? range.start <= from && from <= range.end
      : holds(head.offset) || holds(from) || holds(to - 1);
  if (inside) return found;
  const owner = contentControlInPartAtSelection(part, selection);
  return layout.contentControls?.find(({ id }) => id === owner?.id) ?? owner;
}

function contentControlAtPoint(
  layout: SemanticLayout,
  selection: SemanticSelection,
  measurer: TextMeasurer
): ContentControlBoundaryRecord | null {
  const probe = (position: SemanticPosition, shiftX: number) => {
    const caret = caretAt(layout, position, measurer);
    if (!caret) return null;
    return contentControlAtSemantic(layout, {
      x: caret.x + shiftX,
      y: caret.y + caret.height / 2,
      pageIndex: caret.pageIndex,
    });
  };
  const collapsed =
    selection.anchor.paragraphId === selection.head.paragraphId &&
    selection.anchor.offset === selection.head.offset;
  // A caret on a control's trailing edge is still IN the control: typing there
  // continues the field, and ArrowRight is what leaves it. The edge itself hit-tests outside,
  // and a hair to its left is not always the control: an automatic inter-script gap
  // (`w:autoSpaceDE`/`w:autoSpaceDN`) before the next text puts the caret past that gap. An
  // inline control's model range answers the edge without geometry. It is asked first: a
  // zero-width prompt that starts at the same edge hit-tests at the caret's own x.
  const ending = collapsed ? endingAt(layout, selection.head) : null;
  if (ending) return ending;
  const atHead = probe(selection.head, 0);
  if (atHead) return atHead;
  if (collapsed) return probe(selection.head, -INSIDE);
  const headFirst =
    selection.head.paragraphId === selection.anchor.paragraphId &&
    selection.head.offset < selection.anchor.offset;
  // The end of the range sits on the control's outer edge; step inward from both ends.
  return (
    probe(selection.head, headFirst ? INSIDE : -INSIDE) ??
    probe(selection.anchor, headFirst ? -INSIDE : INSIDE)
  );
}

/**
 * The innermost non-empty inline control whose content ends at `position`. A prompt is left
 * out: typing replaces a prompt rather than continuing it, so its edge does not claim the caret.
 */
function endingAt(
  layout: SemanticLayout,
  position: SemanticPosition
): ContentControlBoundaryRecord | null {
  let best: ContentControlBoundaryRecord | null = null;
  for (const control of layout.contentControls ?? []) {
    const range = control.range;
    if (!range || range.paragraphId !== position.paragraphId) continue;
    if (range.end !== position.offset || range.start === range.end || control.placeholder) continue;
    if (!best || control.nestingDepth > best.nestingDepth) best = control;
  }
  return best;
}

/**
 * The control a selection is in, for a header, a footer or a note. A caret's page position is
 * not enough there: a note has no boundary records in the layout, and a header's y falls in the
 * band of the body. So the model ranges answer. An inline control (`w:sdt`,
 * CT_SdtRun, ECMA-376 Part 1 §17.5.2.31) owns only its own span of the paragraph; text beside
 * it belongs to the control around the paragraph, or to none. The rules at an edge are those
 * of {@link contentControlAtSelection}.
 */
export function contentControlInPartAtSelection(
  part: OoxmlPart,
  { anchor, head }: SemanticSelection
): ContentControlBoundaryRecord | null {
  const records = contentControlRecordsInPart(
    part,
    new Set([head.paragraphId, anchor.paragraphId])
  );
  if (records.length === 0) return null;
  const deepest = (owns: (record: ContentControlBoundaryRecord) => boolean) =>
    records.reduce<ContentControlBoundaryRecord | null>(
      (best, record) =>
        owns(record) && (!best || record.nestingDepth >= best.nestingDepth) ? record : best,
      null
    );
  /** The innermost inline control that holds the character after `offset`. */
  const covering = (paragraphId: string, offset: number) =>
    deepest(
      ({ range }) =>
        range?.paragraphId === paragraphId && range.start <= offset && offset < range.end
    );
  const { paragraphId, offset } = head;
  const sameParagraph = anchor.paragraphId === paragraphId;
  const collapsed = sameParagraph && anchor.offset === offset;
  const headFirst = sameParagraph && offset < anchor.offset;
  const edge = (width: 'content' | 'empty') =>
    deepest(
      ({ range, placeholder }) =>
        range?.paragraphId === paragraphId &&
        range.end === offset &&
        (width === 'empty' ? range.start === offset : range.start < offset && !placeholder)
    );
  /** The innermost control around the whole paragraph. */
  const around = (id: string) => {
    const holders = new Set(
      contentControlRecordsInPart(part, new Set([id])).map((record) => record.id)
    );
    return deepest((record) => record.level !== 'inline' && holders.has(record.id));
  };
  if (collapsed) {
    return (
      edge('content') ??
      covering(paragraphId, offset) ??
      covering(paragraphId, offset - 1) ??
      edge('empty') ??
      around(paragraphId)
    );
  }
  if (sameParagraph) {
    return (
      covering(paragraphId, offset) ??
      (headFirst ? null : covering(paragraphId, offset - 1)) ??
      covering(paragraphId, headFirst ? anchor.offset - 1 : anchor.offset) ??
      around(paragraphId)
    );
  }
  // Across paragraphs a block control that holds the head wins over an inline control that only
  // touches the head, or that is at the anchor.
  return (
    covering(paragraphId, offset) ??
    around(paragraphId) ??
    covering(paragraphId, offset - 1) ??
    covering(anchor.paragraphId, anchor.offset) ??
    around(anchor.paragraphId)
  );
}

/** Cache body chrome reads by the layout and selection identities that determine them. */
export function memoizedContentControlSelection(
  layoutOf: () => SemanticLayout,
  selectionOf: () => SemanticSelection,
  resolve: () => ContentControlBoundaryRecord | null
): () => ContentControlBoundaryRecord | null {
  let previousLayout: SemanticLayout | undefined;
  let previousSelection: SemanticSelection | undefined;
  let result: ContentControlBoundaryRecord | null = null;
  return () => {
    const layout = layoutOf(),
      selection = selectionOf();
    if (layout !== previousLayout || selection !== previousSelection) {
      result = resolve();
      previousLayout = layout;
      previousSelection = selection;
    }
    return result;
  };
}

/** The retained caret is outside this prompt, but can remain inside an enclosing control. */
export function controlOutsidePrompt(
  part: OoxmlPart,
  promptId: string,
  layout: SemanticLayout
): ContentControlBoundaryRecord | null {
  for (let node = parentNodeOf(part, promptId); node; node = parentNodeOf(part, node.id)) {
    if (isContentControl(node)) {
      const id = node.id;
      return (
        layout.contentControls?.find((record) => record.id === id) ??
        contentControlRecordsInPart(part).find((record) => record.id === id) ??
        null
      );
    }
  }
  return null;
}
