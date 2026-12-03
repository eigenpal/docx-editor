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
import { findNode, parentNodeOf, type OoxmlNode } from '../store/package/index.ts';
import { paragraphTextOf } from '../store/store/tree-op-apply.ts';
import { partOfNodeId } from './surface-scope.ts';

/**
 * Why typed text was refused: the caret names a paragraph the document no longer holds. The
 * text is refused, never dropped with a success result.
 */
export const STALE_CARET_REFUSAL = 'the caret is no longer in the document; place it again';

/** One ancestor of the caret paragraph: its id, and the index of the next step in it. */
interface AncestorStep {
  readonly id: string;
  readonly childIndex: number;
}

interface RecordedCaret {
  readonly paragraphId: string;
  readonly offset: number;
  /** Nearest ancestor first. Empty when the paragraph could not be placed in its part. */
  readonly ancestors: readonly AncestorStep[];
}

export interface CommittedCaretTracker {
  /** The committed caret in the CURRENT tree, or null when none was published or it is gone. */
  take(): { readonly paragraphId: string; readonly offset: number } | null;
  dispose(): void;
}

type CaretSession = Pick<TreeDocxSessionView, 'subscribe' | 'currentPackage' | 'part'> &
  Partial<Pick<TreeDocxSessionView, 'storyParts'>>;

/** Ancestors past this depth are not recorded; a real story nests far less deeply. */
const MAX_ANCESTORS = 64;

function ancestorsOf(session: CaretSession, paragraphId: string): AncestorStep[] {
  const part = partOfNodeId(session, paragraphId);
  if (!part) return [];
  const steps: AncestorStep[] = [];
  let childId = paragraphId;
  while (steps.length < MAX_ANCESTORS) {
    const parent = parentNodeOf(part, childId);
    if (!parent) break;
    const childIndex = parent.children.findIndex((child) => child.id === childId);
    if (childIndex < 0) break;
    steps.push({ id: parent.id, childIndex });
    childId = parent.id;
  }
  return steps;
}

/** The paragraph at the recorded place under the nearest ancestor that kept its id. */
function relocated(session: CaretSession, recorded: RecordedCaret): string | null {
  for (let depth = 0; depth < recorded.ancestors.length; depth += 1) {
    const anchor = recorded.ancestors[depth]!;
    const part = partOfNodeId(session, anchor.id);
    const kept = part ? findNode(part, anchor.id) : null;
    if (!kept) continue;
    let node: OoxmlNode | undefined = kept;
    for (let step = depth; step >= 0 && node; step -= 1) {
      node =
        node.kind === 'textValue' ? undefined : node.children[recorded.ancestors[step]!.childIndex];
    }
    return node?.kind === 'paragraph' ? node.id : null;
  }
  return null;
}

/**
 * Follow the caret the next commits publish. Call `take()` after the commit, then `dispose()`.
 */
export function trackCommittedCaret(session: CaretSession): CommittedCaretTracker {
  let recorded: RecordedCaret | null = null;
  const unsubscribe = session.subscribe((change) => {
    if (!change.caret) return;
    recorded = {
      paragraphId: change.caret.paragraphId,
      offset: change.caret.start,
      ancestors: ancestorsOf(session, change.caret.paragraphId),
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
