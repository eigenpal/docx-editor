// The relationship of a link, written before the edit that names it.
//
// It is a package write and not part of the undo step, for text links and picture links alike:
// the local history does not record it, and shared undo treats it as setup.
// Another participant of a shared session can reuse the relationship at once, so an undo that
// removed it would leave the other link without a target (see `hyperlink-part.ts`).

import {
  runObservedStoreTransaction,
  runOutsideSharedUndo,
} from '../package/canonical-primitive-capture.ts';
import { ensureHyperlinkRelationship } from '../package/hyperlink-part.ts';
import type { TreePackageStore } from './tree-package-store.ts';

/**
 * The id of the relationship for `url` on the part `ownerPartName`, or null when the address
 * cannot be written. The observed transaction sends a new relationship to every participant
 * before the edit that names it: a shell write records nothing by itself.
 */
export function ensurePersistentHyperlinkRelationship(
  store: TreePackageStore,
  ownerPartName: string,
  url: string
): string | null {
  return runOutsideSharedUndo(() =>
    runObservedStoreTransaction(
      store,
      () => {
        // `currentPackage()` is memoized, so an address that is there already keeps its identity.
        const before = store.currentPackage();
        const ensured = ensureHyperlinkRelationship(before, url, ownerPartName);
        if (!ensured) return null;
        if (ensured.pkg !== before) store.replacePackageShell(ensured.pkg);
        return ensured.relationshipId;
      },
      (relationshipId) => relationshipId !== null
    )
  );
}
