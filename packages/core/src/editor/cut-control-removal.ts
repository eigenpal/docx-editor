// Cut of all of a content control's content takes the control too.
//
// A content control (`sdt`: block `CT_SdtBlock`, ECMA-376 Part 1 §17.5.2.29; inline `CT_SdtRun`,
// §17.5.2.31) holds its content in `sdtContent` (§17.5.2.34, §17.5.2.36). Backspace and Delete
// over all of that content keep the control, emptied, ready to type into. Cut of the same
// selection removes the control: the cut content is the control's content, and the place it is
// cut from keeps no empty control. A block control leaves one empty paragraph in its place; an
// inline control leaves nothing.
//
// Only a control whose lock (`lock`, §17.5.2.23, `ST_Lock` §17.18.49) allows both edits and
// removal goes this way, and only when no data binding (`dataBinding`, §17.5.2.6) fills it. A
// `sdtLocked` control cannot be removed, so Cut keeps it emptied, as Delete does. A locked
// content selection follows the locked-control deletion rule.

import {
  contentControlLevelOf,
  contentControlPropertiesOf,
  type ContentControlKind,
} from '../store/package/content-control-nodes.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlParagraphNode,
  OoxmlPart,
} from '../store/package/ooxml-tree.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';
import { treeLockRefusal } from './content-control-locks.ts';
import { partOfNodeId } from './surface-scope.ts';

interface RangeEnd {
  readonly paragraphId: string;
  readonly offset: number;
}

/** Controls that hold text a user cuts. A checkbox or a picture already goes whole. */
const TEXT_CONTROLS: ReadonlySet<ContentControlKind> = new Set([
  'richText',
  'plainText',
  'untyped',
]);

function paragraphsUnder(node: OoxmlNode, out: OoxmlNode[] = []): OoxmlNode[] {
  if (node.kind === 'textValue') return out;
  if (node.kind === 'paragraph') {
    out.push(node);
    return out;
  }
  for (const child of node.children) paragraphsUnder(child, out);
  return out;
}

function removable(control: OoxmlNode, locked: boolean): boolean {
  if (locked) return false;
  const properties = contentControlPropertiesOf(control);
  return (
    properties.lock === 'unlocked' &&
    properties.dataBinding === undefined &&
    TEXT_CONTROLS.has(properties.type)
  );
}

/**
 * The ops that remove each control whose content the ordered range `from`..`to` in `session`
 * covers exactly, to run after the ops that delete the range. Empty when no such control can be removed.
 *
 * `textLength` is the selectable length of a paragraph. A control inside a control whose content
 * is locked is never removed here.
 */
export function cutControlRemovalOps(
  session: Parameters<typeof partOfNodeId>[0],
  { from, to }: { readonly from: RangeEnd; readonly to: RangeEnd },
  textLength: (paragraphId: string) => number
): TreeDocOp[] {
  if (from.paragraphId === to.paragraphId && from.offset >= to.offset) return [];
  // The range's own story: a header, a footer, or a note holds controls too.
  const part: OoxmlPart = partOfNodeId(session, from.paragraphId) ?? session.part();
  const ops: TreeDocOp[] = [];
  const walk = (node: OoxmlNode, paragraph: OoxmlParagraphNode | null, locked: boolean): void => {
    if (node.kind === 'textValue') return;
    const holder = node.kind === 'paragraph' ? node : paragraph;
    let lockedBelow = locked;
    if (node.kind === 'contentControl') {
      const level = contentControlLevelOf(node);
      if (level === 'block') {
        const paragraphs = paragraphsUnder(node);
        const first = paragraphs[0];
        const last = paragraphs[paragraphs.length - 1];
        if (
          first &&
          last &&
          from.paragraphId === first.id &&
          from.offset === 0 &&
          to.paragraphId === last.id &&
          to.offset === textLength(last.id) &&
          removable(node, locked)
        ) {
          // The emptied control holds one paragraph, which stays in its place.
          ops.push({ op: 'removeContentControl', controlId: node.id, keepContent: true });
        }
      } else if (level === 'inline' && holder) {
        const span = paragraphOffsetIndex(holder).spanOf(node);
        if (
          span &&
          from.paragraphId === holder.id &&
          to.paragraphId === holder.id &&
          from.offset === span.start &&
          to.offset === span.end &&
          removable(node, locked)
        ) {
          // The emptied control can show its prompt, which goes with it.
          ops.push({ op: 'removeContentControl', controlId: node.id, keepContent: false });
        }
      }
      const lock = contentControlPropertiesOf(node).lock;
      lockedBelow = locked || lock === 'contentLocked' || lock === 'sdtContentLocked';
    }
    for (const child of node.children) walk(child, holder, lockedBelow);
  };
  walk(part.root, null, false);
  // Inner controls first: removing an outer one first would leave an inner id unresolved.
  return ops.reverse();
}

/** A deleting plan that takes a locked control whole keeps the enclosing control. */
export function deletesLockedControl(
  ops: readonly TreeDocOp[],
  find: (id: string) => OoxmlElement | null
): boolean {
  return ops.some((op) => {
    if (op.op !== 'removeContentControl') return false;
    const control = find(op.controlId);
    return control !== null && treeLockRefusal(control, 'edit') !== null;
  });
}
