// The prompt an insertion that names its content control replaces.

import { contentControlPropertiesOf } from '../package/content-control-nodes.ts';
import { findNode } from '../package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { isStruckControl } from './struck-control-owner.ts';
import { enclosingContentControls } from './tree-op-content-controls.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';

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
  if (!contentControlPropertiesOf(control).showingPlaceholder) return null;
  if (isStruckControl(part, control.id)) return null;
  // A block or cell control around the paragraph takes the insert at the paragraph start.
  if (enclosingContentControls(part, paragraphId).some((entry) => entry.id === control.id))
    return { control, offset: 0 };
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return null;
  const span = paragraphOffsetIndex(paragraph).spanOf(control);
  return span ? { control, offset: span.start } : null;
}
