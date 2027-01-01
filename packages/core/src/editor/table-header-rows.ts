// Repeat table rows as header rows: `w:tblHeader` (CT_OnOff in CT_TrPr, ECMA-376 Part 1
// 17.4.49). A header row repeats at the top of each page that the table continues onto. The
// property applies only to a run of rows that starts at the first row; a marked row after an
// unmarked one is ignored. So the command works on the selected rows when they start inside
// that run or directly after it.
//
// The header state of a row is the state that layout uses: the row's own toggle, its table
// style, or a merge from a header row. The command writes only the rows whose state changes.

import type { OoxmlElement, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { readEditableTableTopology } from '../store/store/tree-op-table-topology.ts';
import { wmlChildNamed } from '../store/store/tree-op-table-shared.ts';
import { tableAnchorAt, type CellSelection } from '../layout/semantic-cell-selection.ts';
import { tableHeaderRowIds } from '../layout/table-caret-context.ts';
import { tableHeaderFlagOf } from '../layout/table-row-header-style.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { SemanticSelection } from '../layout/semantic-interaction.ts';
import type {
  TableHeaderRowFlag,
  TreeDocOp,
  TreeOpRejection,
} from '../store/store/tree-op-types.ts';

/** The table and the selected cells that the command reads. */
export interface HeaderRowAnchor {
  readonly tableId: string;
  readonly rowId: string;
  readonly cellIds: readonly string[];
}

/** The selected rows, by index, and the leading run of header rows. */
interface HeaderRowSpan {
  readonly first: number;
  readonly last: number;
  readonly headerRows: number;
  /** The table's `w:tr` elements, in order. */
  readonly rows: readonly OoxmlElement[];
  readonly styled: boolean;
}

/** Why the command cannot run on these rows. */
export const HEADER_ROW_START_REASON = 'header rows must start at the first row of the table';

/** The rows repeat only because a merged cell from a header row covers them. */
export const HEADER_ROW_MERGED_REASON =
  'a merged cell from a header row keeps these rows in the header rows';

/** A refusal: a sentence, or a store rejection that the table planner maps. */
type HeaderRowRefusal =
  | { readonly ok: false; readonly reason: string }
  | { readonly ok: false; readonly rejection: TreeOpRejection };

type SpanResult = { readonly ok: true; readonly span: HeaderRowSpan } | HeaderRowRefusal;

function headerRowSpan(
  part: OoxmlPart,
  layout: SemanticLayout,
  anchor: HeaderRowAnchor
): SpanResult {
  const topo = readEditableTableTopology(part.root, anchor.tableId);
  if (!topo.ok) {
    const rejection = topo.reason === 'duplicate-node-id' ? 'unknown-table' : topo.reason;
    return { ok: false, rejection };
  }
  const headerIds = tableHeaderRowIds(layout, anchor.tableId) ?? new Set<string>();
  const rows = topo.topology.rows.map((entry) => entry.row);
  const selected = new Set(anchor.cellIds);
  let first = -1;
  let last = -1;
  topo.topology.rows.forEach((entry, index) => {
    if (entry.row.id !== anchor.rowId && !entry.cells.some((cell) => selected.has(cell.id))) return;
    if (first === -1) first = index;
    last = index;
  });
  if (first === -1) return { ok: false, reason: 'the selection is not inside a table' };
  let headerRows = 0;
  while (headerRows < rows.length && headerIds.has(rows[headerRows]!.id)) headerRows += 1;
  const tblPr = wmlChildNamed(topo.topology.table, 'tblPr');
  const styled = tblPr !== undefined && wmlChildNamed(tblPr, 'tblStyle') !== undefined;
  return { ok: true, span: { first, last, headerRows, rows, styled } };
}

/**
 * The flag that turns one header row off. A row's own toggle comes off. A table style can
 * also turn the row on, so a row in a styled table gets `w:val="0"`.
 */
function offFlag(span: HeaderRowSpan, index: number): TableHeaderRowFlag['flag'] | null {
  const own = tableHeaderFlagOf(wmlChildNamed(span.rows[index]!, 'trPr'));
  if (own === false) return null;
  if (span.styled) return 'off';
  // Without a style, a row with no toggle of its own is on only through a merge: no flag helps.
  return own === true ? 'clear' : null;
}

/**
 * The edit that turns the selected rows into header rows, or turns them back into body rows
 * when they all repeat already. Turning rows off also turns off the header rows below them,
 * because those rows no longer join the first row.
 */
export function planToggleHeaderRow(
  part: OoxmlPart,
  layout: SemanticLayout,
  anchor: HeaderRowAnchor
): { readonly ok: true; readonly op: TreeDocOp } | HeaderRowRefusal {
  const result = headerRowSpan(part, layout, anchor);
  if (!result.ok) return result;
  const { span } = result;
  if (span.first > span.headerRows) return { ok: false, reason: HEADER_ROW_START_REASON };
  const flags: TableHeaderRowFlag[] = [];
  if (span.last < span.headerRows) {
    for (let index = span.first; index < span.headerRows; index += 1) {
      const flag = offFlag(span, index);
      if (flag) flags.push({ rowId: span.rows[index]!.id, flag });
    }
  } else {
    // Each row up to the last selected one gets its own toggle. A row that only a merge or the
    // table style keeps in the header rows gets one too, so the run stays contiguous in the
    // saved rows (17.4.49) and does not depend on the merge or the style.
    for (let index = 0; index <= span.last; index += 1) {
      const row = span.rows[index]!;
      if (tableHeaderFlagOf(wmlChildNamed(row, 'trPr')) !== true)
        flags.push({ rowId: row.id, flag: 'on' });
    }
  }
  // Every row left on has its own toggle off: a vertical merge (17.4.84) keeps it a header.
  if (flags.length === 0) return { ok: false, reason: HEADER_ROW_MERGED_REASON };
  return {
    ok: true,
    op: { op: 'setTableProperties', tableId: anchor.tableId, headerRowFlags: flags },
  };
}

/** Whether every selected row repeats as a header row: the checked state of the command. */
export function headerRowActive(
  part: OoxmlPart,
  layout: SemanticLayout,
  selection: SemanticSelection,
  cellSelection: CellSelection | null
): boolean {
  const anchor = tableAnchorAt(layout, selection.head.paragraphId, cellSelection);
  if (!anchor) return false;
  const result = headerRowSpan(part, layout, anchor);
  return result.ok && result.span.last < result.span.headerRows;
}
