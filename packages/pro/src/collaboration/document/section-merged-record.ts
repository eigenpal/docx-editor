/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { DocumentRegistry } from './registry.ts';
import type { LogicalId } from './identity.ts';
import { isElementRecord, type SharedRecord } from './schema.ts';
import { mergedMarginAttributes, mergesAttributes } from './section-singletons.ts';

/**
 * `record` as a replica shows it: a `w:pgMar` that won a concurrent group takes the sides that
 * its hidden copies changed and it did not (`mergedMarginAttributes`). Any other record, or one
 * with no copies, is returned as it is.
 */
export function shownRecord(
  record: SharedRecord | null,
  copies: readonly LogicalId[] | undefined,
  recordOf: (id: LogicalId) => SharedRecord | null
): SharedRecord | null {
  if (!record || !isElementRecord(record) || !copies?.length || !mergesAttributes(record)) {
    return record;
  }
  const others = copies.flatMap((id) => {
    const copy = recordOf(id);
    return copy && isElementRecord(copy) ? [copy.attributes] : [];
  });
  const attributes = mergedMarginAttributes(record.attributes, others);
  return attributes ? { ...record, attributes } : record;
}

/**
 * `childIds` with the adopted children and the children of hidden property copies appended in
 * their shared order. `between` runs after the adopted children, with the IDs listed so far.
 */
export function appendMergedChildren(
  childIds: LogicalId[],
  registry: DocumentRegistry,
  parent: LogicalId,
  copies: readonly LogicalId[] | undefined,
  between?: (childIds: LogicalId[], listed: Set<LogicalId>) => LogicalId[]
): LogicalId[] {
  // A set for membership: a peer can give a merged copy as many children as a record holds.
  const listed = new Set(childIds);
  let result = childIds;
  const append = (id: LogicalId): void => {
    if (listed.has(id)) return;
    listed.add(id);
    result.push(id);
  };
  for (const id of registry.adoptedChildren(parent)) append(id);
  if (between) result = between(result, listed);
  for (const copy of copies ?? []) {
    const record = registry.record(copy);
    if (record && isElementRecord(record)) {
      for (const id of record.childIds) append(id);
    }
  }
  return result;
}
