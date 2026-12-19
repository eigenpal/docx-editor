/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import {
  splitCutsOfJournal,
  paragraphJoinsOfJournal,
  type CanonicalPrimitiveJournal,
  type CanonicalSplitCut,
} from '@docx-editor.dev/core/collaboration/replication';
import type { LogicalId } from './identity.ts';
import type { PackageMaterializer } from './materialize.ts';
import { oldTextNodesOf, type OldTextNode } from './paragraph-text-split-diff.ts';

/**
 * The text nodes of each paragraph a split record names, as the last materialization showed
 * them: the record names old characters by those nodes (`paragraph-text-split-diff.ts`).
 */
function oldTextOf(
  materializer: PackageMaterializer,
  cut: CanonicalSplitCut,
  resolve: (id: string) => LogicalId
): ReadonlyMap<LogicalId, readonly OldTextNode[]> {
  const oldText = new Map<LogicalId, readonly OldTextNode[]>();
  const ids = [cut.paragraphId, ...cut.joined.map((joined) => joined.paragraphId)];
  for (const text of cut.deleted) ids.push(text.paragraphId);
  for (const id of ids) {
    const paragraphId = resolve(id);
    if (oldText.has(paragraphId)) continue;
    const node = materializer.builtNode(paragraphId);
    if (node) oldText.set(paragraphId, oldTextNodesOf(node));
  }
  return oldText;
}

/** The paragraphs an edit joined into another, by the cut list `journalSplitCuts` made for it. */
const joinsOfCuts = new WeakMap<object, ReadonlyMap<LogicalId, LogicalId>>();

/**
 * The paragraphs the edit whose cut list this is joined into another, in shared identities
 * (`noteParagraphJoin` in core): removed paragraph to the paragraph it joined.
 */
export function paragraphJoinsOfCuts(
  cuts: readonly unknown[]
): ReadonlyMap<LogicalId, LogicalId> | undefined {
  return joinsOfCuts.get(cuts);
}

/**
 * Where the edit split paragraphs, in shared identities (`split-cut-tracker.ts` in core). The
 * list also carries the paragraphs the edit joined (`paragraphJoinsOfCuts`).
 */
export function journalSplitCuts(
  journal: CanonicalPrimitiveJournal,
  materializer: PackageMaterializer,
  resolve: (id: string) => LogicalId
) {
  const cuts = splitCutsOfJournal(journal).map((cut) => ({
    ...cut,
    paragraphId: resolve(cut.paragraphId),
    nodeId: cut.nodeId === null ? null : resolve(cut.nodeId),
    joined: cut.joined.map((joined) => ({
      ...joined,
      paragraphId: resolve(joined.paragraphId),
      nodeId: joined.nodeId === null ? null : resolve(joined.nodeId),
    })),
    products: cut.products.map(resolve),
    deleted: cut.deleted.map((text) => ({
      ...text,
      paragraphId: resolve(text.paragraphId),
      nodeId: resolve(text.nodeId),
    })),
    oldText: oldTextOf(materializer, cut, resolve),
  }));
  const joins = paragraphJoinsOfJournal(journal);
  if (joins) {
    const targets = new Map<LogicalId, LogicalId>();
    joins.forEach((into, from) => targets.set(resolve(from), resolve(into)));
    joinsOfCuts.set(cuts, targets);
  }
  return cuts;
}
