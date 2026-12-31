// Keep the two copies of a picture in `mc:AlternateContent` the same picture.
//
// `mc:Choice` and `mc:Fallback` (ECMA-376 Part 3, 7.6 and 7.7) hold representations of the same
// content, and an application shows one of them. When both hold the same picture in a `w:drawing`
// (CT_Drawing, ECMA-376 Part 1, 17.3.3.9), an edit of the picture that the page shows goes to the
// copy too. Otherwise an application that shows `mc:Fallback` shows the picture before the edit.
// A delete removes the whole `mc:AlternateContent`, because no representation may stay.
//
// Both copies hold the same picture when they have the same crop, turn, and flips. The image is not
// compared: the copy can store it in another format. These copies keep what they had:
// - a copy with another crop, turn, or flip, or with a lock that refuses the edit;
// - a copy that is not alone in `mc:Fallback`, or that is in a further `mc:AlternateContent`;
// - a VML copy (`w:pict`), and a copy in an `mc:Choice` that the page does not show;
// - the link of a copy, when the edit sets a new address.
//
// A shape has its own rule for a VML copy (`shape-resize.ts`), and so does a chart
// (`tree-op-chart-drawing.ts`).

import { selectedRunLevelMcBranch } from '../package/drawing-projection.ts';
import {
  isElement,
  isMcAlternateContent,
  isMcChoice,
  isMcFallback,
} from '../package/drawing-projection-walk.ts';
import { outerNamespaceScope } from '../package/omml-align-ids.ts';
import { findNode, parentNodeOf } from '../package/ooxml-edit.ts';
import {
  WML_NAMESPACE_URI,
  WP_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { onlyFallbackElement, samePictureView } from './drawing-picture-edit.ts';
import type { DrawingTreeDocOp, TreeOpResult } from './tree-op-types.ts';

/** The edits that change how a picture looks or what it says. A lock is not one of them. */
const COPIED_EDITS: ReadonlySet<string> = new Set([
  'replaceDrawingResource',
  'cropDrawing',
  'resizeDrawing',
  'transformDrawing',
  'positionDrawing',
  'setDrawingWrap',
  'setDrawingMetadata',
] satisfies DrawingTreeDocOp['op'][]);

const elementsOf = (node: OoxmlNode | null): OoxmlElement[] =>
  node && isElement(node) ? (node.children as readonly OoxmlNode[]).filter(isElement) : [];

const isDrawing = (node: OoxmlElement): boolean =>
  node.namespaceUri === WML_NAMESPACE_URI && node.localName === 'drawing';

const frameOf = (drawing: OoxmlElement): OoxmlElement | undefined =>
  elementsOf(drawing).find(
    (child) =>
      child.namespaceUri === WP_NAMESPACE_URI &&
      (child.localName === 'inline' || child.localName === 'anchor')
  );

/** The `mc:AlternateContent` that `nodeId` names, or that has it in a branch, or null. */
export function alternateAround(part: OoxmlPart, nodeId: string): OoxmlElement | null {
  const node = findNode(part, nodeId);
  if (!node) return null;
  if (isMcAlternateContent(node)) return node;
  const branch = parentNodeOf(part, nodeId);
  if (!branch || !(isMcChoice(branch) || isMcFallback(branch))) return null;
  const alternate = parentNodeOf(part, branch.id);
  return alternate && isMcAlternateContent(alternate) ? alternate : null;
}

/**
 * The `w:drawing` in `mc:Fallback` that copies the picture `nodeId`, which the page shows, or null
 * when it has no copy that takes `edit`.
 */
function fallbackCopyOf(
  part: OoxmlPart,
  nodeId: string,
  edit: DrawingTreeDocOp['op']
): OoxmlElement | null {
  const alternate = alternateAround(part, nodeId);
  if (!alternate || !isMcAlternateContent(alternate)) return null;
  const scope = outerNamespaceScope(part, alternate.id);
  const { branch } = selectedRunLevelMcBranch(alternate, scope);
  if (!branch || !isMcChoice(branch)) return null;
  const shown = elementsOf(branch)[0];
  const copy = onlyFallbackElement(alternate);
  if (!shown || !copy || !isDrawing(shown) || !isDrawing(copy)) return null;
  if (nodeId !== alternate.id && nodeId !== shown.id) return null;
  const frame = frameOf(shown);
  const copyFrame = frameOf(copy);
  if (!frame || !copyFrame || !samePictureView(part, frame, copyFrame)) return null;
  // A picture that leaves the line starts at the position 0, 0. A copy in the line of a picture
  // that floats already would go there and not to the position of the picture.
  if (edit === 'setDrawingWrap' && frame.localName !== copyFrame.localName) return null;
  return copy;
}

/**
 * `op` on the picture that the page shows, and on its copy in `mc:Fallback`. A copy that does not
 * take the edit, for example a position in a copy that is in the line, stays as it is.
 */
export function withFallbackCopy<Op extends DrawingTreeDocOp>(
  part: OoxmlPart,
  op: Op,
  apply: (part: OoxmlPart, op: Op) => TreeOpResult
): TreeOpResult {
  const copy =
    'drawingNodeId' in op && COPIED_EDITS.has(op.op)
      ? fallbackCopyOf(part, op.drawingNodeId, op.op)
      : null;
  const result = apply(part, op);
  if (!copy || !result.ok) return result;
  const copied = apply(result.part, { ...op, drawingNodeId: copy.id });
  if (!copied.ok) return result;
  const { dirty, created, deleted } = copied.effect;
  return {
    ...copied,
    effect: {
      ...result.effect,
      dirty: [...new Set([...result.effect.dirty, ...dirty])],
      created: [...result.effect.created, ...created],
      deleted: [...result.effect.deleted, ...deleted],
    },
  };
}

/** The node that a delete of `drawing` removes: its alternate content, when it is all of a branch. */
export function deletedWithDrawing(part: OoxmlPart, drawing: OoxmlElement): OoxmlElement {
  const alternate = alternateAround(part, drawing.id);
  return alternate && elementsOf(parentNodeOf(part, drawing.id)).length === 1 ? alternate : drawing;
}
