import { partOfNodeId } from './surface-scope.ts';
import type { EditorPointPosition } from '../contracts/editor-drop.ts';
import type { Editor, ExecResult } from '../contracts/editor.ts';
import type { SemanticPosition } from '../layout/semantic-interaction.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';

/** The reason for a change inside a data-bound content control (`w:dataBinding`, 17.5.2.6). */
export const INSERT_BOUND_REASON = 'this content is bound to data and cannot change';

/** Suggesting mode, a picture or an object in a tracked move destination (`w:moveTo`, 17.13.5.25). */
export const MOVE_DESTINATION_REASON =
  'suggesting mode cannot propose a replacement inside a tracked move; replace it in editing mode';

/** Suggesting mode, a picture or an object in a picture content control (`w:picture`, 17.5.2.24). */
export const PICTURE_CONTROL_REASON =
  'a picture content control holds one picture, so suggesting mode cannot propose a replacement';

/** A picture whose bytes do not decode as a supported image. */
export const INVALID_PICTURE_REASON = 'the picture is not a valid image of a supported type';
/** A preview picture whose bytes do not decode as a supported image. */
export const INVALID_PREVIEW_REASON = 'the preview is not a valid picture of a supported type';
/** An image command during input composition. */
export const COMPOSING_REASON = 'text is being composed; try again after it ends';

/** The reason for a picture insert whose target the document no longer has. */
export const STALE_INSERT_TARGET_REASON = 'the insert target is stale; insert the image again';

interface PointIdentity {
  readonly surface: PaginatedSurface;
  readonly revision: number;
  readonly scope: string;
  readonly mode: string;
  readonly mount: number;
}

const mounts = new WeakMap<PaginatedSurface, number>();

/** Mounted geometry cannot remain an asynchronous target after a move or detach. */
export function invalidatePointTargets(surface: PaginatedSurface): void {
  mounts.set(surface, (mounts.get(surface) ?? 0) + 1);
}

const identities = new WeakMap<EditorPointPosition, PointIdentity>();
/** Points captured at the selected drawing, as the image-file paste lane captures them. */
const selectedDrawingPoints = new WeakSet<EditorPointPosition>();

/** Mark a captured point as the selected drawing's: an insert there acts on that selection. */
export function markSelectedDrawingPoint(position: EditorPointPosition): EditorPointPosition {
  selectedDrawingPoints.add(position);
  return position;
}

/** Whether a captured point names the selected drawing (`markSelectedDrawingPoint`). */
export function isSelectedDrawingPoint(position: EditorPointPosition): boolean {
  return selectedDrawingPoints.has(position);
}

/** Geometry and selection helpers for the mounted browser host. */
export function createEditorPointMembers(
  readSurface: () => PaginatedSurface | null,
  mounted: () => boolean
): Pick<Editor, 'relayout' | 'positionAtPoint' | 'retainSelection' | 'releaseSelection'> {
  return {
    relayout(options) {
      // Reading layout flushes pending commits and publishes through the surface scheduler.
      void options?.sync;
      readSurface()?.layout();
    },
    positionAtPoint(x, y) {
      const surface = readSurface();
      if (!mounted() || !surface) return null;
      const point = surface.pointAt(x, y);
      return point ? capturePointPosition(surface, point.hit.position) : null;
    },
    retainSelection: () => (mounted() ? (readSurface()?.retainSelection() ?? null) : null),
    releaseSelection: (pin) => readSurface()?.releaseSelection(pin),
  };
}

/** Capture the source identity before a host reads a dropped file asynchronously. */
export function capturePointPosition(
  surface: PaginatedSurface,
  position: SemanticPosition
): EditorPointPosition {
  const target = Object.freeze({
    part: (partOfNodeId(surface.session, position.paragraphId) ?? surface.session.part()).name,
    paragraphId: position.paragraphId,
    offset: position.offset,
  });
  identities.set(target, {
    surface,
    revision: surface.session.packageRevision(),
    scope: JSON.stringify(surface.activeScope()),
    mode: surface.editingMode(),
    mount: mounts.get(surface) ?? 0,
  });
  return target;
}

/** The captured target remains valid only in its original document revision and story. */
export function pointTargetRefusal(
  surface: PaginatedSurface,
  position: EditorPointPosition
): Exclude<ExecResult, { ok: true }> | null {
  const identity = identities.get(position);
  if (
    !identity ||
    identity.surface !== surface ||
    identity.mount !== (mounts.get(surface) ?? 0) ||
    identity.revision !== surface.session.packageRevision()
  ) {
    return {
      ok: false,
      code: 'notFound',
      reason: STALE_INSERT_TARGET_REASON,
    };
  }
  if (
    identity.scope !== JSON.stringify(surface.activeScope()) ||
    identity.mode !== surface.editingMode()
  ) {
    return { ok: false, code: 'notFound', reason: 'the insert target story is no longer active' };
  }
  return null;
}
