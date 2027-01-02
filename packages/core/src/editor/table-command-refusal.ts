// The refusals a table command plan returns, and the store rejections they come from.

import type { TreeOpRejection } from '../store/store/tree-op-types.ts';
import { DATA_BOUND_REASON } from './command-protection.ts';
import { cellStructureRejection } from './table-cell-structure-plan.ts';

/** A refused table command plan. */
export interface TableCommandRefusal {
  readonly ok: false;
  readonly code: 'unsupported' | 'invalidArgs' | 'locked';
  readonly reason: string;
}

/**
 * A content-control lock refuses the table edit: a locked control in the row, column, or cell
 * it changes, or a lock on a control around the table (`lock`, ECMA-376 Part 1 §17.5.2.23).
 * Chrome translates it by this sentence (`packages/i18n/src/disabled-reasons.ts`).
 */
export const TABLE_LOCKED_REASON = 'a locked content control is in this part of the table';

// w:sdt or w:customXml can wrap a whole row (CT_SdtRow, CT_CustomXmlRow,
// §§17.5.2.30, 17.5.1.5) or one cell (CT_SdtCell, CT_CustomXmlCell, §§17.5.2.32, 17.5.1.4).
export const WRAPPED_TABLE_REASON =
  'a row or cell inside a content control or custom XML prevents this table change';
export const TABLE_CARET_REASON = 'this table change would leave no visible place to type';
export const SUGGESTING_WRAPPED_ROWS_DELETION =
  'a row inside a content control or custom XML prevents tracked table deletion';

export function refusal(code: TableCommandRefusal['code'], reason: string): TableCommandRefusal {
  return { ok: false, code, reason };
}

export function mapStoreRejection(reason: TreeOpRejection, detail?: string): TableCommandRefusal {
  const cellStructure = cellStructureRejection(reason);
  if (cellStructure) return refusal(cellStructure.code, cellStructure.reason);
  switch (reason) {
    case 'unknown-table':
    case 'unknown-row':
    case 'unknown-grid-column':
      return refusal('invalidArgs', 'the table target is no longer valid');
    case 'table-has-merge':
      return refusal(
        'unsupported',
        'this table uses a legacy horizontal merge the editor cannot change'
      );
    case 'row-hides-cell':
    case 'tree-invariant':
      return refusal('unsupported', 'this table has a cell the editor cannot place in the grid');
    case 'block-required':
      return refusal('unsupported', 'the table must keep at least one row or column');
    case 'resource-limit':
      return refusal('unsupported', 'the table has reached the supported size limit');
    case 'locked':
      return refusal('locked', TABLE_LOCKED_REASON);
    case 'bound':
      return refusal('locked', DATA_BOUND_REASON);
    case 'invalidArgs':
    case 'invalid-property-value':
    case 'unsupported-property':
      return refusal('invalidArgs', detail ?? 'the table command arguments are invalid');
    default:
      return refusal('unsupported', detail ?? `the table operation was refused (${reason})`);
  }
}
