// The prompt an insertion that names its content control replaces.

import { contentControlsIn } from '../package/content-control-nodes.ts';
import { findNode, replaceChildren, type EditOptions } from '../package/ooxml-edit.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlParagraphNode,
  OoxmlPart,
} from '../package/ooxml-tree.ts';
import { withoutPlaceholderStyle } from './content-control-checkbox.ts';
import { isStruckControl } from './struck-control-owner.ts';
import { enclosingContentControls } from './tree-op-content-controls.ts';
import {
  contentControlPropertiesOf,
  hasPlaceholderFlag,
  holdsMoreThanPrompt,
  isShowingPlaceholder,
} from './tree-op-nodes.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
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
  if (!isShowingPlaceholder(control)) return null;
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
 * not have it. An outer control can keep the flag around a nested value (`isShowingPlaceholder`).
 * When that control gets content of its own, the flag goes, so a later insertion does not replace
 * this content.
 */
export function withoutPlaceholderFlag(
  part: OoxmlPart,
  control: OoxmlNode,
  paragraphId: string,
  options?: EditOptions
): { readonly part: OoxmlPart; readonly paragraph: OoxmlParagraphNode } | null {
  const unflagged = withoutFlag(part, control, options);
  const edited = unflagged && withoutPromptStyle(unflagged, paragraphId, options);
  const paragraph = edited && findNode(edited, paragraphId);
  return paragraph?.kind === 'paragraph' ? { part: edited!, paragraph } : null;
}

/**
 * The part without the prompt's character style on the live runs of the paragraph. Text typed
 * there takes the style of its neighbour, and a rejection would then read it as the prompt.
 */
function withoutPromptStyle(
  part: OoxmlPart,
  paragraphId: string,
  options?: EditOptions
): OoxmlPart {
  const paragraph = findNode(part, paragraphId);
  if (paragraph?.kind !== 'paragraph') return part;
  return paragraph.children.reduce<OoxmlPart>(
    (current, child) =>
      child.kind === 'run' ? withoutRunPromptStyle(current, child, options) : current,
    part
  );
}

/** The part without the prompt's character style on `run`. */
export function withoutRunPromptStyle(
  part: OoxmlPart,
  run: OoxmlElement,
  options?: EditOptions
): OoxmlPart {
  const all: readonly OoxmlNode[] = run.children;
  const properties = all.find((child) => child.kind === 'runProperties');
  const kept = withoutPlaceholderStyle(properties);
  if (!properties || kept === properties) return part;
  const children = all.flatMap((child) => (child === properties ? (kept ? [kept] : []) : [child]));
  const edited = replaceChildren(part, run.id, children, options);
  return edited.ok ? edited.part : part;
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
 * holds more than a prompt (`holdsMoreThanPrompt`). `op` can remove the nested control that is the
 * reason for this. The outer control would then show a prompt again, and the next insertion would
 * replace user content. Operations that cannot do so return the part as it is.
 */
export function withoutStaleFlags(
  part: OoxmlPart,
  op: TreeDocOp,
  options?: EditOptions
): OoxmlPart {
  return controlsAroundEdit(part, op)
    .filter((control) => hasPlaceholderFlag(control) && holdsMoreThanPrompt(control))
    .reduce((next, { id }) => withoutFlag(next, findNode(next, id)!, options) ?? next, part);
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
