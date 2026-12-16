import { hasBorderPayload, propertiesCommandHasFields } from './image-command-fields.ts';
import { validateDrawingOp } from '../store/store/tree-op-drawings.ts';
import { settingsPartOf } from '../store/package/note-properties.ts';
import { readDocumentProtection } from '../store/package/document-protection.ts';
import type { EditorCommand, ExecResult } from '../contracts/editor.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { inlineObjectFrame } from '../store/store/inline-object-frame.ts';
import { readEmbeddedObjectMarkup } from '../store/package/embedded-object.ts';
import { embeddedObjectParts } from '../store/package/embedded-object-package.ts';
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import { partOfNodeId } from './surface-scope.ts';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';

// w:rPrChange (CT_RPrChange, ECMA-376 Part 1 §17.13.5.31) records previous run
// properties. It cannot record a v:shape style, so refuse untracked object resizes.
export function objectFrameLocks(
  session: TreeDocxSessionView,
  mode: SurfaceEditingMode,
  id: string
) {
  const part = partOfNodeId(session, id) ?? session.part();
  const frame = inlineObjectFrame(part, id);
  if (!frame) return null;
  const protectedDocument = readDocumentProtection(
    settingsPartOf(session.currentPackage())?.root
  ).enforced;
  const markup = readEmbeddedObjectMarkup(frame.pict);
  const parts = markup && embeddedObjectParts(session.currentPackage(), part.name, markup);
  return {
    ...frame.locks,
    resize:
      frame.locks.resize || mode !== 'edit' || protectedDocument || !parts?.data || !parts.preview,
  };
}

// A preview exposes only its size. Picture operations cannot change the embedded data.
export function objectCommandRefusal(
  command: EditorCommand,
  surface: PaginatedSurface,
  id: string | undefined
): ExecResult | null {
  if (!id) return null;
  const part = partOfNodeId(surface.session, id) ?? surface.session.part();
  const frame = inlineObjectFrame(part, id);
  if (!frame) return null;
  const locked = { ok: false, code: 'locked', reason: 'the drawing is locked' } as const;
  if (
    command.type !== 'setImageProperties' ||
    hasBorderPayload(command) ||
    propertiesCommandHasFields({ ...command, widthEmu: undefined, heightEmu: undefined })
  )
    return locked;
  const { cx, cy } = frame.projection.extentEmu;
  const reason = validateDrawingOp(part, {
    op: 'resizeDrawing',
    drawingNodeId: id,
    extentEmu: { cx: command.widthEmu ?? cx, cy: command.heightEmu ?? cy },
  });
  if (reason === 'drawing-locked') return locked;
  return reason ? { ok: false, code: 'invalidArgs', reason } : null;
}
