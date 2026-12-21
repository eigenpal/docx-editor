// Experiments only. Each benchmark session creates its own readers.
import { coveredTocRemoval } from '../../packages/core/src/editor/range-toc-removal.ts';
import {
  currentFieldResultsMode,
  type FieldResultsMode,
} from '../../packages/core/src/store/package/field-result-mode.ts';
import type { OoxmlPart } from '../../packages/core/src/store/package/ooxml-tree.ts';
import { createRecentRootCache } from '../../packages/core/src/store/store/recent-root-cache.ts';
// Only the first TOC step, with every paragraph of this immutable layout order covered.
// A hit can answer a read. It never authorizes or constructs a write.
export function fullCoverageIds(part: OoxmlPart, order: readonly string[]) {
  const removal = coveredTocRemoval(part, new Set(order), order);
  return Object.freeze(
    removal?.ops.flatMap((op) => (op.op === 'removeToc' ? [op.tocId] : [])) ?? []
  );
}

export const MAX_RETAINED_TOC_IDS = 64;
export function createCoverageRead(plan = fullCoverageIds) {
  // Retain undo and redo neighbors. Neither layout order nor temporary parts stay alive here.
  const recent = createRecentRootCache<{
    mode: FieldResultsMode;
    order: WeakRef<readonly string[]>;
    ids: readonly string[];
  }>(2);
  return (part: OoxmlPart, order: readonly string[]) => {
    const entry = recent.get(part);
    const mode = currentFieldResultsMode();
    if (entry?.mode === mode && entry.order.deref() === order) return entry.ids;
    const ids = plan(part, order);
    if (ids.length <= MAX_RETAINED_TOC_IDS)
      recent.set(part, { mode, order: new WeakRef(order), ids });
    return ids;
  };
}
