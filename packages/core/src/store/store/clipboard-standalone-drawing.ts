// A selected drawing that cannot be copied as the document holds it, as a drawing that can.
//
// - A shape selected inside a group becomes a drawing of its own. It keeps its look, its text,
//   its size on the page and, in a floating group, its place.
// - A drawing whose data is missing from the document shows a placeholder. Its copy is an empty
//   picture of the same size, which shows a placeholder too.
//
// `withDrawing` answers a package that holds the new drawing where the old one was, so a copy
// reads it with the same range. The document itself does not change.

import { buildInlinePictureDrawing } from '../package/drawing-package-edit.ts';
import { findGraphicData, readDrawingGroupFrame } from '../package/drawing-group-frame.ts';
import { withResolvedGroupFill } from '../package/drawing-group-fill.ts';
import {
  flattenGroupMembers,
  groupSpacePlacement,
  rootGroupSpace,
} from '../package/drawing-group-members.ts';
import { shapeRotationDegrees } from '../package/drawing-shape-geometry.ts';
import { parentNodeOf, replaceNode } from '../package/ooxml-edit.ts';
import { schemaAttributeValue, WPS_NAMESPACE_URI } from '../package/ooxml-drawing-rules.ts';
import { withPart, type OoxmlPackage } from '../package/ooxml-package.ts';
import {
  MC_NAMESPACE_URI,
  RELATIONSHIPS_NAMESPACE_URI,
  WP_NAMESPACE_URI,
} from '../package/ooxml-shared.ts';
import {
  WML_NAMESPACE_URI,
  DRAWINGML_MAIN_NAMESPACE_URI,
  PIC_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
} from '../package/ooxml-tree.ts';
import { VML } from '../package/legacy-vml-values.ts';
import { withoutDanglingReferences } from './clipboard-dangling-references.ts';
import { withParentBindings } from './tree-op-fragment.ts';

const isElement = (node: OoxmlNode): node is OoxmlElement => node.kind !== 'textValue';

const isIn = (node: OoxmlNode, namespaceUri: string, ...names: readonly string[]): boolean =>
  isElement(node) &&
  node.namespaceUri === namespaceUri &&
  (names.length === 0 || names.includes(node.localName));

const childIn = (
  parent: OoxmlElement | null,
  namespaceUri: string,
  ...names: readonly string[]
): OoxmlElement | null =>
  (parent?.children.find(
    (child) => isIn(child, namespaceUri) && names.includes((child as OoxmlElement).localName)
  ) as OoxmlElement | undefined) ?? null;

const numberOf = (node: OoxmlElement | null, name: string): number | null => {
  const value = Number((node && schemaAttributeValue(node.attributes, name)) ?? NaN);
  return Number.isFinite(value) ? value : null;
};

const withChildren = (node: OoxmlElement, children: readonly OoxmlNode[]): OoxmlElement =>
  ({ ...node, children }) as OoxmlElement;

/** `node` with these attributes of no namespace set, each in its place or at the end. */
function withAttributes(
  node: OoxmlElement,
  values: Readonly<Record<string, string>>
): OoxmlElement {
  const set = new Set<string>();
  const attributes = node.attributes.map((attribute) => {
    if (attribute.namespaceUri !== '' || !Object.hasOwn(values, attribute.localName))
      return attribute;
    set.add(attribute.localName);
    return { ...attribute, value: values[attribute.localName]! };
  });
  for (const [localName, value] of Object.entries(values))
    if (!set.has(localName))
      attributes.push({ kind: 'genericExtension', namespaceUri: '', localName, value });
  return { ...node, attributes } as OoxmlElement;
}

const holds = (parent: OoxmlElement, child: OoxmlNode): boolean =>
  (parent.children as readonly OoxmlNode[]).includes(child);

const emu = (value: number): string => String(Math.round(value));

/** A `w:drawing` and its `wp:anchor` or `wp:inline`, with the namespaces declared around them. */
interface DrawingFrame {
  readonly drawing: OoxmlElement;
  readonly frame: OoxmlElement;
}

/** The DrawingML of a drawing, through `mc:AlternateContent` (ECMA-376 Part 3, 7.5). */
function drawingFrameOf(root: OoxmlNode, depth = 0): DrawingFrame | null {
  if (!isElement(root) || depth > 3) return null;
  // In compatibility markup a drawing can be generic content.
  if (root.kind === 'drawing' || isIn(root, WML_NAMESPACE_URI, 'drawing')) {
    const frame = childIn(root, WP_NAMESPACE_URI, 'anchor', 'inline');
    return frame ? { drawing: root, frame } : null;
  }
  if (!isIn(root, MC_NAMESPACE_URI, 'AlternateContent', 'Choice', 'Fallback')) return null;
  for (const child of root.children) {
    const found = drawingFrameOf(withParentBindings(child, root), depth + 1);
    if (found) return found;
  }
  return null;
}

/** The position (`wp:positionH`, `wp:positionV`) moved by `distance`; an alignment stays. */
function movedBy(position: OoxmlElement, distance: number): OoxmlElement {
  return withChildren(
    position,
    position.children.map((child) => {
      // `wp:posOffset` (ECMA-376 Part 1, 20.4.2.12) holds the offset as its text.
      if (!isElement(child) || !isIn(child, WP_NAMESPACE_URI, 'posOffset')) return child;
      const value = Number(child.children.map((t) => (isElement(t) ? '' : t.value)).join(''));
      const text = child.children.find((t) => !isElement(t));
      if (!text || isElement(text) || !Number.isFinite(value)) return child;
      return withChildren(child, [{ ...text, value: emu(value + distance) }]);
    })
  );
}

/**
 * The shape `memberId` (`wps:wsp`) of the group `root` as a drawing of its own, or null when the
 * group does not place it. The shape takes the size that the group gives it (`a:xfrm`,
 * ECMA-376 Part 1, 20.1.7.6) and the fill that it takes from the group (`a:grpFill`,
 * 20.1.8.35). A floating shape stays where it was on the page (`wp:anchor`, 20.4.2.3).
 */
export function groupMemberDrawing(root: OoxmlNode, memberId: string): OoxmlElement | null {
  const found = drawingFrameOf(root);
  const group = found && readDrawingGroupFrame(found.frame);
  if (!group) return null;
  const extent = childIn(found.frame, WP_NAMESPACE_URI, 'extent');
  const space = rootGroupSpace(group, {
    cx: numberOf(extent, 'cx') ?? group.childExtentEmu.cx,
    cy: numberOf(extent, 'cy') ?? group.childExtentEmu.cy,
  });
  const placed = flattenGroupMembers(group, space)?.find(({ member }) => member.id === memberId);
  // A shape in a turned nested group has no upright box, and a press does not select it.
  if (!placed || placed.space.turns || !isIn(placed.member, WPS_NAMESPACE_URI, 'wsp')) return null;
  const { member } = placed;
  const spPr = childIn(member, WPS_NAMESPACE_URI, 'spPr');
  const xfrm = childIn(spPr, DRAWINGML_MAIN_NAMESPACE_URI, 'xfrm');
  const off = childIn(xfrm, DRAWINGML_MAIN_NAMESPACE_URI, 'off');
  const ext = childIn(xfrm, DRAWINGML_MAIN_NAMESPACE_URI, 'ext');
  const [x, y] = [numberOf(off, 'x'), numberOf(off, 'y')];
  const [cx, cy] = [numberOf(ext, 'cx'), numberOf(ext, 'cy')];
  if (!spPr || !xfrm || x === null || y === null || cx === null || cy === null) return null;
  const place = groupSpacePlacement(
    { offset: { x, y }, extent: { cx, cy } },
    placed.space,
    shapeRotationDegrees(xfrm) ?? 0
  );
  const size = {
    cx: emu(Math.max(0, place.extent.cx * place.scaleX)),
    cy: emu(Math.max(0, place.extent.cy * place.scaleY)),
  };
  const ownXfrm = withChildren(
    xfrm,
    xfrm.children.map((child) =>
      child === off
        ? withAttributes(off!, { x: '0', y: '0' })
        : child === ext
          ? withAttributes(ext!, size)
          : child
    )
  );
  const ownSpPr = withResolvedGroupFill(
    withChildren(
      spPr,
      spPr.children.map((child) => (child === xfrm ? ownXfrm : child))
    ),
    placed.groupFill
  );
  // The namespaces that the group declares around the shape come with it.
  let shape: OoxmlNode = withChildren(
    member,
    member.children.map((child) => (child === spPr ? ownSpPr : child))
  );
  for (const around of ancestorsOf(found.frame, member.id))
    shape = withParentBindings(shape, around);

  const names = childIn(member, WPS_NAMESPACE_URI, 'cNvPr');
  const data = findGraphicData(found.frame);
  if (!data) return null;
  const children: OoxmlNode[] = [];
  for (const child of found.frame.children) {
    if (!isElement(child)) children.push(child);
    // A size relative to the page would win over the shape's own size.
    else if (child.localName === 'sizeRelH' || child.localName === 'sizeRelV') continue;
    else if (child === extent) children.push(withAttributes(extent, size));
    else if (isIn(child, WP_NAMESPACE_URI, 'effectExtent'))
      children.push(withAttributes(child, { l: '0', t: '0', r: '0', b: '0' }));
    else if (isIn(child, WP_NAMESPACE_URI, 'positionH'))
      children.push(movedBy(child, place.offset.x));
    else if (isIn(child, WP_NAMESPACE_URI, 'positionV'))
      children.push(movedBy(child, place.offset.y));
    else if (isIn(child, WP_NAMESPACE_URI, 'docPr'))
      // The group's name and alternative text describe the group, not this shape.
      children.push(
        withAttributes(child, {
          name: (names && schemaAttributeValue(names.attributes, 'name')) ?? '',
          descr: (names && schemaAttributeValue(names.attributes, 'descr')) ?? '',
        })
      );
    else if (holds(child, data))
      children.push(
        withChildren(
          child,
          child.children.map((inner) =>
            inner === data
              ? withChildren(withAttributes(data, { uri: WPS_NAMESPACE_URI }), [shape])
              : inner
          )
        )
      );
    else children.push(child);
  }
  return withChildren(
    found.drawing,
    found.drawing.children.map((child) =>
      child === found.frame ? withChildren(found.frame, children) : child
    )
  );
}

/** The elements between `root` and the node `id`, innermost first, without either. */
function ancestorsOf(root: OoxmlElement, id: string): OoxmlElement[] {
  const path: OoxmlElement[] = [];
  const visit = (node: OoxmlElement): boolean =>
    node.children.some((child) => {
      if (!isElement(child)) return false;
      if (child.id === id) return true;
      if (!visit(child)) return false;
      path.push(child);
      return true;
    });
  visit(root);
  return path;
}

/**
 * The drawing `root`, which shows nothing of its own without the relationships in `missing`, as
 * an empty picture of the same size at the same place (`a:blip` with no `r:embed`, ECMA-376
 * Part 1, 20.1.8.13). A legacy VML picture keeps its shape and loses the reference. Null when
 * the drawing has no such form.
 */
export function placeholderDrawing(
  root: OoxmlNode,
  missing: ReadonlySet<string>
): OoxmlElement | null {
  const found = drawingFrameOf(root);
  if (!found) return vmlPlaceholder(root, missing);
  const extent = childIn(found.frame, WP_NAMESPACE_URI, 'extent');
  const [cx, cy] = [numberOf(extent, 'cx'), numberOf(extent, 'cy')];
  const data = findGraphicData(found.frame);
  if (!data || cx === null || cy === null) return null;
  const built = drawingFrameOf(
    buildInlinePictureDrawing({ docPrId: 1, relationshipId: null, extentEmu: { cx, cy } })
  );
  const picture = built && findGraphicData(built.frame);
  if (!picture) return null;
  const graphic = found.frame.children.find((child) => isElement(child) && holds(child, data));
  if (!graphic || !isElement(graphic)) return null;
  // The document can give these prefixes another meaning, or none.
  const ownData = {
    ...picture,
    namespaceBindings: [
      { prefix: 'a', namespaceUri: DRAWINGML_MAIN_NAMESPACE_URI },
      { prefix: 'pic', namespaceUri: PIC_NAMESPACE_URI },
    ],
  } as OoxmlElement;
  const drawing = withChildren(
    found.drawing,
    found.drawing.children.map((child) =>
      child === found.frame
        ? withChildren(
            found.frame,
            found.frame.children.map((inner) =>
              inner === graphic
                ? withChildren(
                    graphic,
                    graphic.children.map((held) => (held === data ? ownData : held))
                  )
                : inner
            )
          )
        : child
    )
  );
  // A link on the drawing can name a missing relationship too.
  const [clean] = withoutDanglingReferences([drawing], missing);
  return clean && isElement(clean) ? clean : null;
}

/** `node` and everything in it without the relationship ids in `dropped`. */
function withoutReferences(node: OoxmlElement, dropped: ReadonlySet<string>): OoxmlElement {
  return {
    ...node,
    attributes: node.attributes.filter(
      ({ namespaceUri, value }) =>
        namespaceUri !== RELATIONSHIPS_NAMESPACE_URI || !dropped.has(value)
    ),
    children: node.children.map((child) =>
      isElement(child) ? withoutReferences(child, dropped) : child
    ),
  } as OoxmlElement;
}

/** A `w:pict` or `w:object` as a `w:pict` with its VML shapes only. */
function vmlPlaceholder(root: OoxmlNode, missing: ReadonlySet<string>): OoxmlElement | null {
  if (!isElement(root)) return null;
  const shapes = root.children.filter((child) => isElement(child) && child.namespaceUri === VML);
  if (shapes.length === 0) return null;
  return withoutReferences(
    {
      ...root,
      localName: 'pict',
      attributes: root.localName === 'pict' ? root.attributes : [],
      children: shapes,
    } as OoxmlElement,
    missing
  );
}

/**
 * The selected drawing alone in its run (w:r, CT_R, ECMA-376 Part 1 §17.3.2.25).
 * An offset range also contains zero-width siblings. Duplicating them on paste can move
 * a bookmark, duplicate a comment or add a positional tab beside the drawing.
 */
export function withDrawing(
  pkg: OoxmlPackage,
  partName: string,
  drawingId: string,
  drawing: OoxmlElement
): OoxmlPackage | null {
  const part = pkg.parts.get(partName);
  if (!part) return null;
  const run = parentNodeOf(part, drawingId);
  if (run?.kind !== 'run') return null;
  let only: OoxmlNode = {
    ...run,
    children: [...run.children.filter((child) => child.kind === 'runProperties'), drawing],
  } as OoxmlElement;
  let parent = parentNodeOf(part, run.id);
  while (parent && parent.kind !== 'paragraph') {
    only = withParentBindings(only, parent);
    parent = parentNodeOf(part, parent.id);
  }
  if (!parent) return null;
  const result = replaceNode(part, parent.id, { ...parent, children: [only] } as OoxmlElement);
  return result.ok ? withPart(pkg, result.part) : null;
}
