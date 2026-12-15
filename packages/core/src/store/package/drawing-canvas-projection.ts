// Read-only projection of a drawing canvas (`wpc:wpc`): the frame that holds pictures, shapes,
// lines, and connectors. Members place themselves in the canvas extent in EMU, one to one; a nested
// `wpg:wgp` group maps its child space onto its own box. Member shapes paint as vector
// components and their text box stories lay out as group member stories.
//
// A canvas renders whole or not at all: an unsupported member such as ink or a nested
// canvas leaves the canvas to its placeholder.

import { groupSpacePlacement } from './drawing-group-members.ts';
import { groupPictureFrame } from './drawing-group-picture-outline.ts';
import { shapeClipLeftOut } from './drawing-shape-clip-ring.ts';
import { projectMemberPicture, type GroupPictureProjection } from './drawing-group-picture.ts';
import { groupFillOf, groupFillSpansMembers, ownFillIsPicture } from './drawing-group-fill.ts';
import { visitPathBounds } from './drawing-vector-point.ts';
import type { RelationshipTargetResolver } from './hyperlink.ts';
import {
  findGraphicData,
  isGroupPropertyChild,
  schemaFlagIsUnset,
  WPG_NAMESPACE_URI,
} from './drawing-group-frame.ts';
import { groupMemberPlacement, transformComponent } from './drawing-group-transform.ts';
import { shapeTransformElement } from './drawing-shape-transform.ts';
import { readLineProperties } from './drawing-line-properties.ts';
import { isElement } from './drawing-projection-walk.ts';
import { directFill } from './drawing-shape-color.ts';
import { shapeRotationDegrees } from './drawing-shape-geometry.ts';
import {
  childTransform,
  projectShapeComponents,
  type ShapeSchemeColorResolver,
  type ShapeStyleMatrixResolver,
  type VectorShapeComponent,
  type VectorShapeProjection,
} from './drawing-shape-projection.ts';
import { findDirectChild, parseEmu, readSize } from './drawing-shape-readers.ts';
import {
  memberTextRotation,
  projectMemberStory,
  type GroupTextboxProjection,
} from './group-textbox-projection.ts';
import {
  parseSchemaBoolean,
  schemaAttributeValue,
  WPS_NAMESPACE_URI,
} from './ooxml-drawing-rules.ts';
import {
  DRAWINGML_MAIN_NAMESPACE_URI,
  PIC_NAMESPACE_URI,
  type OoxmlElement,
} from './ooxml-tree.ts';

export const WPC_GRAPHIC_DATA_URI =
  'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas';
export const WPC_NAMESPACE_URI =
  'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas';

const A = DRAWINGML_MAIN_NAMESPACE_URI;
const MAX_CANVAS_MEMBERS = 256;
const MAX_CANVAS_POINTS = 32_768;

export interface CanvasProjection {
  readonly pictures: readonly GroupPictureProjection[];
  readonly vectorShape: VectorShapeProjection | null;
  readonly groupTextboxes: readonly GroupTextboxProjection[] | null;
}

interface CanvasContext {
  readonly resolveRelationship?: RelationshipTargetResolver;
  readonly resolveSchemeColor?: ShapeSchemeColorResolver;
  readonly resolveStyleMatrixReference?: ShapeStyleMatrixResolver;
}

/** Member space → canvas space on each axis: `canvas = offset + member * scale`. */
interface Placement {
  readonly x: number;
  readonly y: number;
  readonly scaleX: number;
  readonly scaleY: number;
}

interface CanvasOutput {
  readonly extent: Readonly<{ cx: number; cy: number }>;
  readonly pictures: GroupPictureProjection[];
  readonly components: VectorShapeComponent[];
  readonly texts: GroupTextboxProjection[];
  members: number;
  /** A mixed canvas must preserve all existing layers when it replaces a saved alternate. */
  needsAlternate: boolean;
}

function child(parent: OoxmlElement | null, namespaceUri: string, localName: string) {
  return parent ? findDirectChild(parent.children, { namespaceUri, localName }) : null;
}

function rectangle(extent: Readonly<{ cx: number; cy: number }>) {
  return [
    { x: 0, y: 0 },
    { x: extent.cx, y: 0 },
    { x: extent.cx, y: extent.cy },
    { x: 0, y: extent.cy },
  ];
}

/** The canvas background (`wpc:bg`) and outline (`wpc:whole/a:ln`). */
function backgroundComponent(
  canvas: OoxmlElement,
  extent: Readonly<{ cx: number; cy: number }>,
  context: CanvasContext
): VectorShapeComponent | null {
  const bg = child(canvas, WPC_NAMESPACE_URI, 'bg');
  const whole = child(canvas, WPC_NAMESPACE_URI, 'whole');
  const fill = bg ? directFill(bg, context.resolveSchemeColor).color : null;
  const ln = child(whole, A, 'ln');
  const stroke = ln ? directFill(ln, context.resolveSchemeColor).color : null;
  if (fill === null && stroke === null) return null;
  return {
    subpathsEmu: [rectangle(extent)],
    subpathsClosed: [true],
    fillHex: fill?.hex ?? null,
    fillAlpha: fill?.alpha ?? 1,
    strokeHex: stroke?.hex ?? null,
    strokeAlpha: stroke?.alpha ?? 1,
    strokeWidthEmu: stroke && whole ? readLineProperties(whole, ln).widthEmu : 0,
  };
}

/** A nested group's box and child space, or null when it turns, flips or lacks a size. */
function groupPlacement(group: OoxmlElement, parent: Placement): Placement | null {
  const xfrm = child(child(group, WPG_NAMESPACE_URI, 'grpSpPr'), A, 'xfrm');
  if (!xfrm || shapeRotationDegrees(xfrm) !== 0) return null;
  for (const flag of ['flipH', 'flipV']) {
    if (!schemaFlagIsUnset(schemaAttributeValue(xfrm.attributes, flag))) return null;
  }
  const point = (name: string) => {
    const element = child(xfrm, A, name);
    return {
      x: element ? (parseEmu(schemaAttributeValue(element.attributes, 'x'), false) ?? 0) : 0,
      y: element ? (parseEmu(schemaAttributeValue(element.attributes, 'y'), false) ?? 0) : 0,
    };
  };
  const size = (name: string, axis: string) => {
    const element = child(xfrm, A, name);
    return element ? readSize(schemaAttributeValue(element.attributes, axis), null) : null;
  };
  const [cx, cy, chCx, chCy] = [
    size('ext', 'cx'),
    size('ext', 'cy'),
    size('chExt', 'cx'),
    size('chExt', 'cy'),
  ];
  if (cx === null || cy === null || chCx === null || chCy === null) return null;
  const off = point('off');
  const chOff = point('chOff');
  const scaleX = chCx > 0 ? cx / chCx : 0;
  const scaleY = chCy > 0 ? cy / chCy : 0;
  return {
    x: parent.x + (off.x - chOff.x * scaleX) * parent.scaleX,
    y: parent.y + (off.y - chOff.y * scaleY) * parent.scaleY,
    scaleX: scaleX * parent.scaleX,
    scaleY: scaleY * parent.scaleY,
  };
}

function projectMember(
  member: OoxmlElement,
  placement: Placement,
  out: CanvasOutput,
  pointBudget: { remaining: number },
  context: CanvasContext,
  groupFill: OoxmlElement | null
): boolean {
  const shape = childTransform(member);
  if (!shape) return false;
  const properties = child(member, WPS_NAMESPACE_URI, 'spPr');
  if (properties && !supportedCanvasFrame(properties, groupFill)) out.needsAlternate = true;
  // The member box maps into the canvas first, and its geometry is evaluated at that size, as
  // for a member of a group: a nested group that scales its axes unevenly never skews it.
  const place = groupMemberPlacement(
    shape,
    { x: 0, y: 0 },
    placement.scaleX,
    placement.scaleY,
    shapeRotationDegrees(shapeTransformElement(member)) ?? 0
  );
  const components = projectShapeComponents(
    member,
    place.extent,
    pointBudget,
    context.resolveSchemeColor,
    context.resolveStyleMatrixReference,
    true,
    groupFill
  );
  if (components === null) return false;
  const origin = { x: placement.x + place.offset.x, y: placement.y + place.offset.y };
  for (const component of components) {
    const placed = transformComponent(component, origin, place.scaleX, place.scaleY);
    if (out.texts.length && componentCoversText(placed, out.texts)) out.needsAlternate = true;
    out.components.push(placed);
  }
  const rotationDegrees = memberTextRotation(member);
  if (rotationDegrees === null) return true;
  const cx = Math.round(place.extent.cx * place.scaleX);
  const cy = Math.round(place.extent.cy * place.scaleY);
  const placed = projectMemberStory(
    member,
    { cx, cy },
    place,
    rotationDegrees,
    context.resolveSchemeColor,
    context.resolveStyleMatrixReference
  );
  if (!placed) return true;
  // Vertical text lays out in the member box with its sides swapped about the same centre.
  out.texts.push(
    Object.freeze({
      memberNodeId: member.id,
      frameEmu: Object.freeze({
        x: Math.round(origin.x + (cx - placed.cx) / 2),
        y: Math.round(origin.y + (cy - placed.cy) / 2),
        cx: placed.cx,
        cy: placed.cy,
      }),
      // The member's shape paints as a vector component; its story paints text only. The
      // outline stays on the story: its inner half insets the text, as in a top-level shape.
      // The fill stays too: automatic text takes its colour from it.
      story: Object.freeze({ ...placed.story }),
      rotationDegrees: placed.rotationDegrees,
    })
  );
  return true;
}

// a:xfrm (CT_Transform2D, ECMA-376 Part 1 §20.1.7.6) turns the member around
// its center. Use the enclosing rectangle for a conservative overlap test.
function canvasBounds(frame: GroupTextboxProjection['frameEmu'], degrees: number) {
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians));
  const x = frame.x + frame.cx / 2;
  const y = frame.y + frame.cy / 2;
  const dx = (frame.cx * cos + frame.cy * sin) / 2;
  const dy = (frame.cx * sin + frame.cy * cos) / 2;
  return { left: x - dx, right: x + dx, top: y - dy, bottom: y + dy };
}

// Both outputs paint w:txbxContent (CT_TxbxContent, §20.4.2.38) last. Keep
// the alternate when a later layer would have to cover an earlier text box.
function coversText(
  bounds: ReturnType<typeof canvasBounds>,
  texts: readonly GroupTextboxProjection[]
) {
  return texts.some((text) => {
    const box = canvasBounds(text.frameEmu, text.rotationDegrees);
    return (
      box.left < bounds.right &&
      bounds.left < box.right &&
      box.top < bounds.bottom &&
      bounds.top < box.bottom
    );
  });
}

// A callout can extend outside a:prstGeom (CT_PresetGeometry2D, §20.1.9.18)
// or the a:custGeom box (CT_CustomGeometry2D, §20.1.9.8). Include arrowheads
// and peaks of a:cubicBezTo (CT_Path2DCubicBezierTo, §20.1.9.7).
function componentCoversText(
  component: VectorShapeComponent,
  texts: readonly GroupTextboxProjection[]
) {
  const stroke = component.strokeHex !== null && component.strokeAlpha > 0;
  if (!stroke && (component.fillHex === null || component.fillAlpha === 0)) return false;
  const pad = stroke && !component.strokeInset ? component.strokeWidthEmu / 2 : 0;
  const bounds = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  const include = (x: number, y: number) => {
    bounds.left = Math.min(bounds.left, x - pad);
    bounds.right = Math.max(bounds.right, x + pad);
    bounds.top = Math.min(bounds.top, y - pad);
    bounds.bottom = Math.max(bounds.bottom, y + pad);
  };
  for (const path of component.subpathsEmu) visitPathBounds(path, include);
  for (const path of component.arrowheadsEmu ?? []) visitPathBounds(path, include);
  return coversText(bounds, texts);
}

// A second a:blipFill (CT_BlipFillProperties, §20.1.8.14) on pic:spPr
// (CT_ShapeProperties, §20.2.2.6) or inherited through a:grpFill
// (CT_GroupFillProperties, §20.1.8.35) needs its own raster layer.
function supportedCanvasFrame(properties: OoxmlElement, groupFill: OoxmlElement | null) {
  return (
    !ownFillIsPicture(properties) &&
    !groupFillSpansMembers(properties, groupFill) &&
    supportedCanvasStyle(properties)
  );
}

// The background and a:ln (CT_LineProperties, §20.1.2.2.24) can paint a:solidFill
// (CT_SolidColorFillProperties, §20.1.8.54). Preserve a:gradFill (CT_GradientFillProperties,
// §20.1.8.33) and a:pattFill (CT_PatternFillProperties, §20.1.8.47) in the alternate.
function needsFillAlternate(node: OoxmlElement | null): boolean {
  return ownFillIsPicture(node) || !!child(node, A, 'gradFill') || !!child(node, A, 'pattFill');
}

function supportedCanvasStyle(properties: OoxmlElement | null) {
  if (!properties) return true;
  // The canvas cannot apply a color mode (ST_BlackWhiteMode, §20.1.10.10),
  // a:effectLst (CT_EffectList, §20.1.8.26), a:effectDag (CT_EffectContainer,
  // §20.1.8.25), a:scene3d (CT_Scene3D, §20.1.4.1.26), or a:sp3d (CT_Shape3D, §20.1.5.12).
  const mode = schemaAttributeValue(properties.attributes, 'bwMode');
  if (mode && mode !== 'auto' && mode !== 'clr') return false;
  return (
    !needsFillAlternate(child(properties, A, 'ln')) &&
    !child(properties, A, 'effectLst')?.children.some(isElement) &&
    !child(properties, A, 'effectDag') &&
    !child(properties, A, 'scene3d') &&
    !child(properties, A, 'sp3d')
  );
}

// The canvas extension uses a:graphicData (CT_GraphicalObjectData, ECMA-376 Part 1
// §20.1.2.2.17). Its direct members use the coordinates of wp:extent (CT_PositiveSize2D,
// §20.4.2.7). A nested group's placement already includes the child origin and scale.
function addPicture(
  member: OoxmlElement,
  placement: Placement,
  out: CanvasOutput,
  pointBudget: { remaining: number },
  context: CanvasContext,
  groupFill: OoxmlElement | null
): boolean {
  // A hidden pic:cNvPr (CT_NonVisualDrawingProps, §20.2.2.3) hides this member only.
  const info = child(child(member, PIC_NAMESPACE_URI, 'nvPicPr'), PIC_NAMESPACE_URI, 'cNvPr');
  if (info && parseSchemaBoolean(schemaAttributeValue(info.attributes, 'hidden')) === true)
    return true;

  // a:xfrm (CT_Transform2D, §20.1.7.6) places a:off (CT_Point2D, §20.1.7.4)
  // and a:ext (CT_PositiveSize2D, §20.1.7.3) in that space.
  const space = {
    shift: { x: placement.x, y: placement.y },
    childOffset: { x: 0, y: 0 },
    scaleX: placement.scaleX,
    scaleY: placement.scaleY,
  };
  const box = childTransform(member);
  const properties = child(member, PIC_NAMESPACE_URI, 'spPr');
  if (!box || !properties || !supportedCanvasFrame(properties, groupFill)) return false;
  const turn = shapeRotationDegrees(shapeTransformElement(member)) ?? 0;
  const place = groupSpacePlacement(box, space, turn);
  const picture = projectMemberPicture(member, space, out.extent, place.extent);
  if (!picture?.embeddedRelationshipId || shapeClipLeftOut(properties, place.extent)) return false;
  // a:blip/@r:embed (CT_Blip, ECMA-376 Part 1 §20.1.8.13) requires a local target.
  if (context.resolveRelationship) {
    const target = context.resolveRelationship(picture.embeddedRelationshipId);
    if (!target || target.external || !target.target) return false;
  }

  // pic:spPr (CT_ShapeProperties, §20.2.2.6) supplies the fill under the image
  // and a:ln (CT_LineProperties, §20.1.2.2.24) supplies its outline above it.
  const frame = groupPictureFrame(
    member,
    place.extent,
    pointBudget,
    context.resolveSchemeColor,
    undefined,
    {
      // a:grpFill (CT_GroupFillProperties, §20.1.8.35) inherits the parent fill.
      project: (node, size, budget, colors, styles) =>
        projectShapeComponents(node, size, budget, colors, styles, true, groupFill),
      place: (component) => transformComponent(component, place.offset, place.scaleX, place.scaleY),
    }
  );
  if (!frame) return false;
  // Include the frame behind cropped pictures and paths that leave its box.
  if (out.texts.length) {
    // A centered outline extends half its width beyond the member. An inset
    // outline stays inside (ST_PenAlignment, §20.1.10.39, ST_LineWidth, §20.1.10.35).
    // Each band of a:ln/@cmpd (ST_CompoundLine, §20.1.10.15) has its own offset.
    let outset = 0;
    for (const component of frame.over) {
      if (component.strokeInset) continue;
      outset = Math.max(outset, (component.strokeOutsetEmu ?? 0) + component.strokeWidthEmu / 2);
    }
    const bounds = canvasBounds(
      {
        x: place.offset.x - outset,
        y: place.offset.y - outset,
        cx: place.extent.cx + 2 * outset,
        cy: place.extent.cy + 2 * outset,
      },
      turn
    );
    if (coversText(bounds, out.texts)) return false;
    for (const layer of [frame.under, frame.over]) {
      if (layer.some((component) => componentCoversText(component, out.texts))) return false;
    }
  }
  out.components.push(...frame.under);

  // Each picture closes the preceding run of vector components. The final run
  // has no explicit index because it paints above all pictures.
  for (let i = out.components.length - 1; i >= 0; i--) {
    const component = out.components[i]!;
    if (component.picturesBelow !== undefined) break;
    out.components[i] = { ...component, picturesBelow: out.pictures.length };
  }
  out.pictures.push(picture);
  out.components.push(...frame.over);
  return true;
}

function projectMembers(
  parent: OoxmlElement,
  placement: Placement,
  depth: number,
  out: CanvasOutput,
  pointBudget: { remaining: number },
  context: CanvasContext,
  groupFill: OoxmlElement | null = null
): boolean {
  for (const node of parent.children) {
    if (!isElement(node)) continue;
    if (node.namespaceUri === WPC_NAMESPACE_URI && ['bg', 'whole'].includes(node.localName))
      continue;
    if (isGroupPropertyChild(node)) continue;
    out.members += 1;
    if (out.members > MAX_CANVAS_MEMBERS) return false;
    if (node.namespaceUri === PIC_NAMESPACE_URI && node.localName === 'pic') {
      if (!addPicture(node, placement, out, pointBudget, context, groupFill)) return false;
      continue;
    }
    if (node.namespaceUri === WPS_NAMESPACE_URI && node.localName === 'wsp') {
      const nonVisual = child(node, WPS_NAMESPACE_URI, 'cNvPr');
      if (nonVisual && !schemaFlagIsUnset(schemaAttributeValue(nonVisual.attributes, 'hidden')))
        continue;
      if (!projectMember(node, placement, out, pointBudget, context, groupFill)) return false;
      continue;
    }
    if (node.namespaceUri === WPG_NAMESPACE_URI && node.localName === 'wgp' && depth < 4) {
      // A hidden cNvPr (CT_NonVisualDrawingProps, §20.1.2.2.8) hides the entire group.
      const info = child(node, WPG_NAMESPACE_URI, 'cNvPr');
      if (info && !schemaFlagIsUnset(schemaAttributeValue(info.attributes, 'hidden'))) continue;
      // grpSpPr (CT_GroupShapeProperties, §20.4.2.33) applies effects across members.
      // Only members with a:grpFill inherit the group's fill.
      if (!supportedCanvasStyle(child(node, WPG_NAMESPACE_URI, 'grpSpPr')))
        out.needsAlternate = true;
      const nested = groupPlacement(node, placement);
      if (
        !nested ||
        !projectMembers(
          node,
          nested,
          depth + 1,
          out,
          pointBudget,
          context,
          groupFillOf(node, groupFill)
        )
      )
        return false;
      continue;
    }
    return false;
  }
  return true;
}

/** The shapes and text of a drawing canvas, or null when it is not one or cannot render. */
export function projectCanvas(
  anchor: OoxmlElement,
  extent: Readonly<{ cx: number; cy: number }>,
  context: CanvasContext
): CanvasProjection | null {
  if (extent.cx <= 0 || extent.cy <= 0) return null;
  const data = findGraphicData(anchor);
  if (!data || schemaAttributeValue(data.attributes, 'uri') !== WPC_GRAPHIC_DATA_URI) return null;
  const canvas = child(data, WPC_NAMESPACE_URI, 'wpc');
  if (!canvas) return null;
  const out: CanvasOutput = {
    extent,
    pictures: [],
    components: [],
    texts: [],
    members: 0,
    needsAlternate: false,
  };
  const background = backgroundComponent(canvas, extent, context);
  if (background) out.components.push(background);
  const pointBudget = { remaining: MAX_CANVAS_POINTS };
  const origin: Placement = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
  if (!projectMembers(canvas, origin, 0, out, pointBudget, context)) return null;
  if (out.pictures.length) {
    const bg = child(canvas, WPC_NAMESPACE_URI, 'bg');
    // bg (CT_BackgroundFormatting, §20.4.2.21) and whole (CT_WholeE2oFormatting,
    // §20.4.2.40) can each apply effects outside the individual member frames.
    const whole = child(canvas, WPC_NAMESPACE_URI, 'whole');
    if (
      out.needsAlternate ||
      !supportedCanvasStyle(bg) ||
      !supportedCanvasStyle(whole) ||
      needsFillAlternate(bg)
    )
      return null;
  }
  if (out.components.length === 0 && out.texts.length === 0 && out.pictures.length === 0)
    return null;
  const subpathsEmu: (readonly Readonly<{ x: number; y: number }>[])[] = [];
  for (const component of out.components) {
    for (const path of component.subpathsEmu) subpathsEmu.push(path);
  }
  return {
    pictures: Object.freeze(out.pictures),
    vectorShape: out.components.length
      ? {
          extentEmu: { cx: extent.cx, cy: extent.cy },
          subpathsEmu,
          fillHex: null,
          fillAlpha: 1,
          strokeHex: null,
          strokeAlpha: 1,
          strokeWidthEmu: 0,
          components: out.components,
          overflowVisible: true,
        }
      : null,
    groupTextboxes: out.texts.length ? Object.freeze(out.texts) : null,
  };
}
