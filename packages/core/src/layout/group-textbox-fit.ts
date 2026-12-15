// A drawing group whose text box members fit their text.
//
// A `wps:wsp` member whose body carries `a:spAutoFit` (CT_TextShapeAutofit, ECMA-376 Part 1,
// 21.1.2.1.4) is sized to contain its text, as a top-level text box is: its box keeps its top
// and takes the height of its story. The group (`wpg:wgp`, CT_WordprocessingGroup, 20.4.2.39)
// then displays at the bounds of its members, so its displayed size (`wp:extent`,
// CT_PositiveSize2D, 20.4.2.7) grows or shrinks with the fitted members, and text wraps around
// that size (`wp:wrapTopAndBottom`, CT_WrapTopBottom, 20.4.2.20, and the other wrap modes).
//
// The group keeps its child-to-extent scale: only the bottom of the extent moves, every other
// member keeps its place and size, and the fitted member's own outline and fill follow its box.

import { transformPath } from '../store/package/drawing-vector-point.ts';
import type {
  DrawingProjection,
  GroupPictureProjection,
} from '../store/package/drawing-projection.ts';
import { transformComponent } from '../store/package/drawing-group-transform.ts';
import { MAX_EMU } from '../store/package/drawing-shape-readers.ts';
import type { GroupTextboxProjection } from '../store/package/group-textbox-projection.ts';
import type {
  VectorShapeComponent,
  VectorShapeProjection,
} from '../store/package/drawing-shape-projection.ts';
import { memberProjection } from './group-textbox-layout.ts';
import type { TextboxStoryLayouter } from './inline-textbox-flow.ts';

const EMU_PER_POINT = 12_700;

/** A fitted member's box: its top and authored height, and the height its text gives it. */
interface FittedMember {
  readonly top: number;
  readonly authoredHeight: number;
  readonly fittedHeight: number;
}

/** The components of each fitted member, stretched from its authored box to its fitted box. */
function fittedVectorShape(
  shape: VectorShapeProjection,
  fitted: ReadonlyMap<number, FittedMember>,
  extentEmu: Readonly<{ cx: number; cy: number }>
): VectorShapeProjection {
  const components: VectorShapeComponent[] = shape.components.map((component) => {
    // `groupMemberIndex` and `memberIndex` both count `flattenGroupMembers` in order
    // (drawing-group-member-index.test.ts holds the two walks together).
    const member =
      component.groupMemberIndex === undefined ? undefined : fitted.get(component.groupMemberIndex);
    if (!member || member.authoredHeight <= 0) return component;
    const scale = member.fittedHeight / member.authoredHeight;
    return transformComponent(component, { x: 0, y: member.top * (1 - scale) }, 1, scale);
  });
  return Object.freeze({
    ...shape,
    extentEmu: Object.freeze({ ...extentEmu }),
    subpathsEmu: components.flatMap((component) => component.subpathsEmu),
    components: Object.freeze(components),
  });
}

/**
 * The group drawing with its fitted text box members at the height of their text, and its
 * extent at the bottom of its members. The same projection when no member fits its text, when
 * there is no story layouter, or when nothing changes size.
 */
export function fitGroupTextboxes(
  projection: DrawingProjection,
  layout: TextboxStoryLayouter | undefined
): DrawingProjection {
  const members = projection.groupTextboxes;
  const fixedBottom = projection.groupFixedMembersBottomEmu;
  if (!members || fixedBottom === undefined || !layout) return projection;
  // Fitted members by their position among the group's members.
  const fitted = new Map<number, FittedMember>();
  let bottom = fixedBottom;
  let authoredBottom = fixedBottom;
  // `fixedBottom` already holds every member that keeps its box, by its own box; only the
  // members that fit their text add their authored and fitted bottoms here.
  for (const member of members) {
    if (!member.fitsText || member.memberIndex === undefined) continue;
    const { y, cy } = member.frameEmu;
    authoredBottom = Math.max(authoredBottom, y + cy);
    const fittedPt = layout(memberProjection(projection, member))?.extentHeight;
    const height =
      fittedPt !== undefined && Number.isFinite(fittedPt) && fittedPt > 0
        ? Math.round(fittedPt * EMU_PER_POINT)
        : cy;
    if (height !== cy) {
      fitted.set(member.memberIndex, { top: y, authoredHeight: cy, fittedHeight: height });
    }
    bottom = Math.max(bottom, y + height);
  }
  // Only a member whose fitted height differs moves the group: otherwise it keeps its extent.
  if (fitted.size === 0) return projection;
  // The extent moves by as much as the members' bottom moves, so space the extent keeps below
  // its members (a hidden member, or a margin) stays. It stays within the EMU bound of reads.
  const cy = Math.min(
    MAX_EMU,
    Math.max(1, Math.round(projection.extentEmu.cy + bottom - authoredBottom))
  );
  const extentEmu = Object.freeze({ cx: projection.extentEmu.cx, cy });
  const groupTextboxes: readonly GroupTextboxProjection[] = Object.freeze(
    members.map((member) => {
      const fit = member.memberIndex === undefined ? undefined : fitted.get(member.memberIndex);
      return fit
        ? Object.freeze({
            ...member,
            frameEmu: Object.freeze({ ...member.frameEmu, cy: fit.fittedHeight }),
          })
        : member;
    })
  );
  // A picture's clip ring is in the unit square of the extent: it keeps its place in EMU.
  const ringScale = projection.extentEmu.cy / cy;
  const keepRing = <P extends GroupPictureProjection>(picture: P): P =>
    picture.clipUnit
      ? Object.freeze({
          ...picture,
          clipUnit: Object.freeze(
            transformPath(picture.clipUnit, (point) => ({
              x: point.x,
              y: point.y * ringScale,
            })).map((point) => Object.freeze(point))
          ),
        })
      : picture;
  return Object.freeze({
    ...projection,
    extentEmu,
    groupTextboxes,
    // The fitted group is placed: nothing fits it again.
    groupFixedMembersBottomEmu: undefined,
    vectorShape: projection.vectorShape
      ? fittedVectorShape(projection.vectorShape, fitted, extentEmu)
      : null,
    groupPicture: projection.groupPicture ? keepRing(projection.groupPicture) : null,
    ...(projection.groupPictureLayers
      ? { groupPictureLayers: Object.freeze(projection.groupPictureLayers.map(keepRing)) }
      : {}),
  });
}
