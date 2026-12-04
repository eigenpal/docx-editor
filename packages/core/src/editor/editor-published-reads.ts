// Editor reads that only show state, answered from the last finished layout (editor seam).
//
// A change from outside the surface, such as a refresh update, an undo, or a collaborator's edit,
// leaves its layout pass to the scheduler's own task. Hosts derive chrome in the task of that
// change: React and Vue read `snapshot()`, each toolbar slot's `can()` and `isActive()`, and the
// table chrome's `getSelectedTable()`, when they hear the change. A read there that finished layout ran the whole pass inside the change's
// task, which on a long document was most of the time the page did not respond.
//
// These reads go through `PaginatedSurface.readPublished`, so they describe the last finished
// layout while a pass is pending. The publish that ends the pass notifies again
// (`surface-publish-signal.ts`), so chrome reads again. `exec` always runs the pending pass and
// checks again, so a command that a pending pass makes impossible is refused with its reason.
// Reads that hosts act on (`getCurrentPage`, `getPageGeometry`, `getNoteDisplayMark`) keep the
// exact path: they run the pending pass first. `getSelectionRange` runs it when a remote edit
// must carry the caret first.

import type { Editor } from '../contracts/editor.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';

/** Public reads that only show state, so they read the last finished layout. */
export const PUBLISHED_EDITOR_READS = [
  'can',
  'canExecuteImageCommand',
  'getSelectedTable',
  'isActive',
] as const satisfies ReadonlyArray<keyof Editor>;

/** Run `read` as a published read of `surface`, or plainly when no surface is mounted. */
export function publishedRead<T>(surface: PaginatedSurface | null, read: () => T): T {
  return surface ? surface.readPublished(read) : read();
}

/** Route the {@link PUBLISHED_EDITOR_READS} of `editor` through `publishedRead`, in place. */
export function readPublishedMembers(editor: Editor, surface: () => PaginatedSurface | null): void {
  const table = editor as unknown as Record<string, unknown>;
  for (const name of PUBLISHED_EDITOR_READS) {
    const read = table[name];
    if (typeof read !== 'function') throw new TypeError(`${name} is not a read`);
    table[name] = (...args: unknown[]) => publishedRead(surface(), () => read.apply(editor, args));
  }
}
