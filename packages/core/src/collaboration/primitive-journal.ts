/**
 * Provider-neutral observation of one canonical primitive journal per store transaction.
 *
 * Collaboration implementations subscribe here. Core captures the journal without a CRDT.
 */

import type { TreePackageStore } from '../store/store/tree-package-store.ts';
import { observeCanonicalPrimitiveJournal as observeStoreJournal } from '../store/package/canonical-primitive-capture.ts';
import type { CanonicalPrimitiveJournal } from '../store/package/canonical-primitive-journal.ts';

export {
  flushPendingCanonicalJournals,
  pendingCanonicalJournalCount,
  storeHasPendingCanonicalJournals,
} from '../store/package/canonical-primitive-publish.ts';
export {
  afterUnpublishedEdit,
  storeHasUnpublishedEdit,
} from '../store/package/canonical-primitive-capture.ts';
export {
  cutLinksOfJournal,
  clipboardMoveOfJournal,
  historyGroupOfJournal,
  splitCutsOfJournal,
  paragraphJoinsOfJournal,
  isJournalOutsideUndo,
  isNewCommentJournal,
} from '../store/package/canonical-primitive-journal.ts';

export type {
  CanonicalAttributeName,
  CanonicalBinaryDescriptor,
  CanonicalClipboardMove,
  CanonicalCutLinks,
  CanonicalCutPaste,
  CanonicalCutSource,
  CanonicalLandedParagraph,
  CanonicalElementNodeDescriptor,
  CanonicalNodeDescriptor,
  CanonicalPrimitiveEffect,
  CanonicalPrimitiveJournal,
  CanonicalRelationshipRecord,
  CanonicalJoinedCut,
  CanonicalOldText,
  CanonicalSplitCut,
  CanonicalTextNodeDescriptor,
} from '../store/package/canonical-primitive-journal.ts';

/**
 * Subscribe to one settled journal per committed package-store transaction.
 *
 * Internal observation helper. The public seam is
 * `CollaborationDocumentPort.observePrimitiveJournal`.
 */
export function observeCanonicalPrimitiveJournal(
  store: TreePackageStore,
  listener: (journal: CanonicalPrimitiveJournal) => void
): () => void {
  return observeStoreJournal(store, listener);
}
