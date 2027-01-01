import { openTreeSessionViewFromPackage } from '../binding/tree-session.ts';
import { withPart } from '../store/package/ooxml-package.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { RevisionFilterRead } from './surface-review-view.ts';
import type { TextMatch } from '../contracts/editor.ts';
import type { TextTarget } from './text-target.ts';
import type { Input } from './surface-format-input.ts';
import { allParagraphs } from '../binding/story-paragraphs.ts';
import { cachedUniqueNode, findNode } from '../store/package/ooxml-edit.ts';
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';
import type { createFormatBatch } from './surface-format-batch.ts';
import type { PointerController, PointerHost } from './surface-pointer.ts';

type Placement = Pick<PointerHost, 'selection' | 'setSelection' | 'layout'>;

type Batch = ReturnType<typeof createFormatBatch>;
const batches = new WeakMap<PaginatedSurface, Batch>();
const searches = new WeakMap<Input, TreeDocxSessionView>();

export function registerReplacementPositions(surface: PaginatedSurface, batch: Batch) {
  batches.set(surface, batch);
}

export function displayedReplacement(
  surface: PaginatedSurface
): Pick<Input, 'part' | 'caret'> | undefined {
  return batches.get(surface)?.editingInput('read');
}

// TextMatch is plain data. Resolve copies by w:p id (CT_P, §17.3.1.22),
// not by object identity. Keep only the id pairs of matched paragraphs
// that actually changed id, never a match, its text or the draft tree.
const addresses = new WeakMap<TreeDocxSessionView, Map<string, string>>();

export function bindSearchPositions(input: Input, session: TreeDocxSessionView) {
  const hits = input.searchPositions;
  if (!hits?.size) return;
  const paragraphs = allParagraphs(input.part);
  const live = session.paragraphIds();
  if (paragraphs.length !== live.length) return;
  let ids = addresses.get(session);
  for (const [index, p] of paragraphs.entries()) {
    const id = live[index]!;
    if (p.id === id || !hits.has(p.id)) continue;
    if (!ids) addresses.set(session, (ids = new Map()));
    ids.set(p.id, id);
  }
}

export function publishedTarget(surface: PaginatedSurface, target: TextTarget): TextTarget {
  if (target.scope && target.scope.kind !== 'body') return target;
  const id = addresses.get(surface.session)?.get(target.blockId);
  return id ? { ...target, blockId: id } : target;
}

function rememberMatches(input: Input, hits: readonly TextMatch[]) {
  for (const match of hits) {
    if (match.scope && match.scope.kind !== 'body') continue;
    (input.searchPositions ??= new Set()).add(match.blockId);
  }
  return hits;
}

// A preview and the final split have the same w:p order (CT_P, §17.3.1.22)
// but allocate ids independently. Keep the hit in preview coordinates until
// the preceding edit publishes. A drag can outlive that publication.
export function moveReplacement(
  batch: Pick<Batch, 'moveInput'>,
  edit: Input,
  session: TreeDocxSessionView,
  next: SemanticSelection,
  apply: (live: SemanticSelection) => void,
  pointer?: () => PointerController | null
) {
  if (edit.keepTail || edit.tailStart) {
    // A window omits paragraphs, so ordinal positions cannot map it back.
    // Within a surviving w:p (CT_P, §17.3.1.22) the id and offsets are exact.
    const id = edit.caret.head.paragraphId;
    if (
      edit.caret.anchor.paragraphId !== id ||
      next.anchor.paragraphId !== id ||
      next.head.paragraphId !== id ||
      cachedUniqueNode(session.part().root, id)?.kind !== 'paragraph' ||
      findNode(edit.part, id)?.kind !== 'paragraph'
    )
      return false;
    return batch.moveInput(
      () => next,
      () => apply(next)
    );
  }
  return batch.moveInput(
    () => next,
    () => {
      const paragraphs = allParagraphs(edit.part);
      const live = session.paragraphIds();
      const map = (position: SemanticPosition) => {
        const index = paragraphs.findIndex((p) => p.id === position.paragraphId);
        const paragraphId = live[index];
        return paragraphId ? { ...position, paragraphId } : position;
      };
      pointer?.()?.rebind(map);
      apply({ anchor: map(next.anchor), head: map(next.head) });
    },
    !pointer
  );
}

/** Whether a partial edit is waiting, so that a search must read its draft. */
export function hasPendingReplacement(surface: PaginatedSurface): boolean {
  return batches.get(surface)?.pending() === true;
}

// Search the w:t characters (CT_Text, §17.3.3.31) that the user sees.
// A partial preview still needs the live tail to answer a document search.
export function replacementSearch(surface: PaginatedSurface, settle = true) {
  const batch = batches.get(surface);
  if (!batch?.pending()) return;
  if (settle) batch.settlePartialInput();
  const edit = batch.editingInput('read');
  if (!edit) return;
  let session = searches.get(edit);
  if (!session) {
    const opened = openTreeSessionViewFromPackage({
      ok: true,
      package: withPart(edit.resources ?? surface.session.currentPackage(), edit.part),
    });
    if (!opened.ok) {
      if (settle) batch.flush();
      return;
    }
    session = opened.session;
    searches.set(edit, session);
  }
  return {
    session,
    layout: () => edit.layout,
    activeScope: () => surface.activeScope(),
    revisionDisplayMode: () => surface.revisionDisplayMode(),
    filtersRevisions: () => (surface as Partial<RevisionFilterRead>).filtersRevisions?.() ?? false,
    hidesContentChanges: () =>
      (surface as Partial<RevisionFilterRead>).hidesContentChanges?.() ?? false,
    remember: (hits: readonly TextMatch[]) => rememberMatches(edit, hits),
    finish: batch.flush,
    select(next: SemanticSelection) {
      return moveReplacement(batch, edit, surface.session, next, (live) =>
        surface.setSelection(live)
      );
    },
  };
}

export function pointerOnReplacement(
  batch: Batch,
  session: TreeDocxSessionView,
  pointer: () => PointerController | null,
  host: Placement
): Placement {
  return {
    layout: host.layout,
    selection: () => batch.editingInput('read')?.caret ?? host.selection(),
    setSelection(next, caret) {
      const edit = batch.editingInput('read');
      if (
        edit &&
        moveReplacement(
          batch,
          edit,
          session,
          next,
          (live) => host.setSelection(live, caret),
          pointer
        )
      )
        return;
      host.setSelection(next, caret);
    },
  };
}
