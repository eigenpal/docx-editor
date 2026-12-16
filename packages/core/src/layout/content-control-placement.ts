import { weakRefOf, type WeakRefOf } from '../store/package/weak-ref.ts';
import type {
  CollectedControlIndex,
  ContentControlBoundaryWork,
  PageGeometryContribution,
} from './content-control-boundary-layout.ts';
import type { ContentControlBoundaryRecord } from './semantic-records.ts';

interface ControlPlacement {
  readonly contributions: readonly PageGeometryContribution[];
  readonly contentControls: readonly ContentControlBoundaryRecord[];
  readonly byPage: ReadonlyMap<number, readonly ContentControlBoundaryRecord[]>;
}

// Keep only the last placement and let the collector drop it even while undo retains the tree.
const previous = new WeakMap<CollectedControlIndex, WeakRefOf<ControlPlacement>>();

function sameContributions(
  before: readonly PageGeometryContribution[],
  after: readonly PageGeometryContribution[]
): boolean {
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i++) {
    const a = before[i]!;
    const b = after[i]!;
    if (a === b) continue;
    // A change outside every control often rebuilds a page that contributes no geometry.
    if (a.blocks.length || b.blocks.length || a.spans.length || b.spans.length) return false;
  }
  return true;
}

/**
 * Boundaries of w:sdt (CT_SdtBlock, CT_SdtRow, CT_SdtRun, CT_SdtCell, ECMA-376
 * Part 1 §§17.5.2.29–17.5.2.32) depend on both the collected controls and the
 * ordered geometry they cover. The index includes the header and footer parts.
 * A change in their origin changes the page contribution, even at equal page counts.
 */
export function placedControlBoundaries(
  index: CollectedControlIndex,
  contributions: readonly PageGeometryContribution[],
  project: () => readonly ContentControlBoundaryRecord[],
  work?: ContentControlBoundaryWork
): ControlPlacement {
  const last = previous.get(index)?.deref();
  if (last && sameContributions(last.contributions, contributions)) return last;
  const contentControls = project();
  const byPage = new Map<number, ContentControlBoundaryRecord[]>();
  for (const record of contentControls) {
    for (const fragment of record.fragments) {
      work && (work.pageFragments += 1);
      const list = byPage.get(fragment.pageIndex);
      const pageRecord =
        record.fragments.length === 1 ? record : { ...record, fragments: [fragment] };
      if (list) list.push(pageRecord);
      else byPage.set(fragment.pageIndex, [pageRecord]);
    }
  }
  const placement = { contributions, contentControls, byPage };
  previous.set(index, weakRefOf(placement));
  return placement;
}
