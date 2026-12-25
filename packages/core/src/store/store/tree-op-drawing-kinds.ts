// What a drawing op is and how far it reaches: the op family, its layout impact, and the
// effect a committed drawing edit reports.

import {
  WP_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { MC_NAMESPACE_URI, WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import { isRunLevelMcAlternateContent } from '../package/drawing-projection.ts';
import { readEmbeddedObjectMarkup } from '../package/embedded-object.ts';
import { isLegacyVmlAtom } from '../package/legacy-vml-projection.ts';
import { paragraphContainingNode, TEXT_DEPS } from './tree-op-nodes.ts';
import type { DrawingTreeDocOp, ImpactClass, TreeDocOp, TreeOpEffect } from './tree-op-types.ts';

export function drawingOpImpact(op: DrawingTreeDocOp): ImpactClass {
  switch (op.op) {
    case 'setDrawingMetadata':
    case 'setDrawingLocks':
    case 'replaceDrawingResource':
    case 'setShapeFormat':
      return 'text-local';
    case 'moveInlineDrawing':
    case 'insertDrawing':
    case 'insertEmbeddedObject':
    case 'deleteDrawing':
    case 'deleteDrawingMember':
    case 'resizeDrawing':
    case 'cropDrawing':
    case 'positionDrawing':
    case 'setDrawingWrap':
    case 'transformDrawing':
      return 'flow-structural';
    default: {
      const _exhaustive: never = op;
      void _exhaustive;
      return 'flow-structural';
    }
  }
}

/** The effect of an edit to one drawing: its paragraph and the drawing are dirty. */
export function drawingEffect(
  part: OoxmlPart,
  drawingId: string,
  op: DrawingTreeDocOp
): TreeOpEffect {
  const paragraph = paragraphContainingNode(part, drawingId);
  const dirty = paragraph ? [paragraph.id, drawingId] : [drawingId];
  return {
    dirty,
    created: [],
    deleted: [],
    dependencyKeys: TEXT_DEPS,
    impact: drawingOpImpact(op),
  };
}

/** Whether an op is one of the drawing ops. Narrows the type. */
export function isDrawingTreeDocOp(op: TreeDocOp): op is DrawingTreeDocOp {
  return (
    op.op === 'moveInlineDrawing' ||
    op.op === 'insertDrawing' ||
    op.op === 'insertEmbeddedObject' ||
    op.op === 'replaceDrawingResource' ||
    op.op === 'deleteDrawing' ||
    op.op === 'resizeDrawing' ||
    op.op === 'cropDrawing' ||
    op.op === 'positionDrawing' ||
    op.op === 'setDrawingWrap' ||
    op.op === 'setDrawingMetadata' ||
    op.op === 'setDrawingLocks' ||
    op.op === 'transformDrawing' ||
    op.op === 'setShapeFormat' ||
    op.op === 'deleteDrawingMember'
  );
}

/** Whether a title or description is short XML text with no control characters. */
export function isValidXmlMetadata(value: string): boolean {
  if (typeof value !== 'string' || value.length > 2048) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (
      code === 0 ||
      (code >= 0x1 && code <= 0x8) ||
      code === 0xb ||
      code === 0xc ||
      (code >= 0xe && code <= 0x1f)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * The frame edits a text box takes: its size lives in `wp:extent`, and its text wrap in the
 * `wp:anchor` or `wp:inline` frame, as a picture's does.
 */
export const TEXTBOX_FRAME_EDITS: ReadonlySet<DrawingTreeDocOp['op']> = new Set([
  'resizeDrawing',
  'positionDrawing',
  'setDrawingWrap',
  'deleteDrawing',
  'setDrawingMetadata',
]);

/**
 * The frame edits a shape, line or group takes: its size, place, text wrap, removal and alt
 * text. A resize also writes the size its own geometry stores (`shape-resize.ts`).
 */
export const SHAPE_FRAME_EDITS: ReadonlySet<DrawingTreeDocOp['op']> = new Set([
  'resizeDrawing',
  'positionDrawing',
  'setDrawingWrap',
  'deleteDrawing',
  'setDrawingMetadata',
]);

/**
 * Whether `node` is a run child that a new drawing can go directly before: a drawing, an
 * embedded object (`w:object`, ECMA-376 Part 1, 17.3.3.19), a VML shape (`w:pict`, Part 4,
 * 14.3.2.2), or a run-level `mc:AlternateContent` (Part 3, 7.5). A field or a note reference
 * is not: content at its start belongs to the text before it.
 */
export function isRunChildDrawingAtom(node: OoxmlNode): boolean {
  return (
    node.kind === 'drawing' ||
    isRunLevelMcAlternateContent(node) ||
    isLegacyVmlAtom(node) ||
    readEmbeddedObjectMarkup(node) !== null
  );
}

/** The two namespaces whose elements open `CT_Object` and `CT_Picture` (ECMA-376 Part 4). */
const VML_NAMESPACES: ReadonlySet<string> = new Set([
  'urn:schemas-microsoft-com:vml',
  'urn:schemas-microsoft-com:office:office',
]);
/**
 * The children after the VML of Transitional `CT_Object` (Part 1, 17.3.3.19, with the VML that
 * the Part 4 schema allows first): `w:drawing`, then one of `w:control`, `w:objectLink`,
 * `w:objectEmbed`, or `w:movie`. Each name maps to its place in that order.
 */
const OBJECT_ORDER: ReadonlyMap<string, number> = new Map([
  ['drawing', 1],
  ['control', 2],
  ['objectLink', 2],
  ['objectEmbed', 2],
  ['movie', 2],
]);
/** The children after the VML of Transitional `CT_Picture` (`w:pict`, Part 4, 14.3.2.2). */
const PICT_ORDER: ReadonlyMap<string, number> = new Map([
  ['movie', 1],
  ['control', 2],
]);

const asElement = (node: OoxmlNode): OoxmlElement | null =>
  node.kind !== 'textValue' && 'localName' in node ? (node as OoxmlElement) : null;
const elementChildren = (node: OoxmlElement): OoxmlElement[] =>
  node.children.flatMap((child) => asElement(child) ?? []);

/** Whether `kids` follow `order`: VML first, then each later child once, in schema order. */
function inSchemaOrder(kids: readonly OoxmlElement[], order: ReadonlyMap<string, number>) {
  let place = 0;
  for (const kid of kids) {
    if (VML_NAMESPACES.has(kid.namespaceUri)) {
      if (place > 0) return false;
      continue;
    }
    const next = kid.namespaceUri === WML_NAMESPACE_URI ? order.get(kid.localName) : undefined;
    if (next === undefined || next <= place) return false;
    place = next;
  }
  return true;
}

/** Whether `branches` are one or more `mc:Choice` then at most one `mc:Fallback` (Part 3, 7.5). */
function alternateBranches(branches: readonly OoxmlElement[]): boolean {
  const names = branches.map((b) => (b.namespaceUri === MC_NAMESPACE_URI ? b.localName : ''));
  const fallback = names.indexOf('Fallback');
  return (
    names.length > 0 &&
    names[0] === 'Choice' &&
    names.every((name, at) => name === 'Choice' || (name === 'Fallback' && at === fallback)) &&
    (fallback === -1 || fallback === names.length - 1)
  );
}

/**
 * Whether `node` has the shape of embedded object markup in Transitional order: a `w:object`
 * (`CT_Object`) or a `w:pict` (`CT_Picture`), or a run-level `mc:AlternateContent` whose
 * branches hold only those or a `w:drawing` preview. A tracked insert takes no other node.
 */
export function isEmbeddedObjectMarkupShape(element: OoxmlNode, depth = 0): boolean {
  const node = asElement(element);
  if (!node || depth > 2) return false;
  const kids = elementChildren(node);
  if (node.namespaceUri === MC_NAMESPACE_URI && node.localName === 'AlternateContent')
    return (
      alternateBranches(kids) &&
      kids.every((branch) =>
        elementChildren(branch).every((inner) => isEmbeddedObjectMarkupShape(inner, depth + 1))
      )
    );
  if (node.namespaceUri !== WML_NAMESPACE_URI) return false;
  // A branch can hold a DrawingML preview (`w:drawing`, Part 1, 17.3.3.9) beside a `w:object`.
  // `CT_Drawing` holds one or more `wp:inline` or `wp:anchor` elements, and nothing else.
  if (depth > 0 && node.localName === 'drawing')
    return (
      kids.length > 0 &&
      kids.every(
        (kid) =>
          kid.namespaceUri === WP_NAMESPACE_URI &&
          (kid.localName === 'inline' || kid.localName === 'anchor')
      )
    );
  if (node.localName === 'object') return inSchemaOrder(kids, OBJECT_ORDER);
  return node.localName === 'pict' && inSchemaOrder(kids, PICT_ORDER);
}

/** Whether a tracked `insertDrawing` can take `node`: embedded object markup of type `embed`. */
export function isTrackedObjectInsert(node: OoxmlNode): boolean {
  return isEmbeddedObjectMarkupShape(node) && readEmbeddedObjectMarkup(node)?.type === 'embed';
}
