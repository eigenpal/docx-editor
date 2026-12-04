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
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import { holdsStoryBlockWithout } from '../store/package/ooxml-story-end-repair.ts';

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
 * `lockedBlocksUnwrappedFirst` names the listed controls that are all their container holds.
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

/** Whether `node` is a block wrapper a control can sit in: a control, or a custom XML element. */
const isBlockWrapper = (node: OoxmlElement): boolean =>
  node.kind === 'contentControl' || node.localName === 'customXml';

/** The child elements of `node`, or none for a node that holds no elements. */
const childrenOf = (node: OoxmlElement): readonly OoxmlNode[] =>
  'children' in node ? node.children : [];

/**
 * The element that holds `controlId` as one of its blocks: a table cell, a block wrapper (a
 * control's content belongs to the control), or another story container.
 */
function containerOf(part: OoxmlPart, controlId: string): OoxmlElement | null {
  const parent = parentNodeOf(part, controlId);
  return parent?.localName === 'sdtContent' ? parentNodeOf(part, parent.id) : parent;
}

/** The blocks a container holds: a control's content, or the element's own children. */
function blocksOf(container: OoxmlElement): readonly OoxmlNode[] {
  if (container.kind !== 'contentControl') return childrenOf(container);
  const content = childrenOf(container).find(
    (child) => child.kind !== 'textValue' && child.localName === 'sdtContent'
  );
  return content && content.kind !== 'textValue' ? childrenOf(content) : [];
}

/**
 * The controls of `held` that a deletion unwraps first, then deletes their text as their
 * container's own text, so the container keeps an empty paragraph.
 *
 * - A table cell holds at least one block-level element (`tc`, §17.4.65, CT_Tc). Controls that
 *   are, together, every block of their cell would leave it with none.
 * - An unlocked block wrapper (a control, `sdt` §17.5.2.29, or a custom XML element) that holds
 *   only such controls would be left empty, with no paragraph to show or reach. Unwrapped first,
 *   the covered wrapper is then unwrapped too, as any covered control is, and a plain empty
 *   paragraph stays in its place, in the body or in a cell.
 *
 * Elsewhere (beside other blocks of a body, header, or note) a held control goes as one node.
 */
export function lockedBlocksUnwrappedFirst(
  part: OoxmlPart,
  held: ReadonlyMap<string, readonly string[]>
): Set<string> {
  const first = new Set<string>();
  const removed = new Set(held.keys());
  for (const controlId of held.keys()) {
    const container = containerOf(part, controlId);
    if (!container || (container.kind !== 'tableCell' && !isBlockWrapper(container))) continue;
    const others = blocksOf(container).some((child) => holdsStoryBlockWithout(child, removed));
    if (!others) first.add(controlId);
  }
  return first;
}
