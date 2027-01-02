// The caret a structural commit publishes, still valid after a collaboration session renames
// the nodes that commit created.
//
// A table command (`insertRow`, `insertColumn`, Tab in the last cell, ...) or a table insert
// mints new cells, and the store publishes the caret in the new cell's paragraph under its
// minted id (`/word/document.xml#new:2`). A collaboration session then installs shared state,
// which names every created node by a logical id. The minted id names no node after that
// install, so a caret adopted from it addresses nothing and the next typed text has no target.
//
// The tracker records where the caret's paragraph sat when the commit published it: its chain
// of ancestors, each with its child index. After the commit it answers with the paragraph that
// now sits at the same place under the nearest ancestor that kept its id (the table for a new
// row, the body for a new table). It answers null when no paragraph is there, and the caller
// keeps its own fallback. The install runs in the same call as the commit, so no other edit
// can move that place in between.
//
// Cells are `w:tc` (`CT_Tc`, ECMA-376 Part 1 17.4.65) in `w:tr` (`CT_Row`, 17.4.78); the
// paragraph is `w:p` (`CT_P`, 17.3.1.22).

import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import { findNode } from '../store/package/index.ts';
import { nodeAtPlace, nodePlaceOf, type NodePlace } from '../store/store/node-place.ts';
import { paragraphTextOf } from '../store/store/tree-op-apply.ts';
import { partOfNodeId } from './surface-scope.ts';

/**
 * Why typed text was refused: the caret names a paragraph the document no longer holds. The
 * text is refused, never dropped with a success result.
 */
export const STALE_CARET_REFUSAL = 'the caret is no longer in the document; place it again';

interface RecordedCaret {
  readonly paragraphId: string;
  readonly offset: number;
  /** Empty when the paragraph could not be placed in its part. */
  readonly place: NodePlace;
}

export interface CommittedCaretTracker {
  /** The committed caret in the CURRENT tree, or null when none was published or it is gone. */
  take(): { readonly paragraphId: string; readonly offset: number } | null;
  dispose(): void;
}

type CaretSession = Pick<TreeDocxSessionView, 'subscribe' | 'currentPackage' | 'part'> &
  Partial<Pick<TreeDocxSessionView, 'storyParts'>>;

/** The paragraph at the recorded place under the nearest ancestor that kept its id. */
function relocated(session: CaretSession, recorded: RecordedCaret): string | null {
  const node = nodeAtPlace(recorded.place, (id) => {
    const part = partOfNodeId(session, id);
    return part ? findNode(part, id) : null;
  });
  return node?.kind === 'paragraph' ? node.id : null;
}

/**
 * Follow the caret the next commits publish. Call `take()` after the commit, then `dispose()`.
 */
export function trackCommittedCaret(session: CaretSession): CommittedCaretTracker {
  let recorded: RecordedCaret | null = null;
  const unsubscribe = session.subscribe((change) => {
    if (!change.caret) return;
    const part = partOfNodeId(session, change.caret.paragraphId);
    recorded = {
      paragraphId: change.caret.paragraphId,
      offset: change.caret.start,
      place: part ? nodePlaceOf(part, change.caret.paragraphId) : [],
    };
  });
  return {
    take() {
      const caret: RecordedCaret | null = recorded;
      if (!caret) return null;
      const part = partOfNodeId(session, caret.paragraphId);
      const live = part ? findNode(part, caret.paragraphId) : null;
      if (live?.kind === 'paragraph')
        return { paragraphId: caret.paragraphId, offset: caret.offset };
      const paragraphId = relocated(session, caret);
      if (paragraphId === null) return null;
      const owner = partOfNodeId(session, paragraphId);
      const length = owner ? (paragraphTextOf(owner, paragraphId)?.length ?? 0) : 0;
      return { paragraphId, offset: Math.min(caret.offset, length) };
    },
    dispose: unsubscribe,
  };
}
