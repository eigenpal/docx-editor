/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The hidden copies of a comment's thread entry (`w15:commentEx`).
 *
 * Two peers that create a comment's first thread entry at once each write one. The singleton
 * rule shows one copy and hides the others. A resolve or a reopen of the copy that shows also
 * writes the hidden copies, or a hidden resolved copy would show again after a reopen.
 */

import type { CanonicalAttributeName } from '@docx-editor.dev/core/collaboration/replication';
import type { LogicalId } from './identity.ts';
import type { JournalProjection } from './journal-projection.ts';
import { W15_NAMESPACE_URI } from './materialize-part-members.ts';
import type { ShownTree } from './projected-journal.ts';
import type { DocumentRegistry } from './registry.ts';
import { isThreadEntry, sharedChildShell } from './singleton-children.ts';

/** Whether `qname` is the `w15` attribute `localName`. */
export function isW15Attribute(qname: CanonicalAttributeName, localName: string): boolean {
  return qname.namespaceUri === W15_NAMESPACE_URI && qname.localName === localName;
}

/** The live thread entries other than `entryId` that hold its `w15:paraId`, in any order. */
export function threadEntryCopiesOf(
  registry: DocumentRegistry,
  raw: JournalProjection,
  tree: ShownTree,
  entryId: LogicalId
): LogicalId[] {
  const own = sharedChildShell(registry, entryId);
  if (!own || own.key === undefined || !isThreadEntry(own)) return [];
  const shownParent = tree.shownParentOf(entryId);
  const candidates = new Set<LogicalId>();
  // The entry's own part root, the root that shows it (one that adopted it from a part that
  // lost), and the repeats that root adopted and hides.
  for (const parentId of [registry.parentOf(entryId), shownParent]) {
    const parent = parentId ? raw.node(parentId) : null;
    if (parent && !parent.isText) for (const id of parent.children) candidates.add(id);
  }
  if (shownParent) {
    for (const id of tree.hiddenPartChildren?.(shownParent) ?? []) candidates.add(id);
  }
  candidates.delete(entryId);
  return [...candidates].filter((id) => {
    const shell = sharedChildShell(registry, id);
    return shell !== null && isThreadEntry(shell) && shell.key === own.key;
  });
}
