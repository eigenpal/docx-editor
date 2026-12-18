// Stage only direct w:rPr (CT_RPr, ECMA-376 Part 1 §17.3.2.28),
// w:pPr (CT_PPr, §17.3.1.26), and w:numPr (CT_NumPr, §17.3.1.19)
// edits. All slices run the ordinary validation and mutation primitives.
// The caller never publishes an intermediate part or history entry.
import { currentFieldResultsMode, withFieldResultsMode } from '../package/field-result-mode.ts';
import { nodeIndexSteps } from '../package/ooxml-edit.ts';
import { mintStates, partIndexes } from '../package/ooxml-index-storage.ts';
import { withPart, type OoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlElement, OoxmlPart } from '../package/ooxml-tree.ts';
import { withPreparedFormat } from './prepared-body-format.ts';
import type { ImpactClass, TreeDocOp } from './tree-op-types.ts';
import { TreeDocumentStore } from './tree-store.ts';

const lastDraft = new WeakMap<object, OoxmlElement>();
const impacts: readonly ImpactClass[] = [
  'text-local',
  'paragraph-local',
  'flow-structural',
  'global',
];

export function isBodyFormat(op: TreeDocOp) {
  return (
    (op.op === 'setRunProperties' ||
      op.op === 'setParagraphProperties' ||
      op.op === 'setParagraphMarkProperties' ||
      op.op === 'setListNumbering' ||
      op.op === 'setListLevel') &&
    !op.revision
  );
}

/** One isolated writer. The original part stays readable while slices run. */
export function createBodyFormatDraft(pkg: OoxmlPackage, before: OoxmlPart) {
  const mode = currentFieldResultsMode();
  const root = Object.freeze({ ...before.root });
  // Independent indexes, one monotone allocation frontier. A cancelled
  // draft cannot recycle an id that a simultaneous live edit has used.
  const lineage = mintStates.get(before.root);
  if (lineage) mintStates.set(root, lineage);
  const index = nodeIndexSteps(root);
  const store = new TreeDocumentStore(withPart(pkg, { ...before, root }), before.name, {
    historyLimit: 0,
  });
  const operations: TreeDocOp[] = [];
  const dirty = new Set<string>();
  const dependencies = new Set<string>();
  let impact: ImpactClass = 'text-local';
  let failed = false;

  function apply(chunk: readonly TreeDocOp[]): boolean {
    if (failed || !chunk.every(isBodyFormat)) {
      failed = true;
      return false;
    }
    const result = store.transact(
      (ctx) => {
        for (const op of chunk) if (!ctx.apply(op)) break;
      },
      { recordsHistory: false, fieldResults: mode }
    );
    if (
      !result.ok ||
      result.change?.caret ||
      result.change?.splitJoin.length ||
      result.change?.deleted.length ||
      result.change?.created.length
    ) {
      failed = true;
      return false;
    }
    const { change } = result;
    for (const op of chunk) operations.push(op);
    if (change) {
      for (const id of change.dirty) dirty.add(id);
      for (const key of change.dependencyKeys) dependencies.add(key);
      if (impacts.indexOf(change.impact) > impacts.indexOf(impact)) impact = change.impact;
    }
    return true;
  }

  return {
    index,
    apply,
    part: () => store.part,
    publish<T>(commit: (ops: readonly TreeDocOp[]) => T): T {
      if (failed) throw new Error('incomplete-format');
      const after = store.part;
      if (lineage) {
        // Keep only one extra lookup index for Undo. Older history entries
        // still share the immutable tree and can rebuild on demand.
        const old = lastDraft.get(lineage);
        if (old && old !== before.root) partIndexes.delete(old);
        lastDraft.set(lineage, before.root);
      }
      const effect = {
        dirty: [...dirty],
        created: [],
        deleted: [],
        dependencyKeys: [...dependencies],
        impact,
      };
      return withFieldResultsMode(mode, () =>
        withPreparedFormat({ before, after, effect, ops: operations, mode }, () =>
          commit(operations)
        )
      );
    },
  };
}
