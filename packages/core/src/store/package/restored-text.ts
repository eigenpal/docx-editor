// Text elements that an undo or redo put back.
//
// A `PAGEREF` field (ECMA-376 Part 1, §17.16.5.45) stores its result between the `separate`
// and `end` `w:fldChar` (`CT_FldChar`, §17.16.18), as `w:t` text (`CT_Text`, §17.3.3.31). An
// undo of a field update puts the earlier result back, and the field then shows that stored
// result, as it does on open. Layout asks this registry whether the result text of a field
// is text that an undo or redo put back (`layout/field-pageref-calibration.ts`).
//
// The registry holds node objects weakly. Each editor holds its own tree objects, so a mark
// never reaches another editor. A later undo or redo puts back other objects, so each one is a
// new mark. Nothing here is serialized: the saved package does not change.

import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';

/** Each marked text element, with a serial number that names its history step. */
const restored = new WeakMap<object, number>();
let serials = 0;

function mark(node: object): void {
  if (!restored.has(node)) restored.set(node, (serials += 1));
}

/** Record that an undo or redo put back the text element `node`. @internal */
export function noteRestoredText(node: OoxmlElement): void {
  if (node.kind === 'text') mark(node);
}

/** True when an undo or redo put back the text element `node`. */
export function isRestoredText(node: object): boolean {
  return restored.has(node);
}

/**
 * The serial number of a marked text element, or undefined. Layout caches key on it, so a
 * result that a later step put back never reuses the layout of an earlier one.
 */
export function restoredTextSerial(node: object): number | undefined {
  return restored.get(node);
}

/** Text elements walked at most per restored subtree: a bound on file-derived input. */
const MAX_RESTORED_TEXT_WALK = 100_000;

/**
 * Mark the text elements of `after` that `before` does not hold, as an undo or redo that
 * replaces `before` with `after` puts them back. Subtrees that both trees share by identity are
 * skipped, so the walk visits only what the history step changed.
 */
export function noteRestoredTextBetween(before: OoxmlNode, after: OoxmlNode): void {
  let budget = MAX_RESTORED_TEXT_WALK;
  const markAll = (node: OoxmlNode): void => {
    if (budget-- <= 0) return;
    if (node.kind === 'textValue') return;
    if (node.kind === 'text') {
      mark(node);
      return;
    }
    for (const child of node.children) markAll(child);
  };
  const walk = (left: OoxmlNode, right: OoxmlNode): void => {
    if (left === right || budget-- <= 0) return;
    if (right.kind === 'textValue') return;
    if (right.kind === 'text') {
      mark(right);
      return;
    }
    if (left.kind === 'textValue' || left.kind === 'text') {
      markAll(right);
      return;
    }
    // Restoring properties often keeps w:t (CT_Text, §17.3.3.31)
    // at its original index. Build the id map only where a child moved.
    let byId: Map<string, OoxmlNode> | undefined;
    for (let index = 0; index < right.children.length; index += 1) {
      const child = right.children[index]!;
      const prior = left.children[index];
      if (prior?.id === child.id) {
        walk(prior, child);
        continue;
      }
      if (!byId) {
        byId = new Map();
        for (const entry of left.children) byId.set(entry.id, entry);
      }
      const counterpart = byId.get(child.id);
      if (counterpart) walk(counterpart, child);
      else markAll(child);
    }
  };
  walk(before, after);
}
