import { sameCellBlocks } from './semantic-fragment-signature.ts';
// Reuse a single cell of a paginated w:tblpPr table (CT_TblPPr, ECMA-376
// Part 1 §17.4.57), or an existing FORMTEXT result (§17.16.5.22). A field can sit
// in a taller w:vMerge (CT_VMerge, §17.4.84) than the row where it starts.
// Placing that row against its own height would cut off the merged content.
import type { OoxmlElement, OoxmlNode } from '../store/package/ooxml-tree.ts';
import { bodyLineId } from './body-line-id.ts';
import { isOutOfFlowFragment } from './fragment-flow.ts';
import type {
  BlockFragmentRecord,
  LayoutBox,
  PageRecord,
  TableFragmentRecord,
} from './semantic-records.ts';
import { layoutRowFragment, type TableFlowDeps } from './semantic-table-layout.ts';
import type { SemanticTableRow, SemanticTableStructure } from './semantic-table.ts';
import { finalizedWithHeadroom, withBudgetProof } from './table-budget-proof.ts';
import { registerEditedTableCellBreakKeys } from './table-cell-break-keys.ts';
import { measuringFlowDeps } from './table-probe-deps.ts';
import { inlineControlParagraph } from './table-text-change.ts';
import { inlineCellParagraph } from './table-row-probe-reuse.ts';
import { editableTableParagraph } from './table-ordinary-paragraph.ts';
import { paragraphMergeGroupOf } from './story-roots.ts';
import { styleSeparatorMembersOf } from './style-separator-group.ts';
import { tableBordersCollapse } from './table-cell-spacing.ts';

// The elements w:ins and w:del (CT_RunTrackChange, ECMA-376 Part 1 §§17.13.5.18,
// 17.13.5.14) can wrap ordinary runs. Place both versions of the row
// to publish fresh revision ranges. Keep joined paragraphs on the full path.
function supportsCellUpdate(block: OoxmlNode): boolean {
  return (
    inlineCellParagraph(block) ||
    inlineControlParagraph(block) ||
    (block.kind === 'paragraph' &&
      !paragraphMergeGroupOf(block) &&
      !styleSeparatorMembersOf(block) &&
      block.children.some(
        (child) => child.kind === 'revisionInsert' || child.kind === 'revisionDelete'
      ) &&
      editableTableParagraph(block))
  );
}

function sameBox(a: LayoutBox, b: LayoutBox): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function sameLineGeometry(
  a: BlockFragmentRecord,
  b: BlockFragmentRecord,
  paragraphId: string
): boolean {
  if (a.kind !== 'paragraph' || b.kind !== 'paragraph') return false;
  return (
    a.paragraphId === paragraphId &&
    b.paragraphId === paragraphId &&
    !!a.paragraphEnd &&
    !!b.paragraphEnd &&
    !!a.clipToBox === !!b.clipToBox &&
    sameBox(a.box, b.box) &&
    a.lines.length > 0 &&
    a.lines.length === b.lines.length &&
    a.lines.every((line, i) => {
      const nextLine = b.lines[i]!;
      return (
        line.baseline === nextLine.baseline &&
        line.breakAfter === nextLine.breakAfter &&
        line.manualBreakAfter === nextLine.manualBreakAfter &&
        sameBox(line.box, nextLine.box)
      );
    })
  );
}

/**
 * Use fixed columns (w:tblLayout, CT_TblLayoutType, §17.4.52). A merged
 * head can extend past its first row, so never infer its vertical alignment
 * (w:vAlign, CT_VerticalJc, §17.4.83) or clip (w:trHeight, CT_Height,
 * §17.4.80) from that row. Other cells must keep their complete line geometry.
 * Compare the old and new heights at both the actual and the probe origins.
 * A line count change, a clipped head or changed metrics need full pagination.
 */
export function updateFixedCell(
  before: OoxmlElement,
  after: OoxmlElement,
  pages: readonly PageRecord[],
  deps: TableFlowDeps,
  previous: SemanticTableRow,
  row: SemanticTableRow,
  structure: SemanticTableStructure,
  { page, fragment, index }: { page: PageRecord; fragment: TableFragmentRecord; index: number }
) {
  const oldRow = fragment.rows[index]!;
  // Interior rows have no page-edge border adjustments. A split or repeated
  // row would also need its cursor and line ids on the other occurrences.
  if (
    !index ||
    index === fragment.rows.length - 1 ||
    isOutOfFlowFragment(fragment) ||
    oldRow.isContinuation ||
    oldRow.hasContinuation ||
    oldRow.isHeaderRepeat ||
    !finalizedWithHeadroom(fragment)
  )
    return null;
  if (
    !structure.layoutFixed ||
    !tableBordersCollapse(structure) ||
    row.isHeader ||
    row.cells.length !== previous.cells.length ||
    deps.showFieldCodes ||
    deps.pageExclusionZones?.().length ||
    row.cells.some(
      (cell) =>
        cell.textDirection !== 'horizontal' ||
        cell.blocks.some((block) => !supportsCellUpdate(block) || deps.listItems?.has(block.id))
    )
  )
    return null;
  // Require exactly one changed cell. Its paragraphs must keep their
  // order and ids, with no split or nested story.
  let at = -1;
  for (let i = 0; i < row.cells.length; i++) {
    const current = row.cells[i]!;
    const old = previous.cells[i]!;
    if (current === old) continue;
    if (
      at !== -1 ||
      !current.blocks.length ||
      current.blocks.length !== old.blocks.length ||
      old.blocks.some(
        (block, i) => block.id !== current.blocks[i]!.id || !supportsCellUpdate(block)
      )
    )
      return null;
    at = i;
  }
  const cell = row.cells[at];
  const prior = previous.cells[at];
  if (
    !cell ||
    cell.vMergeContinue ||
    cell.hideEndMark ||
    (cell.headsVerticalMerge && (row.height.rule === 'exact' || cell.vAlign !== 'top')) ||
    prior?.id !== cell.id
  )
    return null;
  // wp:wrapNone (CT_WrapNone, ECMA-376 Part 1 §20.4.2.15) cannot
  // exclude text. Keep only drawings anchored outside this cell.
  if (
    page.anchoredDrawings?.some(
      (drawing) =>
        (drawing.wrap !== 'inFront' && drawing.wrap !== 'behind') ||
        cell.blocks.some(
          (block) => drawing.anchorParagraphId === block.id || drawing.paragraphId === block.id
        )
    )
  )
    return null;
  const published = oldRow.cells[at];
  if (
    published?.id !== cell.id ||
    published.blocks.length !== cell.blocks.length ||
    index + (published.rowSpan ?? 1) > fragment.rows.length
  )
    return null;

  const base = measuringFlowDeps(deps, false);
  const oldKeys = new Set<string>();
  const newKeys = new Set<string>();
  const compare = (left: number, top: number, actual: boolean) => {
    const place = (input: SemanticTableRow, keys: Set<string>) =>
      layoutRowFragment(input, structure.columnWidthsPt, left, top, false, 0, {
        ...base,
        nextLineId: bodyLineId,
        onCellBreakKey: actual ? (key) => keys.add(key) : undefined,
      });
    const first = place(previous, oldKeys);
    const second = place(row, newKeys);
    const old = first.record.cells[at]!.blocks;
    const next = second.record.cells[at]!.blocks;
    // A w:tc (CT_Tc, ECMA-376 Part 1 §17.4.65) can contain several w:p
    // (CT_P, §17.3.1.22), including more than one FORMTEXT result. Check
    // every paragraph. A change can move later lines inside a fixed-height cell.
    if (
      first.remainder ||
      second.remainder ||
      first.bottom !== second.bottom ||
      old.length !== cell.blocks.length ||
      next.length !== old.length ||
      old.some((block, i) => !sameLineGeometry(block, next[i]!, cell.blocks[i]!.id)) ||
      (actual && !sameCellBlocks(old, published.blocks))
    )
      return;
    return next;
  };
  const blocks = compare(fragment.box.x, oldRow.box.y, true);
  if (!blocks || !compare(0, 0, false)) return null;

  const cells = oldRow.cells.slice();
  cells[at] = { ...published, blocks };
  const rows = fragment.rows.slice();
  rows[index] = { ...oldRow, cells };
  const replacement = withBudgetProof({ ...fragment, rows }, true);
  registerEditedTableCellBreakKeys(after, before, oldKeys, newKeys);
  return {
    pages: pages.map((page) =>
      page.fragments.includes(fragment)
        ? { ...page, fragments: page.fragments.map((f) => (f === fragment ? replacement : f)) }
        : page
    ),
    lineDelta: 0,
    replacements: new Map([[fragment, replacement]]),
    textStructure: structure,
  };
}
