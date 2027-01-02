// The content control that a picture, a chart, or pasted content goes into, when the same edit
// emptied that control.

import { contentControlPropertiesOf, contentControlsIn } from '../package/content-control-nodes.ts';
import { carryIndexToHistoryRoot, findNode } from '../package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { isStruckControl } from './struck-control-owner.ts';
import { enclosingContentControls } from './tree-op-content-controls.ts';
import {
  contentControlValueTypeOf,
  isBoundContentControl,
  isShowingPlaceholder,
  showsPlaceholderIn,
  refusesTypedContent,
} from './tree-op-nodes.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';

/**
 * The control at `offset` that shows its prompt (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39)
 * in `after` and held a value in `before`. The deletion between the two emptied it, so content
 * that replaces the deleted range is its new value, as typed text is. Beside the control, the
 * content would leave a prompt that the next typed letter fills.
 *
 * A control around the whole paragraph has no place beside it, so it takes the content also when
 * it showed its prompt before. That includes a drop-down list and a picture control, which take
 * typed text there too. Undefined when there is no such control, or when the content cannot enter
 * it. The innermost control wins.
 */
export function emptiedControlAt(
  before: OoxmlPart,
  after: OoxmlPart,
  paragraphId: string,
  offset: number
): string | undefined {
  const paragraph = findNode(after, paragraphId);
  if (paragraph?.kind !== 'paragraph') return undefined;
  const around = enclosingContentControls(after, paragraphId).filter((node) =>
    showsFreePrompt(after, node, paragraphId)
  );
  const offsets = paragraphOffsetIndex(paragraph);
  const within = contentControlsIn(paragraph)
    .map(({ node }) => node)
    .filter((node) => offsets.spanOf(node)?.start === offset)
    .filter((node) => showsFreePrompt(after, node, paragraphId) && !refusesTypedContent(node));
  if (within.length === 0 || before.root === after.root) return around.at(-1)?.id;
  const held = within.filter(({ id }) => {
    const earlier = findNode(before, id);
    return earlier !== null && !isShowingPlaceholder(earlier, before);
  });
  // The lookup above moved the index to the earlier part. The edit goes on from the later one.
  carryIndexToHistoryRoot(before.root, after.root);
  return (held.at(-1) ?? around.at(-1))?.id;
}

/** Whether `control` shows a prompt in the paragraph that new content can replace. */
const showsFreePrompt = (part: OoxmlPart, control: OoxmlNode, paragraphId: string): boolean =>
  showsPlaceholderIn(control, paragraphId, part) &&
  !isBoundContentControl(control) &&
  !isStruckControl(part, control.id);

/** Whether `control`, or a control around it, has locked content (`w:lock`, §17.5.2.23). */
const isContentLocked = (part: OoxmlPart, control: OoxmlNode): boolean =>
  enclosingContentControls(part, control.id).some((node) =>
    ['contentLocked', 'sdtContentLocked'].includes(contentControlPropertiesOf(node).lock)
  );

/** Where one drawing goes: in a control, or on a side of the content at the offset. */
export interface DrawingPlacement {
  readonly offset: number;
  readonly inside?: string;
  readonly bias?: 'left' | 'right';
}

/**
 * Where a picture or a chart goes at `offset` of `after`. The control that the same edit emptied
 * takes it ({@link emptiedControlAt}). A caret at the start of an inline prompt or inside it also
 * gives the drawing to that control, as it gives typed text. A drop-down list holds no drawing
 * (`w:dropDownList`, ECMA-376 Part 1, §17.5.2.15), so the drawing goes before the list. A `bias`
 * says that the caret is outside the control.
 */
export function drawingPlacementAt(
  before: OoxmlPart,
  after: OoxmlPart,
  paragraphId: string,
  offset: number,
  bias?: 'left' | 'right'
): DrawingPlacement {
  const emptied = emptiedControlAt(before, after, paragraphId, offset);
  if (emptied) return { offset, inside: emptied };
  const beside = { offset, ...(bias ? { bias } : {}) };
  const paragraph = findNode(after, paragraphId);
  if (bias || before.root !== after.root || paragraph?.kind !== 'paragraph') return beside;
  const offsets = paragraphOffsetIndex(paragraph);
  const prompt = contentControlsIn(paragraph)
    .map((control) => ({ node: control.node, span: offsets.spanOf(control.node) }))
    .filter(({ span }) => span && span.start <= offset && offset < span.end)
    .filter(({ node }) => showsFreePrompt(after, node, paragraphId))
    .at(-1);
  if (!prompt) return beside;
  // At the start of locked content, the drawing goes before the control.
  if (prompt.span!.start === offset && isContentLocked(after, prompt.node)) return beside;
  const type = contentControlValueTypeOf(prompt.node);
  if (type !== 'dropdown' && type !== 'checkbox') return { offset, inside: prompt.node.id };
  return { offset: prompt.span!.start };
}
