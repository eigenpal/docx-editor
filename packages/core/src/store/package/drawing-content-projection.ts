// What a drawing paints besides a plain picture: a picture frame, a group picture, vector shapes,
// a text box story, the text of group members, a DrawingML diagram, a chart from its chart part,
// or a drawing canvas.

import type { VectorShapePoint } from './drawing-vector-point.ts';
import { readChartSummary, type DrawingChartSummary } from './chart-summary.ts';
import { readChartexSummary } from './chartex-summary.ts';
import type { DiagramPartResolver } from './diagram-parts.ts';
import { projectDiagram } from './diagram-projection.ts';
import { projectCanvas } from './drawing-canvas-projection.ts';
import { drawingRenderers } from './drawing-renderers.ts';
import { readGroupPicture, type GroupPictureProjection } from './drawing-group-picture.ts';
import {
  projectTextboxStory,
  projectVectorShape,
  type ShapeSchemeColorResolver,
  type ShapeStyleMatrixResolver,
  type TextboxStoryProjection,
  type VectorShapeProjection,
} from './drawing-shape-projection.ts';
import { groupTextboxesField, type GroupTextboxProjection } from './group-textbox-projection.ts';
import { projectPictureFrame, type PictureFrameEffects } from './drawing-picture-frame.ts';
import { projectTextboxChrome } from './drawing-textbox-chrome.ts';
import { readShapePictureFill } from './drawing-shape-picture-fill.ts';
import type { OoxmlElement } from './ooxml-tree.ts';
import type { RelationshipTargetResolver } from './hyperlink.ts';

export interface DrawingContentContext {
  readonly resolveRelationship?: RelationshipTargetResolver;
  readonly resolveSchemeColor?: ShapeSchemeColorResolver;
  readonly resolveStyleMatrixReference?: ShapeStyleMatrixResolver;
  readonly resolveDiagramParts?: DiagramPartResolver;
}

export interface DrawingContentProjection {
  readonly groupPicture: GroupPictureProjection | null;
  /** The group's other picture members, above `groupPicture` in paint order. */
  readonly groupPictureLayers?: readonly GroupPictureProjection[];
  readonly vectorShape: VectorShapeProjection | null;
  readonly textboxStory: TextboxStoryProjection | null;
  readonly groupTextboxes?: readonly GroupTextboxProjection[];
  /** See {@link DrawingProjection.groupFixedMembersBottomEmu}. */
  readonly groupFixedMembersBottomEmu?: number;
  /** Something paints, so an "unsupported graphic" diagnostic no longer applies. */
  readonly paints: boolean;
  /**
   * The node ids of the group members that paint nothing because paint cannot represent them.
   * The other members of the group still paint. Absent when every member paints.
   */
  readonly omittedGroupMembers?: readonly string[];
  /** The title and plot types of a chart, whether it paints or not. */
  readonly chartSummary?: DrawingChartSummary;
  /** A picture's clip ring in the unit square of its extent; see `projectPictureFrame`. */
  readonly pictureClipUnit?: readonly VectorShapePoint[];
  /** A picture's reflection and soft edges; see `projectPictureFrame`. */
  readonly pictureEffects?: PictureFrameEffects;
}

const NOTHING: DrawingContentProjection = Object.freeze({
  groupPicture: null,
  vectorShape: null,
  textboxStory: null,
  paints: false,
});

/**
 * The painted content of a drawing: for a picture, the frame its `pic:spPr` draws around it;
 * otherwise the group picture, shapes, story, diagram, or canvas it holds.
 */
export function projectDrawingContent(
  anchor: OoxmlElement,
  extent: Readonly<{ cx: number; cy: number }>,
  compatibilityMode: boolean,
  picture: OoxmlElement | null,
  ctx: DrawingContentContext
): DrawingContentProjection {
  if (picture) {
    const frame = projectPictureFrame(picture, extent, ctx);
    return {
      ...NOTHING,
      vectorShape: frame.vectorShape,
      ...(frame.clipUnit ? { pictureClipUnit: frame.clipUnit } : {}),
      ...(frame.effects ? { pictureEffects: frame.effects } : {}),
    };
  }
  // A shape filled with a picture paints that picture as a group picture over its extent.
  const pictureFill = readShapePictureFill(anchor, extent);
  if (pictureFill) {
    return {
      groupPicture: pictureFill,
      vectorShape: projectVectorShape(
        anchor,
        extent,
        compatibilityMode,
        ctx.resolveSchemeColor,
        ctx.resolveStyleMatrixReference
      ),
      textboxStory: null,
      paints: true,
    };
  }
  // A group paints the members that paint can represent, in document order. A member that
  // paint cannot represent paints nothing, and `omittedMembers` names it.
  const groupRead = readGroupPicture(anchor, extent);
  const omittedMembers: string[] = [];
  const vectorMembers = projectVectorShape(
    anchor,
    extent,
    compatibilityMode,
    ctx.resolveSchemeColor,
    ctx.resolveStyleMatrixReference,
    groupRead ? new Set(groupRead.pictures.map((picture) => picture.memberNodeId)) : undefined,
    omittedMembers
  );
  const groupPicture = groupRead?.picture ?? null;
  const vectorShape = vectorMembers;
  let chartSummary: DrawingChartSummary | null = null;
  if (!groupPicture && !vectorShape) {
    // Every chart carries its summary, whether it renders, shows a fallback, or a placeholder.
    chartSummary =
      readChartexSummary(anchor, ctx.resolveDiagramParts?.chartex) ??
      readChartSummary(anchor, ctx.resolveDiagramParts?.chart);
    // A chart paints through an installed renderer; without one it keeps its placeholder.
    const diagram =
      projectDiagram(anchor, extent, ctx) ??
      drawingRenderers().chart?.(anchor, extent, {
        resolveChartPart: ctx.resolveDiagramParts?.chart,
        resolveChartexPart: ctx.resolveDiagramParts?.chartex,
        resolveSchemeColor: ctx.resolveSchemeColor,
      });
    const canvas = diagram ? null : projectCanvas(anchor, extent, ctx);
    const artwork = diagram ?? canvas;
    if (artwork) {
      return {
        ...pictureLayers(canvas?.pictures),
        vectorShape: artwork.vectorShape,
        textboxStory: null,
        ...(artwork.groupTextboxes ? { groupTextboxes: artwork.groupTextboxes } : {}),
        paints: true,
        ...(chartSummary ? { chartSummary: { ...chartSummary, shownAs: 'chart' as const } } : {}),
      };
    }
  }
  const textboxStory = projectTextboxStory(
    anchor,
    extent,
    ctx.resolveSchemeColor,
    ctx.resolveStyleMatrixReference
  );
  // A box whose shape needs more than one solid colour paints that shape as vector components.
  const chrome =
    textboxStory && !vectorShape
      ? projectTextboxChrome(
          anchor,
          extent,
          ctx.resolveSchemeColor,
          ctx.resolveStyleMatrixReference
        )
      : null;
  return {
    ...pictureLayers(groupRead?.pictures),
    vectorShape: vectorShape ?? chrome,
    textboxStory: chrome && textboxStory ? { ...textboxStory, chromeByVector: true } : textboxStory,
    ...groupTextboxesField(anchor, extent, { picture: null }, ctx),
    paints: groupPicture !== null || vectorShape !== null,
    ...(chartSummary ? { chartSummary } : {}),
    ...(omittedMembers.length > 0 ? { omittedGroupMembers: Object.freeze(omittedMembers) } : {}),
  };
}

/** Groups and canvases share one paint order for picture and vector layers. */
function pictureLayers(pictures: readonly GroupPictureProjection[] | undefined) {
  return {
    groupPicture: pictures?.[0] ?? null,
    ...(pictures && pictures.length > 1
      ? { groupPictureLayers: Object.freeze(pictures.slice(1)) }
      : {}),
  };
}

/** The picture with what its frame gives it: a clip ring for its geometry, and its effects. */
export function withPictureClip<P extends object>(
  picture: P | null,
  content: DrawingContentProjection
):
  | (P & {
      readonly clipUnit?: readonly VectorShapePoint[];
      readonly frameEffects?: PictureFrameEffects;
    })
  | null {
  if (!picture || (!content.pictureClipUnit && !content.pictureEffects)) return picture;
  return {
    ...picture,
    ...(content.pictureClipUnit ? { clipUnit: content.pictureClipUnit } : {}),
    ...(content.pictureEffects ? { frameEffects: content.pictureEffects } : {}),
  };
}
