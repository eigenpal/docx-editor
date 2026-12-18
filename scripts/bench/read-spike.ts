// Experiments only. Each benchmark session creates its own readers.
import { coveredTocRemoval } from '../../packages/core/src/editor/range-toc-removal.ts';
import {
  currentFieldResultsMode,
  type FieldResultsMode,
} from '../../packages/core/src/store/package/field-result-mode.ts';
import type { OoxmlPart } from '../../packages/core/src/store/package/ooxml-tree.ts';
import { createRecentRootCache } from '../../packages/core/src/store/store/recent-root-cache.ts';
import {
  isBreakOnlyFragment,
  pastLeadingBreaks,
} from '../../packages/core/src/layout/paragraph-start-page.ts';
import { paragraphFragmentsOf } from '../../packages/core/src/layout/semantic-record-queries.ts';
import type { PageRecord } from '../../packages/core/src/layout/semantic-records.ts';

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

type Position = { readonly paragraphId: string; readonly offset: number };

// Fuse the walks behind pastLeadingBreaks. A self-target records a text start.
// A different target skips a break-only paragraph. Only paragraphEnd proves that
// a later continuation cannot override that second answer.
function breakIndex(pages: readonly PageRecord[], maxEntries: number) {
  const targets = new Map<string, Position>();
  const completed = new Set<string>();
  const continuing = new Set<string>();
  const pending = new Map<string, boolean>();
  const weight = () => completed.size + continuing.size + pending.size + targets.size;
  let next = 0;
  function read(position: Position): Position {
    const requested = position.paragraphId;
    while (next < pages.length && !completed.has(requested) && !continuing.has(requested)) {
      for (const fragment of paragraphFragmentsOf(pages[next++]!)) {
        const id = fragment.paragraphId;
        if (continuing.has(id)) {
          if (fragment.paragraphEnd) {
            continuing.delete(id);
            completed.add(id);
          }
          continue;
        }
        if (isBreakOnlyFragment(fragment)) {
          pending.set(id, !!fragment.paragraphEnd);
          continue;
        }
        if (fragment.paragraphEnd) completed.add(id);
        else continuing.add(id);
        if (!pending.size && fragment.fragmentIndex === 0) continue;
        const start = { paragraphId: id, offset: fragment.range.start };
        if (fragment.fragmentIndex > 0) targets.set(id, start);
        for (const [waiting, ended] of pending) {
          if (waiting === id) continue;
          targets.set(waiting, start);
          if (ended) completed.add(waiting);
        }
        pending.clear();
      }
      if (next === pages.length) {
        continuing.clear();
        completed.clear();
        pending.clear();
      } else if (weight() > maxEntries) {
        // Completed paragraphs have no further fragments. Forgetting them can
        // advance a later read farther, but cannot change a target or repeat a page.
        const found = completed.has(requested);
        completed.clear();
        if (found) break;
      }
    }
    const target = targets.get(position.paragraphId);
    if (
      !target ||
      (target.paragraphId === position.paragraphId && position.offset >= target.offset)
    ) {
      return position;
    }
    return target;
  }
  return { read, weight };
}

// The budget applies between calls. The reference reader caches full maps by page
// list, so give it a temporary key on overflow. History can keep the live list alive.
export function createBreakRead({
  maxEntries = 10_000,
  onOverflow,
}: { maxEntries?: number; onOverflow?: () => void } = {}) {
  const recent = createRecentRootCache<ReturnType<typeof breakIndex> | null>(1);
  return (pages: readonly PageRecord[], position: Position) => {
    let index = recent.get(pages);
    if (index === null) return pastLeadingBreaks(pages.slice(), position);
    if (!index) {
      index = breakIndex(pages, maxEntries);
      recent.set(pages, index);
    }
    const result = index.read(position);
    if (index.weight() > maxEntries) {
      recent.set(pages, null);
      onOverflow?.();
    }
    return result;
  };
}
