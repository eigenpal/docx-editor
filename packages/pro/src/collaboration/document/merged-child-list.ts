/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A merged w:pPr (CT_PPr, ECMA-376 Part 1 §17.3.1.26) or final w:sectPr
 * (CT_SectPr, §17.6.17) shows children from concurrent copies in shared order.
 * Address each listing in its own copy. Relisting untouched children changes which
 * undo step owns them, so undo can remove another participant's properties.
 */
import type { LogicalId } from './identity.ts';
import type { JournalProjection } from './journal-projection.ts';
import type { SharedEffect } from './shared-effect.ts';

type Splice = Extract<SharedEffect, { kind: 'spliceChildren' }>;

export function mergedChildList(
  raw: JournalProjection,
  parent: LogicalId,
  copies: readonly LogicalId[],
  emit: (effect: Splice) => void
) {
  const parents = [parent, ...copies];
  const childrenOf = (id: LogicalId) => raw.node(id)!.children;
  const children = () => (copies.length ? parents.flatMap(childrenOf) : childrenOf(parent));
  // A move's destination is measured after removing the moved child.
  const position = (index: number, excluding?: LogicalId) => {
    if (!copies.length) return { parent, index };
    for (const id of parents) {
      const entries = childrenOf(id);
      const length =
        excluding === undefined
          ? entries.length
          : entries.reduce((count, child) => count + Number(child !== excluding), 0);
      if (index <= length) return { parent: id, index };
      index -= length;
    }
    throw new RangeError('Invalid merged child index');
  };
  const splice = (effect: Splice) => {
    if (!copies.length) return emit(effect);
    // Work backwards: removing a suffix leaves every earlier index unchanged.
    let end = effect.start + effect.deleteCount;
    let limit = children().length;
    for (let at = parents.length - 1; at >= 0 && end > effect.start; at--) {
      const id = parents[at]!;
      const begin = limit - childrenOf(id).length;
      const start = Math.max(begin, effect.start);
      if (end > start) {
        emit({
          ...effect,
          parentLogicalId: id,
          start: start - begin,
          deleteCount: end - start,
          childLogicalIds: [],
        });
        end = start;
      }
      limit = begin;
    }
    if (effect.childLogicalIds.length) {
      const target = position(effect.start);
      emit({ ...effect, parentLogicalId: target.parent, start: target.index, deleteCount: 0 });
    }
  };
  return { children, position, splice };
}
