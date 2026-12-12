// Embedded object replacement, and the tracked picture replacement, for the paginated surface.
//
// The preview bytes pass the same decode gate a picture does before anything is written. The
// write itself is one synchronous commit through the surface's commit path, so layout and paint
// refresh at once, the collaboration actor mints the new ids, and a history group the host binds
// around `bind` takes the write as one of its frames.
//
// Viewing refuses. Suggesting proposes the replacement as a deletion of the old run and an
// insertion of the new one; it never turns tracking off to let an edit through.

import type { TreeApplyResult, TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { StoryScope } from '@docx-editor.dev/core/store';
import type { HistoryGroup } from '../store/store/history-group.ts';
import type { ImageDecodePort, SupportedImageMime } from '../store/package/image-resources.ts';
import { validateEmbeddedImageForCommit } from '../store/package/drawing-package-edit.ts';
import { isEmbeddedObjectData } from '../store/package/embedded-object-package.ts';
import type { ImageIntentResult } from '../store/store/tree-package-images.ts';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';
import type { SemanticSelection } from '../layout/semantic-interaction.ts';
import { unitOf } from '../store/store/tree-package-embedded-objects.ts';
import { partOfNodeId } from './surface-scope.ts';

/** What a host asks a surface to write into one embedded object. */
export interface SurfaceEmbeddedObjectReplacement {
  /** The node id of the object's `w:object`, `w:pict`, or run-level `mc:AlternateContent`. */
  readonly drawingNodeId: string;
  /** The new preview picture. Its bytes must decode as `mime`. */
  readonly preview: { readonly data: Uint8Array; readonly mime: SupportedImageMime };
  /** The new data, of the old part's storage: an OLE compound file or a ZIP package. */
  readonly data: Uint8Array;
  /** The new `ProgID`. Omitted keeps the current one. */
  readonly progId?: string;
  /** The new displayed width in points. Omitted keeps the displayed size. */
  readonly widthPoints?: number;
  /** The new displayed height in points. Omitted keeps the displayed size. */
  readonly heightPoints?: number;
  /** The new original width (`w:dxaOrig`) in points. Omitted keeps it. */
  readonly originalWidthPoints?: number;
  /** The new original height (`w:dyaOrig`) in points. Omitted keeps it. */
  readonly originalHeightPoints?: number;
}

/** How a surface replacement commits. */
export interface SurfaceReplacementOptions {
  /** The story that holds the target. */
  readonly scope: StoryScope;
  /** False when the target moved while the bytes were checked: nothing is written. */
  readonly commitGuard?: () => boolean;
  /** The package revision the caller read. A different revision at commit refuses the write. */
  readonly expectedPackageRevision?: number;
  /**
   * Whether a proposal moves the caret to the copy, read inside the commit so undo and redo
   * restore it. Default: true.
   */
  readonly selectCopy?: () => boolean;
  /** Wraps the synchronous write, for example in a history group. Default: runs it. */
  readonly bind?: (write: () => ImageIntentResult) => ImageIntentResult;
}

/** The embedded object operations of the paginated surface. */
export interface SurfaceEmbeddedObjectOps {
  /**
   * Replace an object's preview and data as one undo step: in place in editing mode, or as a
   * tracked deletion and insertion in suggesting mode. A mode change before the write refuses it.
   */
  replaceEmbeddedObject(
    input: SurfaceEmbeddedObjectReplacement,
    options: SurfaceReplacementOptions
  ): Promise<ImageIntentResult>;
  /** Propose new bytes for a picture as a tracked deletion and insertion. Suggesting only. */
  replaceImageTracked(
    drawingNodeId: string,
    bytes: Uint8Array,
    mime: SupportedImageMime,
    options: SurfaceReplacementOptions
  ): Promise<ImageIntentResult>;
}

/** A replacement whose editing mode changed between the call and the write. */
export const MODE_CHANGED_REASON = 'the editing mode changed; run the command again';

const VIEWING_REFUSAL = 'the document is open for viewing';
const TRACKED_AUTHOR_REFUSAL = 'tracked changes need a non-empty author';

export function createEmbeddedObjectOps(deps: {
  session: TreeDocxSessionView;
  commit: (
    run: () => TreeApplyResult | boolean,
    selectionAfter?: () => SemanticSelection | null,
    options?: { readonly selectsDrawing?: boolean }
  ) => void;
  editingMode: () => SurfaceEditingMode;
  author: () => string | undefined;
  trackedDate: () => string;
  decodePort: () => ImageDecodePort;
  actorId: () => string | undefined;
  historyGroup: () => HistoryGroup | undefined;
  /**
   * Run a write in the editor's field-result mode. The write follows a decode await, which
   * leaves the mode behind, and field results change the paragraph offsets the swap uses.
   */
  inFieldScope: <T>(run: () => T) => T;
}): SurfaceEmbeddedObjectOps {
  /** The tracked attribution in suggesting mode, null in editing, or a refusal. */
  const attribution = () => {
    const mode = deps.editingMode();
    if (mode === 'view') return VIEWING_REFUSAL;
    if (mode !== 'suggest') return null;
    const author = deps.author();
    return author ? { author, date: deps.trackedDate() } : TRACKED_AUTHOR_REFUSAL;
  };
  const refusal = (detail: string): ImageIntentResult => ({
    ok: false,
    reason: 'invalidArgs',
    detail,
  });
  type Revision = { author: string; date: string } | null;
  /** The mode and attribution at the call, read before the decode await. */
  const startOf = () => {
    const revision = attribution();
    return typeof revision === 'string' ? revision : { mode: deps.editingMode(), revision };
  };
  /**
   * Commit `lane` through the surface, inside `bind`, once the target still stands. It writes
   * with the attribution read before the decode await. A mode change during the decode
   * refuses the write as stale, as the in-place picture lane does: an in-place write never
   * lands in suggesting mode, and a proposal never lands in editing mode.
   */
  const write = (
    options: SurfaceReplacementOptions,
    start: { readonly mode: SurfaceEditingMode; readonly revision: Revision },
    lane: (revision: Revision) => ImageIntentResult
  ): ImageIntentResult => {
    const { mode, revision } = start;
    const run = (): ImageIntentResult => {
      // The mode check runs first, so a mode change reports itself, not a new mode's refusal.
      if (deps.editingMode() !== mode) return refusal('editing-mode-changed');
      if (options.commitGuard?.() === false) return refusal('stale drawing selection');
      let result: ImageIntentResult = refusal('the replacement was refused');
      deps.commit(
        () => {
          result = lane(revision);
          return {
            committed: result.ok,
            rejected: !result.ok,
            opCount: result.ok ? 1 : 0,
            ...(result.ok ? {} : { reason: result.detail ?? result.reason }),
          };
        },
        // A proposal moves the caret to the copy inside the commit, so undo and redo restore
        // it there, never on the struck original.
        () =>
          revision && result.ok && (options.selectCopy?.() ?? true)
            ? copyCaret(result.drawingNodeId)
            : null,
        { selectsDrawing: true }
      );
      return result;
    };
    return deps.inFieldScope(() => (options.bind ? options.bind(run) : run()));
  };
  /** The caret that selects the proposed copy `nodeId`, or null. */
  const copyCaret = (nodeId: string | undefined): SemanticSelection | null => {
    const part = nodeId ? partOfNodeId(deps.session, nodeId) : null;
    const unit = part ? unitOf(part, nodeId!, '') : null;
    if (!unit) return null;
    // After the copy: its start is also the end of the struck original, which a caret there
    // would select first.
    const point = { paragraphId: unit.paragraphId, offset: unit.end };
    return { anchor: point, head: point };
  };
  const transactOptions = (options: SurfaceReplacementOptions) => {
    const actorId = deps.actorId();
    const historyGroup = deps.historyGroup();
    const expected = options.expectedPackageRevision;
    return {
      ...(actorId ? { actorId } : {}),
      ...(historyGroup !== undefined ? { historyGroup } : {}),
      ...(expected !== undefined ? { expectedPackageRevision: expected } : {}),
    };
  };
  const checkedPreview = async (bytes: Uint8Array, mime: SupportedImageMime) => {
    const validated = await validateEmbeddedImageForCommit(deps.decodePort(), bytes, mime);
    return validated.ok ? validated.bytes : 'invalid-image';
  };
  return {
    async replaceEmbeddedObject(input, options) {
      // Copied before the await, so a caller that reuses its buffer cannot change what lands.
      const data = new Uint8Array(input.data);
      if (!isEmbeddedObjectData(data)) return refusal('embedded-object-invalid-data');
      const start = startOf();
      if (typeof start === 'string') return refusal(start);
      const preview = await checkedPreview(input.preview.data, input.preview.mime);
      if (typeof preview === 'string') return refusal(preview);
      return write(options, start, (revision) =>
        deps.session.embeddedObjects().replace(
          options.scope,
          {
            drawingNodeId: input.drawingNodeId,
            preview: { bytes: preview, mime: input.preview.mime },
            data,
            ...(input.progId !== undefined ? { progId: input.progId } : {}),
            ...(input.widthPoints !== undefined ? { widthPoints: input.widthPoints } : {}),
            ...(input.heightPoints !== undefined ? { heightPoints: input.heightPoints } : {}),
            ...(input.originalWidthPoints !== undefined
              ? { originalWidthPoints: input.originalWidthPoints }
              : {}),
            ...(input.originalHeightPoints !== undefined
              ? { originalHeightPoints: input.originalHeightPoints }
              : {}),
            ...(revision ? { revision } : {}),
          },
          transactOptions(options)
        )
      );
    },
    async replaceImageTracked(drawingNodeId, bytes, mime, options) {
      if (deps.editingMode() !== 'suggest') return refusal('suggesting mode is not on');
      const start = startOf();
      if (typeof start === 'string') return refusal(start);
      const preview = await checkedPreview(bytes, mime);
      if (typeof preview === 'string') return refusal(preview);
      return write(options, start, (revision) =>
        revision
          ? deps.session
              .embeddedObjects()
              .replacePictureTracked(
                options.scope,
                { drawingNodeId, bytes: preview, mime, revision },
                transactOptions(options)
              )
          : refusal('suggesting mode is not on')
      );
    },
  };
}
