// Private, transaction-local output. The editor discards it on refusal. It never
// enters a replicated op, a journal, or a document snapshot.
import { findNode, parentNodeOf } from '../package/ooxml-edit.ts';
import type { OoxmlPart } from '../package/ooxml-tree.ts';
import {
  collectRevisionSites,
  type RevisionOpAction,
  type RevisionSite,
} from './tree-op-revisions.ts';
import type { RowMoveDecision } from './revision-moved-row-decision.ts';
import { isContentRevisionKind } from '../package/ooxml-shared.ts';
import { revisionAttribute, tableRevisionTarget } from './revision-table-plan.ts';
import type { Resolution } from './revision-rebuild-helpers.ts';
import type { TreeDocOp } from './tree-op-types.ts';

export interface RevisionEffect {
  readonly partName: string;
  readonly siteId: string;
  readonly action: RevisionOpAction;
  readonly cause: 'resolved' | 'removed-content' | 'row-move';
}
const capture = Symbol('resolution effects');
export type ResolutionOptions = { readonly [capture]: RevisionEffect[][] };

export function captureResolutions(output: RevisionEffect[][]): ResolutionOptions {
  return { [capture]: output };
}

export function resolutionOptions(options: object, op: TreeDocOp) {
  if (!(capture in options)) return;
  if (
    op.op === 'acceptRevision' ||
    op.op === 'rejectRevision' ||
    op.op === 'acceptAllRevisions' ||
    op.op === 'rejectAllRevisions'
  )
    return captureResolutions((options as ResolutionOptions)[capture]);
}

interface ResolutionPlan {
  readonly actions: ReadonlyMap<string, Resolution>;
  readonly removeStructures: ReadonlySet<string>;
  readonly dropMarks: ReadonlySet<string>;
  readonly relocate: ReadonlyMap<string, readonly { id: string }[]>;
}

/** Read ancestry before rebuilding transfers the part index. Confirm each site's
 * removal against the settled part, including retained rows and protected sites. */
export function recordResolution(
  options: object | undefined,
  part: OoxmlPart,
  sites: readonly RevisionSite[],
  rows: RowMoveDecision,
  plan: ResolutionPlan,
  action: RevisionOpAction
) {
  if (!options || !(capture in options)) return;
  const output = (options as ResolutionOptions)[capture];
  const selected = new Set(rows.matched.map((site) => site.node.id));
  const relocated = new Set(
    [...plan.relocate.values()].flatMap((nodes) => nodes.map((node) => node.id))
  );
  const emptied = new Set<string>();
  const effects: RevisionEffect[] = [];
  for (const site of sites) {
    const siteId = site.node.id;
    const own = rows.actionOf(site);
    const structural = tableRevisionTarget(part, site);
    const direct = selected.has(siteId) || plan.actions.has(siteId) || plan.dropMarks.has(siteId);
    let swept = false;
    // A nested suggestion disappears with its enclosing content even when
    // Accept All selected both. A structural mark decides its own row or cell.
    for (let parent = site.parent; parent && !swept; parent = parentNodeOf(part, parent.id)) {
      if (relocated.has(parent.id)) break;
      if (
        plan.actions.get(parent.id) === 'remove' ||
        (plan.removeStructures.has(parent.id) &&
          !structural &&
          !site.node.localName.startsWith('move'))
      )
        swept = true;
    }
    if (!swept && !direct) continue;
    effects.push({
      partName: part.name,
      siteId,
      action: swept ? 'reject' : own,
      cause: swept ? 'removed-content' : own !== action ? 'row-move' : 'resolved',
    });
  }
  // A wrapper merged with another piece of a pending change is not a
  // rejection. Only the rebuild knows which wrappers it actually emptied.
  return {
    emptied,
    finish(after: OoxmlPart) {
      for (const siteId of emptied)
        effects.push({ partName: part.name, siteId, action: 'reject', cause: 'removed-content' });
      effects.push(...lostWithProperties(part, after, sites, effects));
      output.push(effects.filter((effect) => !findNode(after, effect.siteId)));
    },
  };
}

/**
 * Suggestions on properties that left with the properties around them. Joining two paragraphs
 * drops one `w:pPr` with its `w:pPrChange` (CT_PPrChange, ECMA-376 Part 1 §17.13.5.29), and
 * rejecting that record drops a list tracked by `w:numPr/w:ins` (CT_NumPr, §17.3.1.19). Content
 * wrappers are left out: the rebuild can merge two pieces of a change that stays pending.
 */
function lostWithProperties(
  part: OoxmlPart,
  after: OoxmlPart,
  sites: readonly RevisionSite[],
  effects: readonly RevisionEffect[]
): RevisionEffect[] {
  const recorded = new Set(effects.map((effect) => effect.siteId));
  const lost = sites.filter(
    ({ node, parent }) =>
      !recorded.has(node.id) &&
      !isContentRevisionKind(node.kind) &&
      parent !== null &&
      PROPERTY_PARENTS.has(parent.localName) &&
      !findNode(after, node.id)
  );
  if (lost.length === 0) return [];
  // A rebuild can also copy a pending record to a node with a new id.
  const before = new Set(sites.map((site) => site.node.id));
  const copied = new Set(
    collectRevisionSites(after)
      .filter((site) => !before.has(site.node.id))
      .map(recordAddress)
  );
  return lost
    .filter((site) => !copied.has(recordAddress(site)))
    .map((site) => ({
      partName: part.name,
      siteId: site.node.id,
      action: 'reject',
      cause: 'removed-content',
    }));
}

const PROPERTY_PARENTS = new Set(['pPr', 'rPr', 'numPr']);

function recordAddress({ node }: RevisionSite): string {
  const attributes = ['id', 'author', 'date'].map((name) => revisionAttribute(node, name) ?? null);
  return JSON.stringify([node.localName, ...attributes]);
}
