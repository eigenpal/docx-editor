import { shiftedHeaderRepeat } from '../layout/table-header-repeat-reuse.ts';
import { reindexAndRestackPages } from '../layout/page-restacking.ts';
import { carryPageParagraphNames, paragraphFragmentsOnPage } from '../layout/story-fragments.ts';
import type { PageRecord, TableRowFragmentRecord } from '../layout/semantic-records.ts';
import type { SemanticSelection } from '../layout/semantic-interaction.ts';

// AutoFit (w:tblLayout, CT_TblLayoutType, ECMA-376 Part 1 §17.4.52)
// can move a cell's last line hundreds of pages in either direction.
// Match the old screen by its last complete w:tr (CT_Row, §17.4.78),
// not its page number. Only a text edit in one w:tc (CT_Tc, §17.4.65)
// can use this join. The live pass keeps all its rows and finishes normally.
export function tablePreviewPages(
  previous: readonly PageRecord[],
  leading: readonly PageRecord[],
  after: number,
  selection: SemanticSelection
): PageRecord[] | undefined {
  const page = leading.at(-1);
  const table = page?.fragments.at(-1);
  if (
    !page ||
    table?.kind !== 'table' ||
    table.positioned ||
    page.anchoredDrawings?.length ||
    page.footnotes ||
    page.contentControls?.length ||
    page.endnotes
  )
    return;
  const { anchor, head } = selection;
  if (anchor.paragraphId !== head.paragraphId || anchor.offset !== head.offset) return;
  const before = previous[after - 1]?.fragments.at(-1);
  if (before?.kind !== 'table' || before.tableId !== table.tableId || before.positioned) return;
  const last = before.rows.at(-1);
  if (
    !last ||
    !complete(last) ||
    last.rowIndex < (table.rows[0]?.rowIndex ?? 0) ||
    last.rowIndex > (table.rows.at(-1)?.rowIndex ?? -1)
  )
    return;
  const at = table.rows.findIndex((row) => row.id === last.id && row.rowIndex === last.rowIndex);
  if (at < 0 || !complete(table.rows[at]!)) return;

  // Check only the four pages above the join for the end of the edited
  // w:p (CT_P, §17.3.1.22). Never use the shortened page
  // for the caret or read the paragraph index of a growing layout.
  if (
    !leading
      .slice(-5, -1)
      .some((sheet) =>
        paragraphFragmentsOnPage(sheet).some(
          (p) =>
            p.paragraphId === head.paragraphId &&
            p.paragraphEnd &&
            p.lines.some((line) => line.range.start <= head.offset && head.offset <= line.range.end)
        )
      )
  )
    return;
  const rows = table.rows.slice(0, at + 1);

  const end = rows[at]!.box;
  const box = { ...table.box, height: end.y + end.height - table.box.y };
  const fragments = [...page.fragments.slice(0, -1), { ...table, rows, box }];
  const tail = previous.slice(after);
  const pages = [...leading.slice(0, -1), { ...page, fragments }, ...tail];
  // The continued w:tbl (CT_Tbl, §17.4.37) still has one sequence
  // of fragments. Do not repeat the old ordinal when the row moved.
  const delta = table.fragmentIndex - before.fragmentIndex;
  for (let i = leading.length; i < pages.length; i++) {
    const sheet = pages[i]!;
    const fragments = [...sheet.fragments];
    let found = false;
    for (const [index, next] of fragments.entries()) {
      if (next.kind !== 'table' || next.tableId !== table.tableId) continue;
      found = true;
      const fragmentIndex = next.fragmentIndex + delta;
      const rows = [...next.rows];
      for (const [j, row] of rows.entries()) {
        if (!row.isHeaderRepeat) break;
        const shifted = shiftedHeaderRepeat(row, leading.length - after);
        if (!shifted) return;
        rows[j] = shifted;
      }
      fragments[index] = { ...next, id: `${next.tableId}#f${fragmentIndex}`, fragmentIndex, rows };
    }
    if (!found) break;
    pages[i] = { ...sheet, fragments };
  }
  const stacked = reindexAndRestackPages(pages);
  for (let i = leading.length; i < stacked.length; i++) {
    const source = tail[i - leading.length]!;
    const sheet = stacked[i]!;
    // The page wrapper holds only its own w:sdt fragments (CT_SdtBlock,
    // CT_SdtRow, CT_SdtRun, CT_SdtCell, §§17.5.2.29, 17.5.2.30, 17.5.2.31,
    // 17.5.2.32). Their boxes are page-relative. Paint checks the index.
    if (source.contentControls?.length) {
      const contentControls = source.contentControls.map((control) => ({
        ...control,
        fragments: control.fragments.map((fragment) => ({ ...fragment, pageIndex: i })),
      }));
      stacked[i] = { ...sheet, contentControls };
    }
    carryPageParagraphNames(source, stacked[i]!);
  }
  return stacked;
}

function complete(row: TableRowFragmentRecord): boolean {
  // Keep w:vMerge (CT_VMerge, §17.4.84) and w:tblCellSpacing
  // (CT_TblWidth, §§17.4.43, 17.4.44, 17.4.45) away from the join.
  return (
    !row.isHeaderRepeat &&
    !row.isContinuation &&
    !row.hasContinuation &&
    !row.spacingFrame &&
    !row.cells.some((cell) => (cell.rowSpan ?? 1) > 1 || cell.vMergeContinue)
  );
}
