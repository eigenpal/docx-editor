/**
 * Keeps the local selection where the user put it while other people edit.
 *
 * A remote commit changes text the local caret is addressed into by offset. Without this,
 * text a peer inserted before the caret left the caret at its old offset, so the next
 * keystroke landed inside the peer's words, and a peer's deletion could leave the offset
 * past the end, where every keystroke was refused. Yjs editors solve this with relative
 * positions; this engine addresses text by paragraph id and offset, so it carries the
 * selection across the before and after text of the paragraphs it touches, which gives
 * the same answer for every change a peer can make to that text.
 *
 * The before text comes from the layout that is still on screen when the remote commit
 * arrives, and the mapping runs when the next layout is published, so a burst of remote
 * commits costs one mapping and no extra layout pass.
 */
import type { SemanticPosition, SemanticSelection } from '@docx-editor.dev/core/layout';
import type {
  CollaborationEditorPosition,
  CollaborationEditorSelection,
  CollaborationLocalSelection,
  EditorCollaborationSession,
} from '../collaboration/index.ts';
import { mapOffsetAcrossText } from '../collaboration/offset-mapping.ts';
import { undoHistoryPosition } from '../store/store/undo-history-position.ts';
import { indexPositions, paragraphIndexIn } from '../layout/document-order.ts';

/**
 * A selection carried across a change to ONE paragraph's text: each endpoint stays next to
 * the same character, also when one remote update changed text on both sides of it, as a
 * reconnect that brings several peers' edits at once does.
 */
export function mapSelectionAcrossText(
  current: SemanticSelection,
  paragraphId: string,
  beforeText: string,
  afterText: string
): SemanticSelection {
  if (afterText === beforeText) return current;
  const move = (position: SemanticPosition): SemanticPosition =>
    position.paragraphId === paragraphId
      ? { ...position, offset: mapOffsetAcrossText(position.offset, beforeText, afterText) }
      : position;
  return { anchor: move(current.anchor), head: move(current.head) };
}

export interface RemoteCaretDeps {
  /** Text of a paragraph in the layout on screen, or null when that layout lacks it. */
  readonly textOf: (paragraphId: string) => string | null;
  /** Paragraph ids of the active story, in order, in the layout on screen. */
  readonly order: () => readonly string[];
  /**
   * Where the collaboration session carried the selection across the last remote change, on
   * the shared characters beside it, and the selection it carried. Null when it could not.
   */
  readonly carried?: () => {
    readonly from: SemanticSelection;
    readonly to: SemanticSelection;
  } | null;
  /**
   * Body paragraphs and their stored neighbours during opening, including neighbours
   * beyond the laid-out prefix. Null when every paragraph of the story is in `order`.
   */
  readonly unplaced?: () => UnplacedParagraphs | null;
}

/** Body paragraph reads during opening. The before view belongs to one remote change. */
export interface UnplacedParagraphs {
  /** The text of such a paragraph now, or null when the body has no such paragraph. */
  textOf(paragraphId: string): string | null;
  /**
   * The text of such a paragraph in the store before the remote commit being noted, with
   * walks to its neighbours there, or null when it was not one. A walk reads only the
   * paragraphs it passes.
   */
  before(paragraphId: string): UnplacedBefore | null;
}

export interface UnplacedBefore {
  readonly text: string;
  /** The text of another body paragraph in the same store before the commit, or null. */
  textBefore(paragraphId: string): string | null;
  /** The nearest paragraph before it that `keep` accepts, or null. */
  previous(keep: (paragraphId: string) => boolean): string | null;
  /** The nearest paragraph after it that `keep` accepts, or null. */
  next(keep: (paragraphId: string) => boolean): string | null;
}

interface EndpointContext {
  readonly before: string;
  readonly after: string;
}

interface Capture {
  /** The selection the commit arrived over; a caret moved since is the user's, not mapped. */
  readonly selection: SemanticSelection;
  readonly before: ReadonlyMap<string, string>;
  readonly order: readonly string[];
  /** The text on each side of each endpoint when the commit arrived. */
  readonly context: { readonly anchor: EndpointContext; readonly head: EndpointContext };
  /** Paragraphs an undo or redo rewrote, with their text before; the first that changed wins. */
  readonly history: readonly { readonly id: string; readonly text: string }[];
  /** An opening can lose its last visible paragraph before we need its stored neighbours. */
  readonly opening: UnplacedParagraphs | null;
  /** Endpoint paragraphs outside `order`, with their neighbours before the commit. */
  readonly outside: ReadonlyMap<string, UnplacedBefore>;
  /** The text of the paragraph right before each endpoint paragraph in `order`, by its id. */
  readonly previousBefore: ReadonlyMap<string, string>;
}

/**
 * Whether a removed w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) was joined onto the end of the
 * paragraph before it, from the text of that paragraph before and after the commit.
 * A reconnect can also change the earlier text. A join adds a copy of the removed text
 * at the end. An unchanged matching end alone does not distinguish a join from deletion.
 * An empty paragraph supplies no text to follow.
 */
export function joinedOnto(
  previousBefore: string | null | undefined,
  previousNow: string,
  removed: string
): boolean {
  if (!removed || !previousNow.endsWith(removed)) return false;
  if (!previousBefore?.endsWith(removed)) return true;
  // Typing at the old paragraph end can separate two copies, as with
  // a tab on each side of the join. Neither copy may overlap the other.
  const boundary = previousNow.length - removed.length;
  if (previousNow.startsWith(previousBefore)) return boundary >= previousBefore.length;
  // Set aside the candidate copy. Every consecutive copy already at the end must
  // still precede it. Compare only those suffixes, without building a joined string.
  let before = previousBefore.length;
  let now = boundary;
  do {
    if (!previousNow.endsWith(removed, now)) return false;
    before -= removed.length;
    now -= removed.length;
  } while (previousBefore.endsWith(removed, before));
  return true;
}

/** The lengths of text before an endpoint tried to find its place, longest first. */
const CONTEXT_LENGTHS = [24, 16, 12, 8, 6, 4];
/** How much of the text after an endpoint confirms the mapping kept its place. */
const FOLLOWING_LENGTH = 8;

/**
 * Put an endpoint back after the text it followed, when the mapping moved it away from that
 * text. One commit can split or join the caret's paragraph and also change text around it, as
 * a reconnect that brings several edits at once does; the split and join checks then miss, and
 * the caret landed at a paragraph start. The text is looked for in the paragraphs the caret
 * could have gone to: the longest end of it that occurs exactly once places the endpoint, and
 * one that occurs more than once leaves the mapping as it is. A mapping that still has the
 * text that followed the endpoint after it is kept: a peer deleted what came before.
 */
function reanchored(
  mapped: SemanticPosition,
  original: SemanticPosition,
  context: EndpointContext,
  deps: RemoteCaretDeps,
  order: readonly string[],
  capture: Capture
): SemanticPosition {
  const here = deps.textOf(mapped.paragraphId) ?? '';
  const following = context.after.slice(0, FOLLOWING_LENGTH);
  if (following && here.slice(mapped.offset, mapped.offset + following.length) === following) {
    return mapped;
  }
  const candidates = new Set<string>();
  for (const id of [mapped.paragraphId, original.paragraphId]) {
    const at = paragraphIndexIn(order, id);
    if (at < 0) continue;
    for (const index of [at, at - 1, at + 1]) if (order[index]) candidates.add(order[index]!);
  }
  const removed = candidates.has(original.paragraphId)
    ? undefined
    : capture.before.get(original.paragraphId);
  for (const length of CONTEXT_LENGTHS) {
    if (context.before.length < length) continue;
    const end = context.before.slice(-length);
    if (here.slice(Math.max(0, mapped.offset - length), mapped.offset) === end) return mapped;
    let found: SemanticPosition | null = null;
    for (const id of candidates) {
      const text = deps.textOf(id) ?? '';
      for (let at = text.indexOf(end); at >= 0; at = text.indexOf(end, at + 1)) {
        if (found) return mapped;
        // A copy that already ended the preceding paragraph cannot identify
        // the deleted paragraph. Keep the join or removal decision.
        if (removed && capture.previousBefore.get(id)?.endsWith(removed) && text.endsWith(removed))
          return mapped;
        found = { ...mapped, paragraphId: id, offset: at + end.length };
      }
    }
    if (found) return found;
  }
  return mapped;
}

/** A remote commit landed over a layout that does not show the revision before it. */
const STALE = 'stale';
/** An undo of a large region names many paragraphs; the caret needs only the first change. */
const MAX_HISTORY_CANDIDATES = 16;

export interface RemoteCaret {
  /**
   * The next shared commit is this user's own undo or redo. Shared history arrives the way a
   * peer's edit does, so without this the caret stayed wherever the user had moved to.
   */
  expectHistory(expected: boolean): void;
  /**
   * A remote commit arrived; remember what the selection's paragraphs say before it.
   * `dirty` names the paragraphs the commit rewrote, when the commit narrowed them.
   * `layoutCurrent` says the layout on screen shows the revision just before the commit. When
   * it does not, a local commit is still waiting for layout and the selection is already past
   * it, so the screen's text is not the selection's baseline and nothing is mapped.
   */
  note(selection: SemanticSelection, dirty: readonly string[], layoutCurrent: boolean): void;
  /**
   * A local commit landed before the remote one reached layout. Its selection is already
   * past the local edit, so the screen's text no longer describes it; mapping would count
   * the user's own typing as the peer's.
   */
  noteLocal(): void;
  /**
   * The host set the selection itself. A remote commit noted before it carries the caret the
   * user had then, which the host's choice replaces: nothing is carried.
   */
  discard(): void;
  /** Whether a remote commit is waiting for the next layout to carry the selection. */
  pending(): boolean;
  /** The layout now shows the remote commit; carry the selection across it. */
  map(selection: SemanticSelection): SemanticSelection;
}

function sameSelection(left: SemanticSelection, right: SemanticSelection): boolean {
  return (
    left.anchor.paragraphId === right.anchor.paragraphId &&
    left.anchor.offset === right.anchor.offset &&
    left.head.paragraphId === right.head.paragraphId &&
    left.head.offset === right.head.offset
  );
}

export function createRemoteCaret(deps: RemoteCaretDeps): RemoteCaret {
  let capture: Capture | typeof STALE | null = null;
  let historyNext = false;
  const historyOf = (dirty: readonly string[]) => {
    const onScreen = indexPositions(deps.order());
    return dirty
      .filter((id) => onScreen.has(id))
      .slice(0, MAX_HISTORY_CANDIDATES)
      .map((id) => ({ id, text: deps.textOf(id) ?? '' }));
  };
  return {
    expectHistory(expected) {
      historyNext = expected;
    },
    note(selection, dirty, layoutCurrent) {
      const history = historyNext;
      historyNext = false;
      // The first remote commit since the last layout owns the baseline: later ones in the
      // same burst are still described by the screen's text, not by the commit before them.
      // An undo later in the burst still names where it changed.
      if (capture !== null) {
        if (history && capture !== STALE && capture.history.length === 0) {
          capture = { ...capture, history: historyOf(dirty) };
        }
        return;
      }
      if (!layoutCurrent) {
        capture = STALE;
        return;
      }
      const before = new Map<string, string>();
      const outside = new Map<string, UnplacedBefore>();
      const previousBefore = new Map<string, string>();
      // Only during an opening, and only for an endpoint outside the laid-out prefix.
      const unplaced = deps.unplaced?.() ?? null;
      const order = deps.order();
      for (const id of [selection.anchor.paragraphId, selection.head.paragraphId]) {
        if (before.has(id)) continue;
        const at = paragraphIndexIn(order, id);
        const far = unplaced && at < 0 ? unplaced.before(id) : null;
        if (far) {
          outside.set(id, far);
          before.set(id, far.text);
          continue;
        }
        const text = deps.textOf(id);
        if (text !== null) before.set(id, text);
        // A join reads the paragraph before as it was, so a removal is not taken for one.
        const previous = at > 0 ? order[at - 1]! : null;
        const previousText = previous === null ? null : deps.textOf(previous);
        if (previous !== null && previousText !== null) previousBefore.set(previous, previousText);
      }
      const contextOf = (position: SemanticPosition): EndpointContext => {
        const text = before.get(position.paragraphId) ?? '';
        const reach = CONTEXT_LENGTHS[0]!;
        return {
          before: text.slice(Math.max(0, position.offset - reach), position.offset),
          after: text.slice(position.offset, position.offset + reach),
        };
      };
      capture = {
        selection,
        before,
        order,
        context: { anchor: contextOf(selection.anchor), head: contextOf(selection.head) },
        history: history ? historyOf(dirty) : [],
        opening: unplaced,
        outside,
        previousBefore,
      };
    },
    noteLocal() {
      if (capture !== null) capture = STALE;
    },
    discard() {
      capture = null;
    },
    pending: () => capture !== null,
    map(selection) {
      const next = carry(selection);
      // The same selection when nothing moved: a caller treats a new one as a caret move.
      return sameSelection(next, selection) ? selection : next;
    },
  };
  function carry(selection: SemanticSelection): SemanticSelection {
    const taken = capture;
    capture = null;
    if (!taken) return selection;
    // The session carried the caret on the characters beside it: exact wherever text
    // moved, and with no guess among equal letters. It answers for the selection it saw,
    // and reads no screen text, so it answers too when the screen was behind the model.
    const carried = deps.carried?.() ?? null;
    const carriedTo = (seen: SemanticSelection): SemanticSelection | null =>
      carried &&
      sameSelection(carried.from, seen) &&
      sameSelection(selection, seen) &&
      // Any story's paragraph, as a text box's, which the active story's order leaves out.
      deps.textOf(carried.to.anchor.paragraphId) !== null &&
      deps.textOf(carried.to.head.paragraphId) !== null
        ? carried.to
        : null;
    if (taken === STALE) return carriedTo(selection) ?? selection;
    const after = deps.order();
    // Undo and redo put the caret where the text changed: after restored words, or where
    // removed words were.
    const onScreen = indexPositions(after);
    for (const { id, text } of taken.history) {
      if (!onScreen.has(id)) continue;
      const now = deps.textOf(id) ?? text;
      if (now === text) continue;
      let start = 0;
      while (start < text.length && start < now.length && text[start] === now[start]) {
        start += 1;
      }
      const site = { paragraphId: id, offset: start + Math.max(0, now.length - text.length) };
      return { anchor: site, head: site };
    }
    const moved = carriedTo(taken.selection);
    if (moved) return moved;
    // During opening a paragraph may still exist beyond the layout. Remember
    // which endpoints survive while reading their text for the offset mapping.
    const unplaced = taken.opening;
    const offscreen = unplaced ? new Set<string>() : null;
    const present = (id: string) => onScreen.has(id) || offscreen?.has(id) === true;
    const textNow = (id: string): string | null =>
      onScreen.has(id) ? deps.textOf(id) : (unplaced?.textOf(id) ?? null);
    const exists = (id: string): boolean => present(id) || textNow(id) !== null;
    // A peer pressed Enter before the caret: the paragraph keeps the head of its text and a
    // new paragraph right after it starts with the rest. The caret goes with its characters.
    const followSplit = (position: SemanticPosition): SemanticPosition | null => {
      const beforeText = taken.before.get(position.paragraphId);
      const head = deps.textOf(position.paragraphId);
      if (beforeText === undefined || head === null || head.length >= beforeText.length) {
        return null;
      }
      if (!beforeText.startsWith(head) || position.offset <= head.length) return null;
      const next = after[paragraphIndexIn(after, position.paragraphId) + 1];
      if (next === undefined || paragraphIndexIn(taken.order, next) >= 0) return null;
      if (!(deps.textOf(next) ?? '').startsWith(beforeText.slice(head.length))) return null;
      return { paragraphId: next, offset: position.offset - head.length };
    };
    const anchorSplit = followSplit(selection.anchor);
    const headSplit = followSplit(selection.head);
    let mapped = selection;
    for (const [id, beforeText] of taken.before) {
      const now = textNow(id);
      if (now === null) continue;
      if (!onScreen.has(id)) offscreen?.add(id);
      mapped = mapSelectionAcrossText(mapped, id, beforeText, now);
    }
    mapped = { anchor: anchorSplit ?? mapped.anchor, head: headSplit ?? mapped.head };
    const survive = (position: SemanticPosition): SemanticPosition => {
      if (present(position.paragraphId)) return position;
      // A deletion can reach the end of the visible prefix. Its next surviving
      // paragraph may exist only in the store, even for a visible caret.
      const far =
        taken.outside.get(position.paragraphId) ??
        (taken.before.has(position.paragraphId) ? unplaced?.before(position.paragraphId) : null);
      if (far) return surviveOutside(position, far);
      const at = paragraphIndexIn(taken.order, position.paragraphId);
      let previous: string | null = null;
      for (let index = at - 1; index >= 0 && previous === null; index -= 1) {
        if (present(taken.order[index]!)) previous = taken.order[index]!;
      }
      // A join: the paragraph's text now ends the one before it, so the caret follows it.
      const removedText = taken.before.get(position.paragraphId);
      const previousText = previous === null ? '' : (deps.textOf(previous) ?? '');
      if (
        previous !== null &&
        removedText !== undefined &&
        joinedOnto(taken.previousBefore.get(previous), previousText, removedText)
      ) {
        const offset = previousText.length - removedText.length + position.offset;
        return { paragraphId: previous, offset };
      }
      // A removal: land where the paragraph was, at the start of the next surviving one,
      // or at the end of the previous one when it was the last.
      for (let index = at + 1; at >= 0 && index < taken.order.length; index += 1) {
        const id = taken.order[index]!;
        if (present(id)) return { paragraphId: id, offset: 0 };
      }
      return previous === null ? position : { paragraphId: previous, offset: previousText.length };
    };
    // The same rules during opening, over the stored neighbours.
    // Each walk passes only removed paragraphs before it stops. When the body has no other
    // paragraph left, the position stays, and `bodyReplaced` counts it.
    let bodyReplaced = 0;
    const surviveOutside = (position: SemanticPosition, far: UnplacedBefore): SemanticPosition => {
      const previous = far.previous(exists);
      const previousText = previous === null ? '' : (textNow(previous) ?? '');
      if (previous !== null && joinedOnto(far.textBefore(previous), previousText, far.text)) {
        return {
          paragraphId: previous,
          offset: previousText.length - far.text.length + position.offset,
        };
      }
      const next = far.next(exists);
      if (next !== null) return { paragraphId: next, offset: 0 };
      if (previous !== null) return { paragraphId: previous, offset: previousText.length };
      bodyReplaced += 1;
      return position;
    };
    // The text around the caret names its place only when the paragraphs themselves changed:
    // a split or a join the checks above missed. An edit inside one paragraph is the
    // alignment's to place, and a caret the user moved meanwhile is the user's.
    const structural =
      after !== taken.order &&
      (after.length !== taken.order.length || after.some((id, at) => id !== taken.order[at]));
    const useContext = structural && sameSelection(selection, taken.selection);
    const endpoint = (key: 'anchor' | 'head') => {
      const position = survive(mapped[key]);
      return useContext
        ? reanchored(position, selection[key], taken.context[key], deps, after, taken)
        : position;
    };
    const anchor = endpoint('anchor');
    const collapsed =
      selection.anchor.paragraphId === selection.head.paragraphId &&
      selection.anchor.offset === selection.head.offset;
    const head = collapsed ? anchor : endpoint('head');
    // The commit removed every paragraph of the old body, and both ends were in it. Nothing in
    // the new body was selected, so the selection becomes one caret at its start. Placing each
    // end by the text near it selected new text that the ends happened to match.
    if (bodyReplaced === (collapsed ? 1 : 2)) {
      const first = after[0];
      if (first !== undefined && unplaced?.textOf(first) != null) {
        const start = { paragraphId: first, offset: 0 };
        return { anchor: start, head: start };
      }
    }
    return { anchor, head };
  }
}

/**
 * The selection an undo step was made from, in this editor's paragraph ids, or null for a
 * redo, when the session recorded none, or when a paragraph it names is gone.
 */
export function historySelectionOf(
  direction: 'undo' | 'redo',
  session: { historySelection?(): CollaborationLocalSelection | null } | null | undefined,
  port: StableParagraphs | null
): SemanticSelection | null {
  if (direction !== 'undo') return null;
  const recorded = session?.historySelection?.() ?? null;
  return recorded && port ? inEditorIds(recorded, port) : null;
}

/** The refusal of a shared undo that would remove what another participant wrote. */
export const SHARED_HISTORY_REFUSAL =
  'another participant edited this content, so it cannot be undone';

/**
 * Step the room's shared history. A session refuses an undo that would remove others' edits,
 * such as an Unlink whose header copy another participant typed in: the step leaves its
 * history, and `refused` receives the reason, so the editor can say why nothing changed.
 */
export function stepRoom(
  session: Pick<EditorCollaborationSession, 'canUndo' | 'undo' | 'redo'>,
  direction: 'undo' | 'redo',
  refused: (reason: string) => unknown,
  caret: Pick<RemoteCaret, 'expectHistory'>
): boolean {
  const could = direction === 'undo' && session.canUndo();
  // A host can call Undo while the current edit is still being delivered.
  // Only an unsafe step leaves the stack when the session refuses the Undo.
  const position = could ? undoHistoryPosition(session) : undefined;
  const before = position?.current();
  // The remote caret takes the commit this step makes for history, not a peer's.
  caret.expectHistory(true);
  let changed: boolean;
  try {
    changed = session[direction]();
  } finally {
    caret.expectHistory(false);
  }
  if (!changed && could && (!position || before !== position.current()))
    refused(SHARED_HISTORY_REFUSAL);
  return changed;
}

/**
 * Where the session carried the selection across the last remote change, and the selection
 * it carried, in this editor's paragraph ids. Null when it carried none.
 */
export function carriedSelectionOf(
  session: Pick<EditorCollaborationSession, 'remoteSelectionMove'> | null | undefined
): { readonly from: SemanticSelection; readonly to: SemanticSelection } | null {
  const move = session?.remoteSelectionMove?.();
  if (!move) return null;
  const position = (at: CollaborationEditorPosition) => ({
    paragraphId: at.nodeId,
    offset: at.offset,
  });
  const selection = (of: CollaborationEditorSelection): SemanticSelection => ({
    anchor: position(of.anchor),
    head: position(of.head),
  });
  return { from: selection(move.from), to: selection(move.to) };
}

interface StableParagraphs {
  paragraphByStableId(id: string): { nodeId: string; text: string } | null;
}

/** A selection in stable paragraph ids, in this editor's ids, or null when a paragraph is gone. */
function inEditorIds(
  selection: CollaborationLocalSelection,
  port: StableParagraphs
): SemanticSelection | null {
  const resolve = (address: CollaborationLocalSelection['anchor']): SemanticPosition | null => {
    const paragraph = port.paragraphByStableId(address.paragraphId);
    if (!paragraph) return null;
    return {
      paragraphId: paragraph.nodeId,
      offset: Math.min(address.offset, paragraph.text.length),
    };
  };
  const anchor = resolve(selection.anchor);
  const head = resolve(selection.head);
  return anchor && head ? { anchor, head } : null;
}
