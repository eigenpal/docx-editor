import { forReadBlocks, readOmitsElements } from '../package/ooxml-read-metadata.ts';
import { isContentRevisionKind } from '../package/ooxml-shared.ts';
import { WML_NAMESPACE_URI, type OoxmlElement, type OoxmlNode } from '../package/ooxml-tree.ts';
import { keepsSubtreeMemo } from '../package/subtree-memo-policy.ts';
import { REVISION_PROPERTY_CONTAINERS } from './revision-property-records.ts';
import { containsRangeCache, subtreeSitesCache } from './revision-subtree-cache.ts';
import { CELL_REVISION_NAMES } from './revision-table-plan.ts';
import type { RevisionSite } from './tree-op-revisions.ts';

/** The shared property-history vocabulary prevents read/write classification drift. */
export const PROPERTY_CHANGE_NAMES: ReadonlySet<string> = new Set(
  REVISION_PROPERTY_CONTAINERS.keys()
);
/** The two members of `EG_ParaRPrTrackChanges` that record a MOVE of the paragraph mark. */
export const MARK_MOVE_NAMES: ReadonlySet<string> = new Set(['moveFrom', 'moveTo']);

const REVISION_ELEMENTS = [
  'ins',
  'del',
  'numberingChange',
  ...MARK_MOVE_NAMES,
  ...CELL_REVISION_NAMES,
  ...PROPERTY_CHANGE_NAMES,
  // w:moveFromRangeStart and w:moveToRangeStart (CT_MoveBookmark, §§17.13.5.24, 17.13.5.28).
  'moveFromRangeStart',
  'moveToRangeStart',
];

/** Cheap canonical preflight for an element that may produce a review revision item. @internal */
export function isPotentialRevisionElement(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' &&
    node.namespaceUri === WML_NAMESPACE_URI &&
    (isContentRevisionKind(node.kind) ||
      MARK_MOVE_NAMES.has(node.localName) ||
      CELL_REVISION_NAMES.has(node.localName) ||
      PROPERTY_CHANGE_NAMES.has(node.localName) ||
      node.localName === 'ins' ||
      node.localName === 'del' ||
      node.kind === 'moveFromRangeStart' ||
      node.kind === 'moveToRangeStart')
  );
}

const NO_SITES: readonly RevisionSite[] = Object.freeze([]);

export function readWithoutRevisions(root: OoxmlElement, retainAcrossReads: boolean): boolean {
  // w:ins and w:del (CT_RunTrackChange, ECMA-376 Part 1 §§17.13.5.18,
  // 17.13.5.14) are only two possible sites. Include property and cell
  // records, legacy numbering and independent move ranges too.
  if (!readOmitsElements(root, REVISION_ELEMENTS)) return false;
  if (retainAcrossReads && !subtreeSitesCache.has(root)) {
    forReadBlocks(root, (block) => {
      subtreeSitesCache.set(block, NO_SITES);
      if (keepsSubtreeMemo(block)) containsRangeCache.set(block, false);
    });
    subtreeSitesCache.set(root, NO_SITES);
  }
  return true;
}
