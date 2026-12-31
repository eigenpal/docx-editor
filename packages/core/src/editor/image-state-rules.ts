// Selected-image rules shared by the image commands and the snapshot: value equality of the
// selected image, and the refusal for a chart.
//
// A chart is no picture, whether the page draws it, shows the fallback saved beside it in
// `mc:AlternateContent`, or shows a placeholder. A bare chart drawing takes the frame edits:
// size, position, wrap and alt text. Cropping, replacing, turning or bordering it as a
// picture refuse, and a wrapped chart refuses every edit but delete, which would change one
// branch alone. Delete removes the whole chart (`store/store/tree-op-chart-drawing.ts`).
// A DrawingML diagram takes the same frame edits as a bare chart, and a resize also rescales
// its saved drawing part (`store/store/tree-package-diagram-frame.ts`).

import type { EditorCommand, ExecResult, SelectedImageState } from '../contracts/editor.ts';
import type { DrawingLocks, DrawingProjection } from '../store/package/drawing-projection.ts';
import { chartDrawingOf, chartFrameEdit } from '../store/store/tree-op-chart-drawing.ts';
import { chartDrawingLocks, validateDrawingOp } from '../store/store/tree-op-drawings.ts';
import type { PictureContentOp } from '../store/store/drawing-picture-edit.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { diagramDrawingOf } from '../store/store/tree-op-diagram-drawing.ts';
import { diagramDrawingPartShared } from '../store/package/diagram-frame.ts';
import type { InlineDrawingRecord } from '../layout/drawing-layout.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { objectFrameLocks } from './inline-object-resize.ts';
import { partOfNodeId } from './surface-scope.ts';

/**
 * The engine's reason for a refused picture command on a chart. Adapters translate it through
 * `DISABLED_REASON_KEYS` in `@docx-editor.dev/i18n`, so the two sentences must stay the same.
 */
export const CHART_DRAWING_REASON =
  'this drawing is a chart; only delete applies, and it removes the whole chart';

/**
 * The engine's reason for a picture-only command on a chart that takes frame edits. Adapters
 * translate it through `DISABLED_REASON_KEYS` in `@docx-editor.dev/i18n`.
 */
export const CHART_FRAME_REASON =
  'this drawing is a chart; only its size, position, wrap and alt text change';

/**
 * The engine's reason for a picture-only command on a DrawingML diagram. Adapters translate it
 * through `DISABLED_REASON_KEYS` in `@docx-editor.dev/i18n`.
 */
export const DIAGRAM_FRAME_REASON =
  'this drawing is a diagram; only its size, position, wrap and alt text change';

/**
 * The engine's reason for a replacement, crop, turn or flip of a picture that takes none: a
 * picture from `mc:Fallback`, or one without the element that holds the value. Adapters
 * translate it through `DISABLED_REASON_KEYS` in `@docx-editor.dev/i18n`.
 */
export const PICTURE_CONTENT_REASON =
  'this picture stands in for other content; only its size, position, wrap and alt text change';

/**
 * The engine's reason for a turn or flip of a picture that takes other picture edits, but has no
 * transform to write. Adapters translate it through `DISABLED_REASON_KEYS` in
 * `@docx-editor.dev/i18n`.
 */
export const PICTURE_TRANSFORM_REASON = 'this picture cannot be turned or flipped';

const NO_CROP = { left: 0, top: 0, right: 0, bottom: 0 } as const;
const contentAnswers = new WeakMap<OoxmlPart, Map<string, boolean>>();

/**
 * Whether the store has no picture content that `op` can change in the picture `drawingNodeId`.
 * The store answers, so `can()` and the write agree. A part is immutable, so its answer holds
 * until an edit makes a new part; the selected image is read on every snapshot.
 */
export function pictureContentFixed(
  surface: PaginatedSurface,
  drawingNodeId: string,
  op: PictureContentOp
): boolean {
  const part = partOfNodeId(surface.session, drawingNodeId) ?? surface.session.part();
  let answers = contentAnswers.get(part);
  if (!answers) contentAnswers.set(part, (answers = new Map()));
  const key = `${op}:${drawingNodeId}`;
  let fixed = answers.get(key);
  if (fixed === undefined) {
    const refusal = validateDrawingOp(
      part,
      op === 'cropDrawing'
        ? { op, drawingNodeId, crop: NO_CROP }
        : op === 'transformDrawing'
          ? { op, drawingNodeId, action: 'rotateCW' }
          : { op, drawingNodeId, relationshipId: 'rId1' }
    );
    fixed = refusal === 'not-a-picture-drawing';
    answers.set(key, fixed);
  }
  return fixed;
}

/**
 * Whether `drawingNodeId` names a picture whose image the store can replace. A picture with a
 * resize lock counts: the replacement then refuses with the lock as its reason.
 */
export function pictureReplaceable(
  session: PaginatedSurface['session'],
  drawingNodeId: string
): boolean {
  const refusal = validateDrawingOp(partOfNodeId(session, drawingNodeId) ?? session.part(), {
    op: 'replaceDrawingResource',
    drawingNodeId,
    relationshipId: 'rId1',
  });
  return refusal === null || refusal === 'drawing-locked';
}

/** The op with which `command` changes the picture itself, or null when it changes the frame. */
function pictureContentOpOf(command: EditorCommand): PictureContentOp | null {
  if (command.type === 'replaceImage') return 'replaceDrawingResource';
  if (command.type === 'transformImage') return 'transformDrawing';
  return command.type === 'setImageProperties' && command.crop !== undefined ? 'cropDrawing' : null;
}

/** Whether `drawingNodeId` names a chart: drawn, shown by its saved fallback, or a placeholder. */
export function isChartDrawing(surface: PaginatedSurface, drawingNodeId: string): boolean {
  // A pure read: `partOfNodeId`, never `partFor`, which would retain a story store.
  const part = partOfNodeId(surface.session, drawingNodeId) ?? surface.session.part();
  return chartDrawingOf(part, drawingNodeId) !== null;
}

/**
 * Whether `drawingNodeId` names a chart, and the locks that gate it. A chart's locks come
 * from its chart drawing in every state, as the store reads them for its delete, so `can()`
 * answers what the command does; any other drawing reads its own.
 */
export function drawingGate(
  surface: PaginatedSurface,
  drawingNodeId: string,
  projection: DrawingProjection
): { readonly chart: ChartGate; readonly locks: DrawingLocks } {
  const part = partOfNodeId(surface.session, drawingNodeId) ?? surface.session.part();
  if (projection.legacyGraphic) {
    const locks = objectFrameLocks(surface.session, surface.editingMode(), drawingNodeId);
    if (locks) return { chart: 'none', locks };
  }
  const diagram = diagramDrawingOf(part, drawingNodeId);
  if (diagram) {
    // A saved drawing that another diagram shares cannot rescale, so the frame cannot resize.
    const pkg = surface.session.currentPackage();
    const shared = diagramDrawingPartShared(pkg, part.name, diagram);
    return {
      chart: 'frame',
      locks: shared ? { ...projection.locks, resize: true } : projection.locks,
    };
  }
  const target = chartDrawingOf(part, drawingNodeId);
  if (!target) return { chart: 'none', locks: projection.locks };
  return {
    chart: chartFrameEdit(target, 'resizeDrawing') ? 'frame' : 'locked',
    locks: chartDrawingLocks(target.chartDrawing) ?? projection.locks,
  };
}

/**
 * What a drawing is to the image commands: no chart, a chart or diagram that takes frame
 * edits, or a chart that takes only delete.
 */
export type ChartGate = 'none' | 'frame' | 'locked';

/** Whether `command` changes more than a chart's frame: size, position, wrap and alt text. */
function changesChartGraphic(command: EditorCommand): boolean {
  if (command.type === 'replaceImage' || command.type === 'transformImage') return true;
  if (command.type !== 'setImageProperties') return false;
  return (
    command.crop !== undefined ||
    command.resetToNaturalSize === true ||
    command.borderWidthEmu !== undefined ||
    command.borderColor !== undefined
  );
}

/**
 * The refusal of an image command on a chart, or null. A wrapped chart refuses all but
 * delete; a bare one refuses only what changes more than its frame.
 */
export function chartDrawingRefusal(
  surface: PaginatedSurface,
  command: EditorCommand,
  drawingNodeId: string
): ExecResult | null {
  if (command.type === 'deleteImage') return null;
  const part = partOfNodeId(surface.session, drawingNodeId) ?? surface.session.part();
  if (diagramDrawingOf(part, drawingNodeId)) {
    if (!changesChartGraphic(command)) return null;
    return { ok: false, code: 'unsupported', reason: DIAGRAM_FRAME_REASON };
  }
  const target = chartDrawingOf(part, drawingNodeId);
  if (!target) return null;
  if (!chartFrameEdit(target, 'resizeDrawing'))
    return { ok: false, code: 'unsupported', reason: CHART_DRAWING_REASON };
  if (!changesChartGraphic(command)) return null;
  return { ok: false, code: 'unsupported', reason: CHART_FRAME_REASON };
}

/**
 * The refusal of an image command that changes the picture itself, when the store has nothing to
 * change in it ({@link pictureContentFixed}) or a resize lock holds the image, or null. A drawing
 * that shows no picture has its own rules, so this gives null for it.
 */
export function pictureContentRefusal(
  surface: PaginatedSurface,
  command: EditorCommand,
  projection: DrawingProjection | null
): ExecResult | null {
  const op = pictureContentOpOf(command);
  if (!op || !projection?.picture) return null;
  const id = projection.drawingNodeId;
  if (!pictureContentFixed(surface, id, op))
    return op === 'replaceDrawingResource' && projection.locks.resize
      ? { ok: false, code: 'locked', reason: 'the drawing is locked' }
      : null;
  const turnOnly = op === 'transformDrawing' && !pictureContentFixed(surface, id, 'cropDrawing');
  const reason = turnOnly ? PICTURE_TRANSFORM_REASON : PICTURE_CONTENT_REASON;
  return { ok: false, code: 'unsupported', reason };
}

export function imageContextEqual(
  a: SelectedImageState | null,
  b: SelectedImageState | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.widthEmu === b.widthEmu &&
    a.heightEmu === b.heightEmu &&
    a.crop.left === b.crop.left &&
    a.crop.top === b.crop.top &&
    a.crop.right === b.crop.right &&
    a.crop.bottom === b.crop.bottom &&
    a.rotationDegrees === b.rotationDegrees &&
    a.wrap === b.wrap &&
    a.name === b.name &&
    a.title === b.title &&
    a.description === b.description &&
    a.hyperlink === b.hyperlink &&
    a.hidden === b.hidden &&
    a.resourceStatus === b.resourceStatus &&
    a.canResize === b.canResize &&
    a.canMove === b.canMove &&
    a.canChangeWrap === b.canChangeWrap &&
    a.canCrop === b.canCrop &&
    a.locks.select === b.locks.select &&
    a.locks.move === b.locks.move &&
    a.locks.resize === b.locks.resize &&
    a.locks.changeAspect === b.locks.changeAspect &&
    (a.position?.mode ?? 'frame') === (b.position?.mode ?? 'frame') &&
    (a.position?.horizontalEmu ?? null) === (b.position?.horizontalEmu ?? null) &&
    (a.position?.verticalEmu ?? null) === (b.position?.verticalEmu ?? null) &&
    (a.position?.relativeToH ?? null) === (b.position?.relativeToH ?? null) &&
    (a.position?.relativeToV ?? null) === (b.position?.relativeToV ?? null) &&
    (a.intrinsic?.pixelWidth ?? null) === (b.intrinsic?.pixelWidth ?? null) &&
    (a.intrinsic?.pixelHeight ?? null) === (b.intrinsic?.pixelHeight ?? null) &&
    (a.intrinsic?.dpiX ?? null) === (b.intrinsic?.dpiX ?? null) &&
    (a.intrinsic?.dpiY ?? null) === (b.intrinsic?.dpiY ?? null) &&
    a.memberId === b.memberId &&
    shapeFormatEqual(a.shapeFormat, b.shapeFormat)
  );
}

function shapeFormatEqual(
  a: SelectedImageState['shapeFormat'],
  b: SelectedImageState['shapeFormat']
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.fill.type === b.fill.type &&
    a.fill.color === b.fill.color &&
    a.fill.transparency === b.fill.transparency &&
    a.outline.visible === b.outline.visible &&
    a.outline.color === b.outline.color &&
    a.outline.widthPt === b.outline.widthPt &&
    a.outline.dash === b.outline.dash &&
    themeEqual(a.fill.theme, b.fill.theme) &&
    themeEqual(a.outline.theme, b.outline.theme)
  );
}

type ThemeColor = NonNullable<SelectedImageState['shapeFormat']>['fill']['theme'];

/** Whether two theme colours agree; a theme reference and an RGB of the same colour differ. */
const themeEqual = (a: ThemeColor, b: ThemeColor): boolean =>
  a === b || (!!a && !!b && a.name === b.name && a.shift === b.shift);

/** The pixel size and resolution of a picture that has loaded, or null. */
export function intrinsicOf(record: {
  readonly resource: InlineDrawingRecord['resource'];
}): SelectedImageState['intrinsic'] {
  const resource = record.resource;
  if (resource.kind !== 'ready') return null;
  return Object.freeze({
    pixelWidth: resource.pixelWidth,
    pixelHeight: resource.pixelHeight,
    dpiX: resource.dpiX,
    dpiY: resource.dpiY,
  });
}

/** The refusal of a resize of a turned shape. Adapters translate it through `DISABLED_REASON_KEYS`. */
export const TURNED_SHAPE_RESIZE_REASON = 'a turned shape cannot be resized';

/**
 * Why `setImageProperties` cannot set this size on the selected drawing, or null. A size is a
 * positive finite EMU count; the flat axis of a straight line stays 0, so the line keeps its
 * direction. A
 * drawing that takes no size is refused: a turned shape (`a:xfrm/@rot`, CT_Transform2D,
 * ECMA-376 Part 1, 20.1.7.6) without a resize lock for its turn, anything else as locked.
 */
export function imageSizeRefusal(
  command: { readonly widthEmu?: number; readonly heightEmu?: number },
  image: SelectedImageState
): ExecResult | null {
  for (const [axis, value, current] of [
    ['widthEmu', command.widthEmu, image.widthEmu],
    ['heightEmu', command.heightEmu, image.heightEmu],
  ] as const) {
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < 0 || (value === 0 && current !== 0))
      return { ok: false, code: 'invalidArgs', reason: `${axis} must be a positive finite number` };
    if (current === 0 && value !== 0)
      return { ok: false, code: 'invalidArgs', reason: `${axis} stays 0 on a straight line` };
  }
  if ((command.widthEmu === undefined && command.heightEmu === undefined) || image.canResize)
    return null;
  // A turned picture resizes (`canResize`), so a turned drawing that does not, and that no
  // lock, content lock or hidden state holds (`canMove`), is a shape held by its turn.
  return image.rotationDegrees !== 0 && !image.locks.resize && image.canMove && !image.hidden
    ? { ok: false, code: 'unsupported', reason: TURNED_SHAPE_RESIZE_REASON }
    : { ok: false, code: 'locked', reason: 'the drawing is locked' };
}
