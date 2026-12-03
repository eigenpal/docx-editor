// Block-level content controls that a deletion removes whole, although their content is locked.
//
// `contentLocked` (`ST_Lock`, ECMA-376 §17.18.49; `lock`, §17.5.2.23, `CT_Lock`) forbids an
// edit of the control's contents, but lets the control be deleted in its entirety. A
// block-level control (`sdt`, §17.5.2.29, `CT_SdtBlock`) holds whole paragraphs, so a range
// deletion holds it whole when it covers every paragraph in it. Such a control goes as one
// node: its paragraphs get no text deletion, which the lock refuses, and no join.
//
// The deletion planner (`surface-selection-ops.ts`) and the command gate
// (`content-lock-format-refusal.ts`) both ask this module, so `can` and `exec` agree.

import {
  contentControlLevelOf,
  contentControlPropertiesOf,
  contentControlsIn,
  lockForbidsEdit,
  lockForbidsRemoval,
  resolveContentControlLock,
} from '../store/package/content-control-nodes.ts';
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import { holdsStoryBlock } from '../store/package/ooxml-story-end-repair.ts';

function paragraphIdsUnder(node: OoxmlNode): string[] {
  const ids: string[] = [];
  const walk = (current: OoxmlNode): void => {
    if (current.kind === 'textValue') return;
    if (current.kind === 'paragraph') ids.push(current.id);
    for (const child of current.children) walk(child);
  };
  walk(node);
  return ids;
}

/** Whether every control inside `control`, itself included, may be removed. */
function removableWithNested(control: OoxmlNode): boolean {
  return contentControlsIn(control).every(
    (entry) => !lockForbidsRemoval(contentControlPropertiesOf(entry.node).lock)
  );
}

/**
 * The OUTERMOST block-level controls locked with `contentLocked` whose every selectable
 * paragraph is in `covered`, mapped to all the paragraphs they take with them.
 *
 * A control under a control that locks content is not listed: only the outer control can go.
 * A control that holds a control that cannot be removed (`sdtLocked`, `sdtContentLocked`) is
 * not listed either: the store refuses that removal, so the deletion stays refused whole.
 * `lockedBlocksFillingCells` names the listed controls that are all their table cell holds.
 */
export function lockedBlockControlsHeldWhole(
  part: OoxmlPart,
  covered: ReadonlySet<string>,
  knownIds: ReadonlySet<string>
): Map<string, readonly string[]> {
  const held = new Map<string, readonly string[]>();
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue' || node.kind === 'paragraph') return;
    if (node.kind === 'contentControl' && contentControlLevelOf(node) === 'block') {
      const lock = contentControlPropertiesOf(node).lock;
      if (lockForbidsEdit(resolveContentControlLock([lock]))) {
        if (lock !== 'contentLocked') return;
        const paragraphs = paragraphIdsUnder(node);
        // Judged on the paragraphs the reader can select, as a removable table is.
        const known = paragraphs.filter((id) => knownIds.has(id));
        if (known.length > 0 && known.every((id) => covered.has(id)) && removableWithNested(node)) {
          held.set(node.id, paragraphs);
        }
        return;
      }
    }
    for (const child of node.children) walk(child);
  };
  walk(part.root);
  return held;
}

/**
 * The controls of `held` that are, together, every block of their table cell.
 *
 * A cell holds at least one block-level element (`tc`, §17.4.65, CT_Tc), so removing them would
 * leave it with none. A deletion over such a cell removes each control as a wrapper and then
 * deletes its text as the cell's own text: the cell keeps an empty paragraph, as when the
 * deletion empties a cell of plain paragraphs, and the caret stays in the cell.
 */
export function lockedBlocksFillingCells(
  part: OoxmlPart,
  held: ReadonlyMap<string, readonly string[]>
): Set<string> {
  const filling = new Set<string>();
  for (const controlId of held.keys()) {
    const cell = parentNodeOf(part, controlId);
    if (!cell || cell.kind !== 'tableCell') continue;
    const others = cell.children.some((child) => !held.has(child.id) && holdsStoryBlock(child));
    if (!others) filling.add(controlId);
  }
  return filling;
}
