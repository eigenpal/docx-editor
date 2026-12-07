/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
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
