// The prompt an insertion that names its content control replaces.

import { contentControlsIn } from '../package/content-control-nodes.ts';
import { findNode, replaceChildren, type EditOptions } from '../package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlParagraphNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { isStruckControl } from './struck-control-owner.ts';
import { enclosingContentControls } from './tree-op-content-controls.ts';
import {
  contentControlPropertiesOf,
  hasPlaceholderFlag,
  holdsNestedValue,
  showsPlaceholderIn,
} from './tree-op-nodes.ts';
import { isLastPromptBesideValue } from './placeholder-values.ts';
import { paragraphLength, paragraphOffsetIndex } from './tree-op-segments.ts';
import type { TreeDocOp } from './tree-op-types.ts';

/**
 * The prompt an insertion that NAMES its control replaces: that control when it shows its
 * placeholder (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39), and otherwise none. A named
 * owner never lets the insertion replace a different prompt. Adjacent prompts share offsets,
 * so an offset alone would pick the neighbor at a shared edge.
 */
export function namedPlaceholderControl(
  part: OoxmlPart,
  paragraphId: string,
  controlId: string
): { readonly control: OoxmlNode; readonly offset: number } | null {
  const control = findNode(part, controlId);
  if (!control || control.kind !== 'contentControl') return null;
  if (!showsPlaceholderIn(control, paragraphId, part)) return null;
  if (isStruckControl(part, control.id)) return null;
  // A block or cell control around the paragraph takes the insert at the paragraph start.
  if (enclosingContentControls(part, paragraphId).some((entry) => entry.id === control.id))
    return { control, offset: 0 };
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return null;
  const span = paragraphOffsetIndex(paragraph).spanOf(control);
  return span ? { control, offset: span.start } : null;
}

/**
 * The part and the paragraph without `w:showingPlcHdr` on `control`, or null when the control does
 * not have it. An outer control can keep the flag around a value (`isShowingPlaceholder`).
 * When that control gets content of its own, the flag goes, so a later insertion does not replace
 * this content.
 */
export function withoutPlaceholderFlag(
  part: OoxmlPart,
  control: OoxmlNode,
  paragraphId: string,
  options?: EditOptions
): { readonly part: OoxmlPart; readonly paragraph: OoxmlParagraphNode } | null {
  const edited = withoutFlag(part, control, options);
  const paragraph = edited && findNode(edited, paragraphId);
  return paragraph?.kind === 'paragraph' ? { part: edited!, paragraph } : null;
}

function withoutFlag(part: OoxmlPart, control: OoxmlNode, options?: EditOptions): OoxmlPart | null {
  const properties = contentControlPropertiesOf(control);
  if (!properties || !hasPlaceholderFlag(control)) return null;
  const children = properties.children.filter(
    (child) => child.kind === 'textValue' || child.localName !== 'showingPlcHdr'
  );
  const edited = replaceChildren(part, properties.id, children, options);
  return edited.ok ? edited.part : null;
}

/**
 * The part without `w:showingPlcHdr` on each control around the place of `op` that has the flag and
 * holds more than its prompt. `op` can remove the nested control (`holdsNestedValue`) or the prompt
 * paragraph (`isLastPromptBesideValue`) that is the reason for this. The control would then show its
 * value as a prompt, and the next insertion would replace user content. Operations that cannot do
 * so return the part as it is.
 */
export function withoutStaleFlags(
  part: OoxmlPart,
  op: TreeDocOp,
  options?: EditOptions
): OoxmlPart {
  return controlsAroundEdit(part, op)
    .filter(
      (control) =>
        hasPlaceholderFlag(control) &&
        (holdsNestedValue(control) || removesLastPrompt(part, op, control))
    )
    .reduce((next, { id }) => withoutFlag(next, findNode(next, id)!, options) ?? next, part);
}

/** Whether `op` removes all the text of the one paragraph that shows the prompt beside a value. */
function removesLastPrompt(part: OoxmlPart, op: TreeDocOp, control: OoxmlNode): boolean {
  if (op.op === 'deleteBlock') return isLastPromptBesideValue(control, op.blockId, part);
  if (op.op !== 'deleteText' || op.revision || op.start > 0) return false;
  const paragraph = findNode(part, op.paragraphId);
  return (
    paragraph?.kind === 'paragraph' &&
    op.end >= paragraphLength(paragraph) &&
    isLastPromptBesideValue(control, paragraph.id, part)
  );
}

/** The controls that stay around content that `op` removes, or around a picture or a fragment. */
function controlsAroundEdit(part: OoxmlPart, op: TreeDocOp): readonly OoxmlNode[] {
  switch (op.op) {
    case 'removeContentControl':
      return enclosingContentControls(part, op.controlId).filter(({ id }) => id !== op.controlId);
    case 'deleteBlock':
      return enclosingContentControls(part, op.blockId).filter(({ id }) => id !== op.blockId);
    case 'deleteText':
      return controlsOver(part, op.paragraphId, op.start, op.end);
    case 'insertDrawing':
    case 'insertFragment':
      return controlsOver(part, op.paragraphId, op.offset, op.offset);
    default:
      return [];
  }
}

/** The controls around the paragraph, and each control in it that `[start, end]` goes into. */
function controlsOver(
  part: OoxmlPart,
  paragraphId: string,
  start: number,
  end: number
): readonly OoxmlNode[] {
  const paragraph = findNode(part, paragraphId);
  if (paragraph?.kind !== 'paragraph') return [];
  const offsets = paragraphOffsetIndex(paragraph);
  const inline = contentControlsIn(paragraph)
    .map(({ node }) => node)
    .filter((node) => {
      const span = offsets.spanOf(node);
      return !!span && span.start < end && span.end > start;
    });
  return [...enclosingContentControls(part, paragraphId), ...inline];
}
