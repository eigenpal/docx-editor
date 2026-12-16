import type { RefFieldContext } from './field-ref.ts';

/** Ceiling on live-resolved REF fields per story; fields past it keep their cached results. */
const MAX_REF_FIELDS_PER_STORY = 512;
const truncatedContexts = new WeakSet<RefFieldContext>();
export function needsManualReferenceScan(context: RefFieldContext) {
  return truncatedContexts.has(context);
}
// An explicit action may cover several bounded store operations. Keep its temporary
// index separate from the live layout cache and the session's calibration decisions.
export const MAX_MANUAL_FIELD_RESULTS = 4096;
export interface ManualReferences {
  paragraph(id: string): boolean;
  field(paragraphId: string, fieldId: string): boolean;
  overLimit?: boolean;
}

/** Limit live lookups and explicit updates independently. Keep scanning bookmarks
 * in later blocks even when no more field anchors can enter the index. */
export function referenceBudget(manual?: ManualReferences) {
  let total = 0;
  let truncated = false;
  return {
    include<T extends { readonly anchorId: string; readonly spec: unknown }>(
      paragraphId: string,
      fields: readonly T[]
    ): readonly T[] | null {
      if (!manual) {
        const remaining = MAX_REF_FIELDS_PER_STORY - total;
        if (fields.length > remaining) truncated = true;
        if (!remaining) return null;
        total += Math.min(remaining, fields.length);
        return fields.length <= remaining ? fields : fields.slice(0, remaining);
      }
      if (manual.overLimit) return null;
      if (!manual.paragraph(paragraphId)) return [];
      const included = fields.filter(
        (field) => field.spec && manual.field(paragraphId, field.anchorId)
      );
      total += included.length;
      if (total > MAX_MANUAL_FIELD_RESULTS) {
        manual.overLimit = true;
        return null;
      }
      return included;
    },
    finish(context: RefFieldContext) {
      if (truncated) truncatedContexts.add(context);
    },
  };
}
