// The link between a cut and the paste of that cut, for collaboration.
//
// A cut removes content, and a later paste of the cut writes new content from the clipboard.
// In a collaboration session a peer can type into the content while the cut travels. The cut
// fragment cannot hold that typing, so the paste showed the content without it. A paste of
// the cut is a move of the cut content, and a collaboration writer that knows the link can
// write the pasted characters as moved copies of the cut ones: text a peer typed into the cut
// content then shows in the pasted content (`clipboardMoveOfJournal`).
//
// The link is never read from content. The cut puts a random id on the clipboard fragment and
// remembers it for its session. A paste of a fragment that carries the session's last cut id
// is a paste of that cut. Content with the same text, copied from somewhere else, carries no
// id or another one. The id is local: it is never written to the document or shared state,
// and a forged id from another application matches only by chance.
//
// A text drag that moves text is a cut and a paste in one step (`linkDrag`). Its fragment
// never reaches the clipboard, and its id matches only while its own landing runs.

import {
  runAsClipboardMove,
  runAsCut,
  runAsPasteOfCut,
} from '../store/package/canonical-primitive-capture.ts';
import { noteCompletedCut } from '../store/store/clipboard-cut-deletions.ts';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
import type { SemanticPosition } from '@docx-editor.dev/core/layout';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { wordCutRange } from './clipboard-word-spacing.ts';
import type { CopyFlavours } from './clipboard-copy-payload.ts';
import {
  carryCopySource,
  namePendingCut,
  pendingCutName,
  rememberedEditorCopy,
} from './clipboard-editor-copy.ts';
import { cutIdFromHtml, withCutId, sameClipboardFragment } from './clipboard-fragment-codec.ts';

/** The last cut id of each session, keyed by the session object. */
const lastCutOf = new WeakMap<object, string>();

/** The id of the drag whose landing a session runs now (`linkDrag`). */
const landingDragOf = new WeakMap<object, string>();

/** The ids of the drags whose landings run now. */
const landingDrags = new Set<string>();

type WordCut = NonNullable<ReturnType<typeof wordCutRange>>;
const activeWordCuts = new WeakMap<object, WordCut>();
const wordCutIds = new WeakMap<object, string>();

interface CutRemoval {
  readonly ops: readonly TreeDocOp[];
  readonly collapseTo: SemanticPosition;
}

/** Expand only the exact text deletion that produced the clipboard fragment. */
export function spacedCutRemoval(session: object, plan: CutRemoval): CutRemoval {
  return expandWordRemoval(plan, activeWordCuts.get(session));
}

export function expandWordRemoval(plan: CutRemoval, word?: WordCut): CutRemoval {
  const deletion = plan.ops.length === 1 ? plan.ops[0] : null;
  if (
    !word ||
    deletion?.op !== 'deleteText' ||
    deletion.paragraphId !== word.paragraphId ||
    deletion.start !== word.start ||
    deletion.end !== word.end
  )
    return plan;
  return {
    ops: [{ ...deletion, start: word.from, end: word.to }],
    collapseTo: { paragraphId: word.paragraphId, offset: word.from },
  };
}

export function isWordPaste(session: object, html: string | null): boolean {
  const id = wordCutIds.get(session);
  return !!id && !!html && cutIdFromHtml(html) === id;
}

/** Partial words and complete blocks keep their existing clipboard behavior. A cut
 * of whole words carries a local spacing hint, separate from a paragraph identity move.
 */
export function linkSurfaceCut(surface: PaginatedSurface, flavours: CopyFlavours): LinkedCut {
  const session = surface.session;
  const word =
    flavours.html && !flavours.sourceParagraphIds?.length && wordCutRange(surface, flavours.text);
  if (!word)
    return linkCut(session, flavours, (ids, id) => {
      // The large copy may finish after another edit. Check the immutable
      // result of this cut as soon as its fragment is available.
      const after = session.currentPackage();
      const remember = () => noteCompletedCut(ids, id, after);
      if (flavours.pendingHtml) void flavours.pendingHtml.then(remember, () => {});
      else remember();
    });
  const id = newCutId();
  const html = withCutId(flavours.html!, id);
  if (cutIdFromHtml(html) !== id) return linkCut(session, flavours);
  return {
    word: { ...word, html },
    flavours: { ...flavours, html },
    remove(removal) {
      // A split in the preview has its own paragraph id. Confirm the word
      // and the adjacent space again once the real split has been applied.
      const current =
        surface.state().selection.head.paragraphId === word.paragraphId
          ? word
          : wordCutRange(surface, flavours.text);
      if (!current) return removal();
      const previous = activeWordCuts.get(session);
      activeWordCuts.set(session, current);
      try {
        const removed = removal();
        if (removed) wordCutIds.set(session, id);
        return removed;
      } finally {
        if (previous) activeWordCuts.set(session, previous);
        else activeWordCuts.delete(session);
      }
    },
  };
}

function newCutId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
/** A cut whose clipboard flavours carry its id, and the run that removes the selection. */
export interface LinkedCut {
  /** An exact word cut can be shown before its removal reaches the session. */
  readonly word?: WordCut & { readonly html: string };
  /** The flavours to write: the fragment names the cut. */
  readonly flavours: CopyFlavours;
  /**
   * Run the removal of the selection as this cut. When it removes anything, the session
   * remembers the cut, so that a paste of its fragment moves the cut content.
   */
  readonly remove: (removal: () => boolean) => boolean;
}

/**
 * Mark the flavours of a text cut with a new cut id. A copy of one drawing has no text
 * fragment to link, and its flavours return unchanged.
 */
export function linkCut(
  session: object,
  flavours: CopyFlavours,
  completed?: (paragraphs: readonly string[], id: string) => void
): LinkedCut {
  if (
    !flavours.sourceParagraphIds?.length ||
    flavours.drawingNodeId ||
    (!flavours.html && !flavours.pendingHtml)
  ) {
    return { flavours, remove: (removal) => removal() };
  }
  const paragraphIds = flavours.sourceParagraphIds;
  const id = newCutId();
  const marked: CopyFlavours = {
    ...flavours,
    html: flavours.html ? withCutId(flavours.html, id) : flavours.html,
    ...(flavours.pendingHtml
      ? {
          pendingHtml: flavours.pendingHtml.then((html) => (html ? withCutId(html, id) : html)),
        }
      : {}),
  };
  carryCopySource(flavours, marked);
  if (marked.pendingHtml) namePendingCut(marked, id);
  return {
    flavours: marked,
    remove: (removal) => {
      const remove = () => runAsClipboardMove({ kind: 'cut', id }, removal);
      const removed = runAsCut({ cutId: id, paragraphIds }, remove);
      if (removed) {
        lastCutOf.set(session, id);
        completed?.(paragraphIds, id);
      }
      return removed;
    },
  };
}

/** An uninterrupted local cut. Never trust a cut id from an external paste on its own. */
export function matchesLocalCut(
  session: object,
  owner: Node,
  text: string,
  html: string | null
): boolean {
  const id = lastCutOf.get(session);
  const local = rememberedEditorCopy(owner);
  if (!id || !local || local.text !== text) return false;
  if (!html) return !local.html && pendingCutName(local) === id;
  return (
    !!local.html &&
    cutIdFromHtml(local.html) === id &&
    cutIdFromHtml(html) === id &&
    sameClipboardFragment(local.html, html)
  );
}

/** The id of the session's last cut, when `html` is the fragment that cut wrote; else null. */
export function pastedCutOf(session: object, html: string | null): string | null {
  if (!html) return null;
  const id = cutIdFromHtml(html);
  if (id === null) return null;
  return lastCutOf.get(session) === id || landingDragOf.get(session) === id ? id : null;
}

/** Run one fragment paste as the paste of the cut `id`, or as an ordinary paste for null. */
export function asPasteOfCut<T>(id: string | null, paste: () => T): T {
  if (id === null) return paste();
  if (landingDrags.has(id)) return runAsClipboardMove({ kind: 'paste', id, drag: true }, paste);
  return runAsPasteOfCut(id, () => runAsClipboardMove({ kind: 'paste', id }, paste));
}

/** A text drag whose removal and landing are linked as a cut and the paste of it. */
export interface LinkedDrag {
  /** The fragment HTML to land: it names the drag. */
  readonly html: string;
  /** Run the removal of the dragged text as the cut of this drag. */
  readonly remove: <T>(removal: () => T) => T;
  /** Run the landing of the HTML, so that its paste moves the removed text. */
  readonly land: <T>(landing: () => T) => T;
}

/**
 * Link the removal and the landing of a text drag as a cut and the paste of that cut
 * (`surface-text-move.ts`). The drag is a move, so a collaboration writer writes the landed
 * characters as moved copies of the removed ones, and text a peer typed into the dragged text
 * follows it. The session's last clipboard cut stays linked: the drag id lives only while the
 * landing runs, and its journals say `drag`.
 */
export function linkDrag(session: object, html: string): LinkedDrag {
  const id = newCutId();
  const marked = withCutId(html, id);
  if (cutIdFromHtml(marked) !== id) {
    return { html, remove: (removal) => removal(), land: (landing) => landing() };
  }
  return {
    html: marked,
    remove: (removal) => runAsClipboardMove({ kind: 'cut', id, drag: true }, removal),
    land: (landing) => {
      const before = landingDragOf.get(session);
      landingDragOf.set(session, id);
      landingDrags.add(id);
      try {
        return landing();
      } finally {
        if (before === undefined) landingDragOf.delete(session);
        else landingDragOf.set(session, before);
        landingDrags.delete(id);
      }
    },
  };
}
