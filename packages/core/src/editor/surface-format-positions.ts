import { openTreeSessionViewFromPackage } from '../binding/tree-session.ts';
import { withPart } from '../store/package/ooxml-package.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { TextMatch } from '../contracts/editor.ts';
import type { TextTarget } from './text-target.ts';
import type { Input } from './surface-format-input.ts';
import { allParagraphs } from '../binding/story-paragraphs.ts';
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
  return batches.get(surface)?.formattingInput(false);
}

// Preserve a Find result across the publication of its split. The result
// object stays immutable. Keep only the address while a caller holds it.
type Address = { draft: string; live?: string };
const addresses = new WeakMap<TreeDocxSessionView, WeakMap<object, Address>>();
const pending = new WeakMap<Input, Map<string, Address>>();

export function bindSearchPositions(input: Input, session: TreeDocxSessionView) {
  const links = pending.get(input);
  if (!links) return;
  const paragraphs = allParagraphs(input.part);
  const live = session.paragraphIds();
  if (paragraphs.length !== live.length) return;
  for (const [index, p] of paragraphs.entries()) {
    const link = links.get(p.id);
    if (link) link.live = live[index];
  }
}

export function publishedTarget(surface: PaginatedSurface, target: TextTarget): TextTarget {
  const link = addresses.get(surface.session)?.get(target);
  return link?.live && target.blockId === link.draft && link.live !== link.draft
    ? { ...target, blockId: link.live }
    : target;
}

function rememberMatches(session: TreeDocxSessionView, input: Input, hits: readonly TextMatch[]) {
  if (!hits.length) return hits;
  let ids = addresses.get(session);
  if (!ids) addresses.set(session, (ids = new WeakMap()));
  let links = pending.get(input);
  if (!links) pending.set(input, (links = new Map()));
  for (const match of hits) {
    if (match.scope && match.scope.kind !== 'body') continue;
    const draft = match.blockId;
    let address = links.get(draft);
    if (!address) links.set(draft, (address = { draft }));
    ids.set(match, address);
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

// Search the w:t characters (CT_Text, §17.3.3.31) that the user sees.
// A partial preview still needs the live tail to answer a document search.
export function replacementSearch(surface: PaginatedSurface, settle = true) {
  const batch = batches.get(surface);
  if (!batch?.pending()) return;
  if (settle) batch.settlePartialInput();
  const edit = batch.formattingInput(false);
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
    remember: (hits: readonly TextMatch[]) => rememberMatches(surface.session, edit, hits),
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
    selection: () => batch.formattingInput(false)?.caret ?? host.selection(),
    setSelection(next, caret) {
      const edit = batch.formattingInput(false);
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
