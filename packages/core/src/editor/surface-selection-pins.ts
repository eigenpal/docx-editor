import type { SelectionPin } from '../contracts/editor.ts';
import type {
  CollaborationEditorPosition,
  EditorCollaborationSession,
} from '../collaboration/index.ts';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';
import { createRemoteCaret, type RemoteCaretDeps } from './surface-remote-caret.ts';

/**
 * One panel's pin keeps its identity until release. A peer can move the text under
 * commentRangeStart and commentRangeEnd (CT_MarkupRange, ECMA-376 Part 1, 17.13.4.4
 * and 17.13.4.3). Follow that move without changing earlier selection snapshots.
 */
function pinRange(
  initial: SemanticSelection,
  deps: RemoteCaretDeps,
  read: (() => SemanticSelection | null) | null
) {
  let current = initial;
  // The caret can move within a pin. Map the original endpoints even then.
  const remote = createRemoteCaret({
    ...deps,
    carried() {
      const to = read?.();
      return to ? { from: current, to } : (deps.carried?.() ?? null);
    },
  });
  return {
    range: Object.freeze({
      get anchor() {
        return current.anchor;
      },
      get head() {
        return current.head;
      },
    }),
    noteRemote(layoutCurrent: boolean) {
      // Local undo and redo may move the caret to the edit site. A panel
      // always follows its original range, never the history caret.
      remote.note(current, [], layoutCurrent);
    },
    noteLocal: remote.noteLocal,
    publish() {
      if (remote.pending()) current = remote.map(current);
    },
  };
}

/**
 * The overlay and the eventual comment write use the same range while the panel
 * has focus. A click inside that range moves only the caret. A click outside
 * releases the pins so a later selection cannot become the target of an old draft.
 */
export function createSelectionPins(
  compare: (a: SemanticPosition, b: SemanticPosition) => number,
  deps: RemoteCaretDeps,
  session?: Pick<EditorCollaborationSession, 'anchorRetainedRange'> | null
) {
  const pins = new Map<SelectionPin, ReturnType<typeof pinRange>>();
  let latest: SemanticSelection | null = null;
  const capture = ({ anchor, head }: SemanticSelection) => {
    if (!session?.anchorRetainedRange) return null;
    const direction = compare(anchor, head);
    if (direction === 0) return null;
    const point = (p: SemanticPosition) => ({ nodeId: p.paragraphId, offset: p.offset });
    const position = (p: CollaborationEditorPosition) => ({
      paragraphId: p.nodeId,
      offset: p.offset,
    });
    const resolve = session.anchorRetainedRange({
      anchor: point(direction < 0 ? anchor : head),
      head: point(direction < 0 ? head : anchor),
    });
    if (!resolve) return null;
    return () => {
      const moved = resolve();
      return (
        moved && {
          anchor: position(direction < 0 ? moved.anchor : moved.head),
          head: position(direction < 0 ? moved.head : moved.anchor),
        }
      );
    };
  };

  return {
    current: () => latest,
    retain(selection: SemanticSelection): SelectionPin {
      const pin = Symbol('selection-pin');
      const retained = pinRange(selection, deps, capture(selection));
      pins.set(pin, retained);
      latest = retained.range;
      return pin;
    },
    release(pin: SelectionPin): boolean {
      if (!pins.delete(pin)) return false;
      latest = null;
      for (const retained of pins.values()) latest = retained.range;
      return true;
    },
    noteRemote(layoutCurrent: boolean) {
      if (latest) for (const retained of pins.values()) retained.noteRemote(layoutCurrent);
    },
    noteLocal() {
      if (latest) for (const retained of pins.values()) retained.noteLocal();
    },
    publish() {
      if (latest) for (const retained of pins.values()) retained.publish();
    },
    releaseIfEscaped({ head }: SemanticSelection) {
      if (!latest) return;
      // Either edge is inside, including the single position of a collapsed pin.
      const a = compare(head, latest.anchor);
      const b = compare(head, latest.head);
      if ((a <= 0 && b >= 0) || (a >= 0 && b <= 0)) return;
      pins.clear();
      latest = null;
    },
  };
}
