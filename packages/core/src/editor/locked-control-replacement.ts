// Content-locked controls that typing or paste takes whole.
//
// `contentLocked` (`ST_Lock`, ECMA-376 Part 1 §17.18.49; `lock`, §17.5.2.23, `CT_Lock`) forbids
// an edit of a control's contents, but lets the control be deleted in its entirety. A
// replacement whose range holds the whole content of such a control removes the control and puts
// the new content where the control was: the plan unwraps the control first and then replaces
// the range as plain text. An unlocked control around it stays, and a replacement over part of
// a locked control stays refused. Block-level controls (`sdt`, §17.5.2.29, `CT_SdtBlock`) and
// inline-level controls (`sdt`, §17.5.2.31, `CT_SdtRun`) follow the same rule.
//
// The deletion planner (`surface-selection-ops.ts`) asks this module for the controls to unwrap,
// and the command gate (`content-lock-format-refusal.ts`) lets the same selections through, so
// `can` and `exec` agree.

import type { SemanticPosition } from '@docx-editor.dev/core/layout';
import {
  contentControlLevelOf,
  contentControlPropertiesOf,
  contentControlsIn,
  lockForbidsEdit,
  resolveContentControlLock,
} from '../store/package/content-control-nodes.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlParagraphNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import {
  enclosingContentControls,
  removeControlNode,
} from '../store/store/tree-op-content-controls.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { indexPositions, paragraphIndexIn } from '../layout/document-order.ts';
import { lockedBlockControlsHeldWhole } from './locked-block-control-removal.ts';

/**
 * The OUTERMOST inline `contentLocked` controls in `paragraph` whose whole content lies in
 * `[start, end)`. A control under a control that locks content is not listed: that outer lock
 * refuses the replacement.
 */
function inlineControlsHeld(
  part: OoxmlPart,
  paragraph: OoxmlParagraphNode,
  start: number,
  end: number
): string[] {
  const inside = contentControlsIn(paragraph);
  if (inside.length === 0) return [];
  const offsets = paragraphOffsetIndex(paragraph);
  const held: string[] = [];
  for (const entry of inside) {
    if (contentControlLevelOf(entry.node) !== 'inline') continue;
    if (contentControlPropertiesOf(entry.node).lock !== 'contentLocked') continue;
    const span = offsets.spanOf(entry.node);
    if (!span || span.end <= span.start || span.start < start || span.end > end) continue;
    const ancestors = enclosingContentControls(part, entry.node.id).filter(
      (control) => control.id !== entry.node.id
    );
    const inherited = resolveContentControlLock(
      ancestors.map((control) => contentControlPropertiesOf(control).lock)
    );
    if (!lockForbidsEdit(inherited)) held.push(entry.node.id);
  }
  return held;
}

/**
 * The `contentLocked` controls, inline and block, whose whole content a replacement of the
 * document-ordered range `[from, to)` holds. A block control counts when the range holds all
 * the text of each of its paragraphs. Empty for a collapsed range.
 */
export function lockedControlsReplacedWhole(
  part: OoxmlPart,
  from: SemanticPosition,
  to: SemanticPosition,
  order: readonly string[],
  textOf: (paragraphId: string) => string
): string[] {
  const first = paragraphIndexIn(order, from.paragraphId);
  const last = paragraphIndexIn(order, to.paragraphId);
  if (first === -1 || last < first) return [];
  if (first === last && from.offset >= to.offset) return [];
  const held: string[] = [];
  const covered = new Set<string>();
  for (let index = first; index <= last; index += 1) {
    const id = order[index]!;
    const length = textOf(id).length;
    const start = index === first ? from.offset : 0;
    const end = index === last ? to.offset : length;
    if (start === 0 && end >= length) covered.add(id);
    const paragraph = findNode(part, id);
    if (paragraph?.kind === 'paragraph')
      held.push(...inlineControlsHeld(part, paragraph, start, end));
  }
  // A whole block w:sdt (CT_SdtBlock, ECMA-376 Part 1 §17.5.2.29) must
  // cover at least one known paragraph. Inline controls were checked above.
  if (covered.size > 0)
    held.push(...lockedBlockControlsHeldWhole(part, covered, indexPositions(order)).keys());
  return held;
}

/**
 * `part` with the controls `controlIds` unwrapped, their content kept in place, or null when
 * one cannot be unwrapped. A private copy for planning: the plan applies the same unwraps as
 * `removeContentControl` ops, which the store checks against every lock.
 */
export function partWithControlsUnwrapped(
  part: OoxmlPart,
  controlIds: readonly string[]
): OoxmlPart | null {
  let current = part;
  for (const controlId of controlIds) {
    const control: OoxmlNode | null = findNode(current, controlId);
    if (!control || control.kind !== 'contentControl') return null;
    const result = removeControlNode(current, control, true);
    if (!result.ok) return null;
    current = result.part;
  }
  return current;
}
