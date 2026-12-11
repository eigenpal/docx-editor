// Text box members of one `wpg:wgp` drawing group, nested `wpg:grpSp` members included.
//
// A member's `a:xfrm` places it in the group's child space (`chOff`/`chExt`); the group
// extent scales that space. The member's story lays out in the SCALED member box: insets and
// run sizes stay as authored, so a scaled group wraps its text at the member's painted width.
// The projection reads only the bounded group frame and the members' own properties; it never
// walks a story, so the per-drawing element budget is not spent on paragraphs.

import {
  flattenGroupMembers,
  listGroupMembers,
  groupSpacePlacement,
  rootGroupSpace,
  turnGroupPoint,
  turnGroupTextAngle,
  type GroupSpace,
} from './drawing-group-members.ts';
import { quarterTurned } from './drawing-group-transform.ts';
import { shapeRotationDegrees } from './drawing-shape-geometry.ts';
import { shapeTextAreaEmu, stacksLinesLeftToRight } from './drawing-textbox-frame.ts';
import { shapeTransformElement } from './drawing-shape-transform.ts';
import {
  readDrawingGroupFrame,
  schemaFlagIsSet,
  schemaFlagIsUnset,
} from './drawing-group-frame.ts';
import type { DrawingProjection } from './drawing-projection.ts';
import {
  childTransform,
  findDirectChild,
  projectWspTextboxStory,
  textBodyAutofit,
  type ShapeSchemeColorResolver,
  type ShapeStyleMatrixResolver,
  type TextboxStoryProjection,
} from './drawing-shape-projection.ts';
import {
  collapseSchemaWhitespace,
  schemaAttributeValue,
  WPS_NAMESPACE_URI,
} from './ooxml-drawing-rules.ts';
import { DRAWINGML_MAIN_NAMESPACE_URI, type OoxmlElement } from './ooxml-tree.ts';
import { WML_NAMESPACE_URI } from './ooxml-shared.ts';

/** One text box member of a drawing group. @internal */
export interface GroupTextboxProjection {
  /** Canonical node id of the member `wps:wsp`; namespaces the story's line ids. */
  readonly memberNodeId: string;
  /**
   * The box the member's story lays out in, in the group's extent space, in EMU (origin at
   * the extent's top-left). It is the member box, or for vertical text the member box with
   * its sides swapped about the same centre. Under turned or flipped groups the box keeps its
   * size, and its centre moves where those groups carry the member centre.
   */
  readonly frameEmu: Readonly<{ x: number; y: number; cx: number; cy: number }>;
  /** The member's story, projected at the scaled member size. */
  readonly story: TextboxStoryProjection;
  /**
   * Clockwise turn of the member's text about the member box center, in degrees [0, 360):
   * the member's `rot`, plus 180 for `flipV`; then each enclosing group, innermost first,
   * negates it for `flipH`, reflects it to 180 minus it for `flipV`, and adds its `rot`;
   * then a quarter turn for vertical text (`bodyPr/@vert`). No flip mirrors the text.
   */
  readonly rotationDegrees: number;
  /**
   * The member's box fits its text (`a:spAutoFit`, CT_TextShapeAutofit, ECMA-376 Part 1,
   * 21.1.2.1.4): layout gives it the height of its story and grows or shrinks the group with it.
   * Set only for upright horizontal text in a group that nothing turns or flips.
   */
  readonly fitsText?: true;
  /**
   * With {@link fitsText}: the member's position among the group's members in document order,
   * as its painted components record it (`groupMemberIndex`).
   */
  readonly memberIndex?: number;
}

/**
 * The text box members of a group with what layout needs to fit them to their text: the
 * bottom, in extent EMU, of the members that keep their authored box. Absent when no member
 * fits its text.
 * @internal
 */
export interface GroupTextboxMembers {
  readonly members: readonly GroupTextboxProjection[];
  readonly fixedMembersBottomEmu?: number;
}

/** EMU-free angle units of `ST_Angle`: 60000 per degree. */
const ANGLE_UNITS_PER_DEGREE = 60_000;
/** `ST_Angle` is an `xsd:int`. */
const XSD_INT_MAX = 2_147_483_647;

/**
 * The clockwise turn of a member's text, or null when its transform is schema-invalid.
 *
 * The text keeps its reading direction under `flipH` and turns upside down under `flipV`, so
 * a flip adds either nothing or a half turn to the authored rotation.
 */
export function memberTextRotation(member: OoxmlElement): number | null {
  const spPr = findDirectChild(member.children, {
    namespaceUri: WPS_NAMESPACE_URI,
    localName: 'spPr',
  });
  const xfrm = spPr
    ? findDirectChild(spPr.children, {
        namespaceUri: DRAWINGML_MAIN_NAMESPACE_URI,
        localName: 'xfrm',
      })
    : null;
  if (!xfrm) return 0;
  const flipH = schemaAttributeValue(xfrm.attributes, 'flipH');
  const flipV = schemaAttributeValue(xfrm.attributes, 'flipV');
  for (const flag of [flipH, flipV]) {
    if (!schemaFlagIsUnset(flag) && !schemaFlagIsSet(flag)) return null;
  }
  const raw = schemaAttributeValue(xfrm.attributes, 'rot');
  let degrees = 0;
  if (raw !== undefined) {
    const collapsed = collapseSchemaWhitespace(raw);
    // Bounded digit count: `rot` is an xsd:int and only scales an angle here.
    if (!/^[+-]?\d{1,12}$/.test(collapsed)) return null;
    const units = Number(collapsed);
    if (units < -XSD_INT_MAX - 1 || units > XSD_INT_MAX) return null;
    degrees = units / ANGLE_UNITS_PER_DEGREE;
  }
  if (schemaFlagIsSet(flipV)) degrees += 180;
  const turned = ((degrees % 360) + 360) % 360;
  return Number.isFinite(turned) ? turned : null;
}

/**
 * Whether `wps:bodyPr/@upright` (CT_TextBodyProperties, ECMA-376 Part 1, 21.1.2.1.1) keeps the
 * member's text upright whatever the shape and group transforms turn.
 */
function textStaysUpright(member: OoxmlElement): boolean {
  const bodyPr = findDirectChild(member.children, {
    namespaceUri: WPS_NAMESPACE_URI,
    localName: 'bodyPr',
  });
  return !!bodyPr && schemaFlagIsSet(schemaAttributeValue(bodyPr.attributes, 'upright'));
}

/**
 * The quarter turn that `wps:bodyPr/@vert` (ST_TextVerticalType, ECMA-376 Part 1, 20.1.10.83)
 * gives a member's text: 90 for `vert`, `eaVert` and the modes that stack their lines from the
 * left ({@link stacksLinesLeftToRight}), 270 for `vert270`, and 0 otherwise. As for
 * a text box outside a group, `eaVert` lays out as a turned block, so East Asian glyphs turn
 * with the line instead of standing upright.
 */
function verticalFlowTurn(member: OoxmlElement): 0 | 90 | 270 {
  const bodyPr = findDirectChild(member.children, {
    namespaceUri: WPS_NAMESPACE_URI,
    localName: 'bodyPr',
  });
  const raw = bodyPr ? schemaAttributeValue(bodyPr.attributes, 'vert') : undefined;
  const vert = raw === undefined ? undefined : collapseSchemaWhitespace(raw);
  if (vert === 'vert' || vert === 'eaVert' || stacksLinesLeftToRight(vert)) return 90;
  return vert === 'vert270' ? 270 : 0;
}

type Insets = Readonly<{ top: number; right: number; bottom: number; left: number }>;

/**
 * The shape's insets as the edges of text turned by `flowTurn`. A clockwise quarter turn puts
 * the text's top at the shape's right edge; a counterclockwise one puts it at the left edge.
 */
function turnedInsets(insets: Insets, flowTurn: 0 | 90 | 270): Insets {
  if (flowTurn === 90) {
    return { top: insets.right, right: insets.bottom, bottom: insets.left, left: insets.top };
  }
  if (flowTurn === 270) {
    return { top: insets.left, right: insets.top, bottom: insets.right, left: insets.bottom };
  }
  return { ...insets };
}

/**
 * Insets that keep the centre of the text area and swap its width and height: the area of
 * upright text in a shape that turns nearer a quarter turn. An inset can be negative, where
 * the swapped area leaves the box.
 */
function swappedTextArea(insets: Insets, box: Readonly<{ cx: number; cy: number }>): Insets {
  const width = box.cx - insets.left - insets.right;
  const height = box.cy - insets.top - insets.bottom;
  const shift = (width - height) / 2;
  return {
    top: insets.top - shift,
    right: insets.right + shift,
    bottom: insets.bottom - shift,
    left: insets.left + shift,
  };
}

/** The net flip of the groups around a member: two flips on one axis cancel. */
function netGroupFlips(space: GroupSpace): { flipH: boolean; flipV: boolean } {
  let flipH = false;
  let flipV = false;
  for (const { turn } of space.turns ?? []) {
    if (turn.flipH) flipH = !flipH;
    if (turn.flipV) flipV = !flipV;
  }
  return { flipH, flipV };
}

/** A member's story with the box it lays out in and the turn its text paints with. */
export interface MemberStoryPlacement {
  /** The size of the box the story lays out in: the member box, swapped for vertical text. */
  readonly cx: number;
  readonly cy: number;
  /** The story, with insets that hold the shape's text rectangle, as edges of the laid-out box. */
  readonly story: TextboxStoryProjection;
  /** Clockwise turn of the painted story about the centre of the member box, in [0, 360). */
  readonly rotationDegrees: number;
}

/**
 * The story of a text box member of a group or a canvas, placed in its shape.
 *
 * The text lays out in the text rectangle of the member's geometry (`a:rect`, CT_GeomRect,
 * ECMA-376 Part 1, 20.1.9.22) less the body insets (`wps:bodyPr`, CT_TextBodyProperties,
 * 21.1.2.1.1), as the text of a top-level shape does. The rectangle is evaluated at
 * `geometry.extent`, the extent the member's outline is projected at, and scaled with it, so
 * it stays on the painted geometry. The story's insets carry it, which keeps one text layout
 * and both painters.
 *
 * `box` is the member box at its painted size. `shapeTurnDegrees` is the turn the text takes
 * from the shape and the groups around it, and `groupFlips` the net flip of those groups.
 * Upright text (`@upright`) ignores that turn; where the turn is nearer a quarter turn, its
 * text area keeps its centre and swaps its sides.
 * Vertical text (`@vert`) lays out across the box and adds its quarter turn.
 */
export function projectMemberStory(
  member: OoxmlElement,
  box: Readonly<{ cx: number; cy: number }>,
  geometry: Readonly<{
    extent: Readonly<{ cx: number; cy: number }>;
    scaleX: number;
    scaleY: number;
  }>,
  shapeTurnDegrees: number,
  resolveSchemeColor?: ShapeSchemeColorResolver,
  resolveStyleMatrixReference?: ShapeStyleMatrixResolver,
  groupFlips?: Readonly<{ flipH: boolean; flipV: boolean }>
): MemberStoryPlacement | null {
  // Vertical text lays out across the box, with the sides swapped about its centre, and
  // turns a quarter: clockwise for top-to-bottom lines, counterclockwise for bottom-to-top.
  const flowTurn = verticalFlowTurn(member);
  const [cx, cy] = flowTurn === 0 ? [box.cx, box.cy] : [box.cy, box.cx];
  const story = projectWspTextboxStory(
    member,
    { cx, cy },
    resolveSchemeColor,
    resolveStyleMatrixReference
  );
  if (!story) return null;
  const spPr = findDirectChild(member.children, {
    namespaceUri: WPS_NAMESPACE_URI,
    localName: 'spPr',
  });
  const area = spPr ? shapeTextAreaEmu(spPr, geometry.extent, groupFlips) : null;
  const scaleX = Math.abs(geometry.scaleX);
  const scaleY = Math.abs(geometry.scaleY);
  let insets: Insets = area
    ? {
        top: story.insetsEmu.top + Math.round(area.top * scaleY),
        right: story.insetsEmu.right + Math.round(area.right * scaleX),
        bottom: story.insetsEmu.bottom + Math.round(area.bottom * scaleY),
        left: story.insetsEmu.left + Math.round(area.left * scaleX),
      }
    : story.insetsEmu;
  const upright = textStaysUpright(member);
  if (upright && quarterTurned(shapeTurnDegrees)) insets = swappedTextArea(insets, box);
  return {
    cx,
    cy,
    story: Object.freeze({
      ...story,
      insetsEmu: Object.freeze(turnedInsets(insets, flowTurn)),
    }),
    // Group flips and turns carry the shape's turn; the vertical flow turns after them, so
    // top-to-bottom text stays top-to-bottom in a flipped group. Upright text keeps only
    // its flow turn.
    rotationDegrees: upright ? flowTurn : (((shapeTurnDegrees + flowTurn) % 360) + 360) % 360,
  };
}

/** The `w:txbxContent` root of a `wps:wsp`, or null when it holds no story. */
function storyRootOf(wsp: OoxmlElement): OoxmlElement | null {
  const txbx = findDirectChild(wsp.children, {
    namespaceUri: WPS_NAMESPACE_URI,
    localName: 'txbx',
  });
  return txbx
    ? findDirectChild(txbx.children, { namespaceUri: WML_NAMESPACE_URI, localName: 'txbxContent' })
    : null;
}

/** One text box story root of a group, as read-only derivations list it. */
export interface GroupTextboxContent {
  readonly root: OoxmlElement;
  /** Layout lays out none of it: its member is hidden, or its group cannot place it. */
  readonly unplaced?: true;
}

/**
 * The story roots of a group's text box members, in document order, for read-only
 * derivations such as Find and paragraph reads. A bounded read of the group frame and its
 * members, nested and hidden members included. Text that layout lays out none of (a hidden
 * member, a member of a nested group that cannot be placed, or a group whose members do not
 * read) stays listed for paragraph reads, marked `unplaced`, so the selectable story list
 * leaves it out.
 */
export function groupTextboxContents(anchor: OoxmlElement): readonly GroupTextboxContent[] {
  const frame = readDrawingGroupFrame(anchor, { turned: true });
  if (!frame) return [];
  const members = listGroupMembers(frame);
  // Only which members place is read here, so the scale does not matter. A member inside a
  // nested group that cannot be placed lays out no text.
  const placed = new Set(
    flattenGroupMembers(frame, rootGroupSpace(frame, { cx: 0, cy: 0 }, { withTurn: true }))?.map(
      ({ member }) => member
    )
  );
  const contents: GroupTextboxContent[] = [];
  for (const { member: child, hidden } of members) {
    if (child.namespaceUri !== WPS_NAMESPACE_URI || child.localName !== 'wsp') continue;
    if (memberTextRotation(child) === null) continue;
    const root = storyRootOf(child);
    if (root) contents.push(placed.has(child) && !hidden ? { root } : { root, unplaced: true });
  }
  return contents;
}

/**
 * The text box members of a group drawing, in document order.
 *
 * The text of each member lays out whether or not the shape of the member, or another
 * member of the group, paints. A rotated or flipped member lays out upright and records the
 * turn its text takes. Null when no member contributes text.
 */
export function projectGroupTextboxes(
  anchor: OoxmlElement,
  extent: Readonly<{ cx: number; cy: number }>,
  resolveSchemeColor?: ShapeSchemeColorResolver,
  resolveStyleMatrixReference?: ShapeStyleMatrixResolver
): GroupTextboxMembers | null {
  if (extent.cx <= 0 || extent.cy <= 0) return null;
  const frame = readDrawingGroupFrame(anchor, { turned: true });
  if (!frame) return null;
  // The text of a turned group, or of a turned nested group, follows the turns of its space.
  const flattened = flattenGroupMembers(frame, rootGroupSpace(frame, extent, { withTurn: true }));
  if (!flattened) return null;
  const fit = groupFitBounds(flattened);
  const members: GroupTextboxProjection[] = [];
  // `memberIndex` counts as `projectGroupVectorMembers` does (`groupMemberIndex`).
  for (const [memberIndex, { member: child, space }] of flattened.entries()) {
    if (child.namespaceUri !== WPS_NAMESPACE_URI || child.localName !== 'wsp') continue;
    const rotationDegrees = memberTextRotation(child);
    if (rotationDegrees === null) continue;
    const transform = childTransform(child);
    if (!transform) continue;
    // The text lays out in the box the member's shape paints in: a turned member's box maps
    // into the group extent before it turns.
    const place = groupSpacePlacement(
      transform,
      space,
      shapeRotationDegrees(shapeTransformElement(child)) ?? 0
    );
    const boxCx = Math.round(place.extent.cx * place.scaleX);
    const boxCy = Math.round(place.extent.cy * place.scaleY);
    const placed = projectMemberStory(
      child,
      { cx: boxCx, cy: boxCy },
      place,
      turnGroupTextAngle(space, rotationDegrees),
      resolveSchemeColor,
      resolveStyleMatrixReference,
      netGroupFlips(space)
    );
    if (!placed) continue;
    const { cx, cy, story } = placed;
    // The box keeps its size under a turn; its centre moves where the turns take it.
    const centre = turnGroupPoint(space, {
      x: place.offset.x + boxCx / 2,
      y: place.offset.y + boxCy / 2,
    });
    members.push(
      Object.freeze({
        memberNodeId: child.id,
        frameEmu: Object.freeze({
          x: Math.round(centre.x - cx / 2),
          y: Math.round(centre.y - cy / 2),
          cx,
          cy,
        }),
        story,
        rotationDegrees: placed.rotationDegrees,
        ...(fit?.fitting.has(child) ? { fitsText: true as const, memberIndex } : {}),
      })
    );
  }
  if (members.length === 0) return null;
  if (!fit || !members.some((member) => member.fitsText)) {
    return Object.freeze({ members: Object.freeze(members) });
  }
  // A fitting member that lays out no story keeps its authored box.
  let fixedBottom = fit.fixedBottom;
  const projected = new Set(members.map((member) => member.memberNodeId));
  for (const [member, bottom] of fit.fitting) {
    if (!projected.has(member.id)) fixedBottom = Math.max(fixedBottom, bottom);
  }
  return Object.freeze({
    members: Object.freeze(members),
    fixedMembersBottomEmu: Math.round(fixedBottom),
  });
}

/**
 * Whether a member is an upright rectangular `wps:wsp` whose body fits the shape to its text.
 * The fitted box keeps the member's outline and fill on its own edges, so only a rectangle
 * (`a:prstGeom prst="rect"`) fits: any other geometry keeps its authored box.
 */
function fitsShapeToText(member: OoxmlElement): boolean {
  if (member.namespaceUri !== WPS_NAMESPACE_URI || member.localName !== 'wsp') return false;
  if (!storyRootOf(member) || memberTextRotation(member) !== 0) return false;
  if (verticalFlowTurn(member) !== 0) return false;
  const spPr = findDirectChild(member.children, {
    namespaceUri: WPS_NAMESPACE_URI,
    localName: 'spPr',
  });
  const geometry = spPr
    ? findDirectChild(spPr.children, {
        namespaceUri: DRAWINGML_MAIN_NAMESPACE_URI,
        localName: 'prstGeom',
      })
    : null;
  if (!spPr || !geometry || schemaAttributeValue(geometry.attributes, 'prst') !== 'rect')
    return false;
  // A picture fill paints through the group picture, at the member's authored box.
  if (
    findDirectChild(spPr.children, {
      namespaceUri: DRAWINGML_MAIN_NAMESPACE_URI,
      localName: 'blipFill',
    })
  )
    return false;
  const bodyPr = findDirectChild(member.children, {
    namespaceUri: WPS_NAMESPACE_URI,
    localName: 'bodyPr',
  });
  return textBodyAutofit(bodyPr) === 'shape';
}

/** The members that fit their text with their authored bottoms, and every other member's bottom. */
interface GroupFitBounds {
  readonly fitting: ReadonlyMap<OoxmlElement, number>;
  readonly fixedBottom: number;
}

/**
 * The members whose box fits its text, and the bottom of every other member's box, in extent
 * EMU. A member box that fits its text (`a:spAutoFit`, CT_TextShapeAutofit, ECMA-376 Part 1,
 * 21.1.2.1.4) keeps its top and takes the height of its text; the group's displayed size
 * (`wp:extent`, CT_PositiveSize2D, 20.4.2.7) then follows the boxes of its members. A flip
 * keeps a member's box where it is, so a flipped member still counts by its box.
 *
 * Null when the group cannot follow its members: a turned or flipped group, a turned member,
 * or a member whose box does not read. Then every member keeps its authored box.
 */
function groupFitBounds(
  flattened: readonly { readonly member: OoxmlElement; readonly space: GroupSpace }[]
): GroupFitBounds | null {
  const fitting = new Map<OoxmlElement, number>();
  let fixedBottom = 0;
  for (const { member, space } of flattened) {
    if (space.turns?.length) return null;
    const xfrm = shapeTransformElement(member);
    if (xfrm && shapeRotationDegrees(xfrm) !== 0) return null;
    const transform = childTransform(member);
    if (!transform) return null;
    const place = groupSpacePlacement(transform, space, 0);
    const bottom = place.offset.y + place.extent.cy * place.scaleY;
    if (fitsShapeToText(member)) fitting.set(member, bottom);
    else fixedBottom = Math.max(fixedBottom, bottom);
  }
  return fitting.size > 0 ? { fitting, fixedBottom } : null;
}

/** The `groupTextboxes` field of a drawing projection: present only when a member has text. */
export function groupTextboxesField(
  anchor: OoxmlElement,
  extent: Readonly<{ cx: number; cy: number }>,
  painted: Pick<DrawingProjection, 'picture'>,
  ctx: Readonly<{
    resolveSchemeColor?: ShapeSchemeColorResolver;
    resolveStyleMatrixReference?: ShapeStyleMatrixResolver;
  }>
): Pick<DrawingProjection, 'groupTextboxes' | 'groupFixedMembersBottomEmu'> {
  if (painted.picture) return {};
  const projected = projectGroupTextboxes(
    anchor,
    extent,
    ctx.resolveSchemeColor,
    ctx.resolveStyleMatrixReference
  );
  if (!projected) return {};
  return projected.fixedMembersBottomEmu === undefined
    ? { groupTextboxes: projected.members }
    : {
        groupTextboxes: projected.members,
        groupFixedMembersBottomEmu: projected.fixedMembersBottomEmu,
      };
}

/** Whether a projection hosts a text-box story of its own or in a group member. */
export function hostsTextboxStory(projection: DrawingProjection | null | undefined): boolean {
  return !!projection && (projection.textboxStory !== null || !!projection.groupTextboxes);
}
