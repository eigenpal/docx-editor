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
 * Whether removing `control` leaves `parent` a table cell with no block. A cell holds at least
 * one block-level element (`tc`, §17.4.65, `CT_Tc`), so such a control stays.
 */
function emptiesCell(parent: OoxmlNode | null, control: OoxmlNode): boolean {
  if (!parent || parent.kind !== 'tableCell') return false;
  return !parent.children.some((child) => child.id !== control.id && holdsStoryBlock(child));
}

/**
 * The OUTERMOST block-level controls locked with `contentLocked` whose every selectable
 * paragraph is in `covered`, mapped to all the paragraphs they take with them.
 *
 * A control under a control that locks content is not listed: only the outer control can go.
 * A control that holds a control that cannot be removed (`sdtLocked`, `sdtContentLocked`) is
 * not listed either: the store refuses that removal, so the deletion stays refused whole. Nor
 * is the only block of a table cell, which the cell cannot lose.
 */
export function lockedBlockControlsHeldWhole(
  part: OoxmlPart,
  covered: ReadonlySet<string>,
  knownIds: ReadonlySet<string>
): Map<string, readonly string[]> {
  const held = new Map<string, readonly string[]>();
  const walk = (node: OoxmlNode, parent: OoxmlNode | null): void => {
    if (node.kind === 'textValue' || node.kind === 'paragraph') return;
    if (node.kind === 'contentControl' && contentControlLevelOf(node) === 'block') {
      const lock = contentControlPropertiesOf(node).lock;
      if (lockForbidsEdit(resolveContentControlLock([lock]))) {
        if (lock !== 'contentLocked') return;
        const paragraphs = paragraphIdsUnder(node);
        // Judged on the paragraphs the reader can select, as a removable table is.
        const known = paragraphs.filter((id) => knownIds.has(id));
        if (
          known.length > 0 &&
          known.every((id) => covered.has(id)) &&
          removableWithNested(node) &&
          !emptiesCell(parent, node)
        ) {
          held.set(node.id, paragraphs);
        }
        return;
      }
    }
    for (const child of node.children) walk(child, node);
  };
  walk(part.root, null);
  return held;
}
