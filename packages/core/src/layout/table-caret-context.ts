import { fragmentParagraphs } from './line-segments.ts';
import type { AnchoredDrawingRecord, InlineDrawingRecord } from './drawing-layout.ts';
import type {
  BlockFragmentRecord,
  HeaderFooterStoryRecord,
  NoteAreaRecord,
  PageRecord,
  SemanticLayout,
  TableCellFragmentRecord,
  TableRowFragmentRecord,
} from './semantic-records.ts';
import type { TableCellContext } from './semantic-cell-selection.ts';
import type { TextboxStoryLayout } from './textbox-story-layout.ts';
import { sameTextboxStories } from './textbox-story-origins.ts';

type Location = { tableId: string; rowId: string; columnIndex: number };
type TableSummary = { rows: Set<string>; headers: Set<string>; columns: number };
type LayoutTable = { rows: Map<string, number>; headers: Set<string>; columns: number };
/** One story of a page: what its blocks hold, and the blocks themselves. */
type TakeStory = (part: Contribution, blocks: readonly BlockFragmentRecord[]) => void;
type Contribution = {
  paragraphs: Map<string, Location>;
  tables: Map<string, TableSummary>;
  /** Upright text box stories of inline drawings in these blocks, in block order. */
  textboxes: readonly TextboxStoryLayout[];
};
// One story's blocks name the same w:tbl, w:tr and w:tc (CT_Tbl, CT_Row
// and CT_Tc, ECMA-376 Part 1 §§17.4.37, 17.4.78 and 17.4.65) on any sheet.
// The body, each w:hdr and w:ftr (CT_HdrFtr, §§17.10.4 and 17.10.3), each
// w:footnote and w:endnote (CT_FtnEdn, §§17.11.10 and 17.11.3), and each
// w:txbxContent (CT_TxbxContent, §20.4.2.38) keep their own result. The key
// is the immutable block list, which remapPage keeps when a sheet moves.
const storyContributions = new WeakMap<readonly BlockFragmentRecord[], Contribution>();

const uprightStory = (
  drawing: InlineDrawingRecord | AnchoredDrawingRecord
): TextboxStoryLayout | undefined => {
  // A hidden drawing draws no story. A turned story takes no caret.
  const story = drawing.textboxStory;
  return story && !drawing.accessibility.hidden && story.contentRotation === undefined
    ? story
    : undefined;
};

/**
 * Visits each story the page draws, in the order of the former page walk: body, header,
 * footer, notes, then the text boxes in uprightTextboxStoriesOnPage order.
 */
function eachContribution(page: PageRecord, take: TakeStory): void {
  const { fragments, header, footer } = page;
  const body = contributionOf(fragments);
  take(body, fragments);
  if (header) take(contributionOf(header.fragments), header.fragments);
  if (footer) take(contributionOf(footer.fragments), footer.fragments);
  if (page.footnotes) eachNote(page.footnotes, take);
  if (page.endnotes) eachNote(page.endnotes, take);
  eachTextbox(page.anchoredDrawings, body, take);
  if (header) eachTextbox(header.anchoredDrawings, contributionOf(header.fragments), take);
  if (footer) eachTextbox(footer.anchoredDrawings, contributionOf(footer.fragments), take);
}

function eachNote(area: NoteAreaRecord, take: TakeStory): void {
  for (const note of area.notes) take(contributionOf(note.fragments), note.fragments);
}

function eachTextbox(
  anchored: readonly AnchoredDrawingRecord[] | undefined,
  owner: Contribution,
  take: TakeStory
): void {
  if (anchored)
    for (const drawing of anchored) {
      const story = uprightStory(drawing);
      if (story) take(contributionOf(story.fragments), story.fragments);
    }
  for (const story of owner.textboxes) take(contributionOf(story.fragments), story.fragments);
}

const sameInputs = (
  a: Pick<PageRecord, 'fragments' | 'anchoredDrawings'> | undefined,
  b: Pick<PageRecord, 'fragments' | 'anchoredDrawings'> | undefined
): boolean => a?.fragments === b?.fragments && a?.anchoredDrawings === b?.anchoredDrawings;

function carryStory(
  from: readonly BlockFragmentRecord[] | undefined,
  to: readonly BlockFragmentRecord[] | undefined
): void {
  if (!from || !to || from === to || storyContributions.has(to)) return;
  const known = storyContributions.get(from);
  if (known) storyContributions.set(to, known);
}

function carryNotes(from: NoteAreaRecord | undefined, to: NoteAreaRecord | undefined): void {
  if (!from || !to || from === to || from.notes.length !== to.notes.length) return;
  from.notes.forEach((note, index) => {
    const next = to.notes[index]!;
    if (note.noteKind === next.noteKind && note.noteId === next.noteId)
      carryStory(note.fragments, next.fragments);
  });
}

/** @internal Both pages have the same paragraphs in the same tables, rows, columns, and header rows. */
export function carryPageTableContributions(from: PageRecord, to: PageRecord): void {
  // A text box story can change while the page's own blocks stay the same.
  if (from === to || !sameTextboxStories(from, to)) return;
  // Each list of inline text boxes is the page list without the other stories' entries.
  // So a story keeps its list only when every other story's inputs stay the same.
  const bodySame = sameInputs(from, to);
  if (
    from.anchoredDrawings === to.anchoredDrawings &&
    sameInputs(from.header, to.header) &&
    sameInputs(from.footer, to.footer)
  )
    carryStory(from.fragments, to.fragments);
  const furniture = (
    before: HeaderFooterStoryRecord | undefined,
    after: HeaderFooterStoryRecord | undefined,
    otherSame: boolean
  ) => {
    if (bodySame && otherSame && before?.anchoredDrawings === after?.anchoredDrawings)
      carryStory(before?.fragments, after?.fragments);
  };
  furniture(from.header, to.header, sameInputs(from.footer, to.footer));
  furniture(from.footer, to.footer, sameInputs(from.header, to.header));
  carryNotes(from.footnotes, to.footnotes);
  carryNotes(from.endnotes, to.endnotes);
}
const layoutSummaries = new WeakMap<SemanticLayout, Map<string, LayoutTable>>();
const answers = new WeakMap<SemanticLayout, Map<string, TableCellContext | null>>();

/** Only for updates that keep every paragraph's table, row, and column, and every header row. */
export function carryTableCaretContexts(before: SemanticLayout, after: SemanticLayout): void {
  const known = answers.get(before);
  const summary = layoutSummaries.get(before);
  // A pass publishes a layout that no read has seen yet. With nothing to carry,
  // do not compare its pages: that walk visits every sheet on each edit.
  if (!known && !summary) return;
  // A text box story can change while every page's own blocks stay the same.
  // The same page list draws the same stories, so it needs no comparison.
  if (
    before.pages !== after.pages &&
    (before.pages.length !== after.pages.length ||
      !before.pages.every((page, index) => sameTextboxStories(page, after.pages[index]!)))
  )
    return;
  if (known) answers.set(after, new Map(known));
  if (summary) layoutSummaries.set(after, summary);
}

function contributionOf(blocks: readonly BlockFragmentRecord[]): Contribution {
  const cached = storyContributions.get(blocks);
  if (cached) return cached;
  const paragraphs = new Map<string, Location>();
  const tables = new Map<string, TableSummary>();
  let found: TextboxStoryLayout[] | undefined;
  const visit = (list: readonly BlockFragmentRecord[], parent?: Location): void => {
    for (const block of list) {
      if (block.kind === 'paragraph') {
        // The same walk as paragraphFragmentsOfBlocks(blocks, true) collects inline text boxes.
        for (const line of block.lines)
          if (line.drawings)
            for (const drawing of line.drawings) {
              const story = uprightStory(drawing);
              if (story) (found ??= []).push(story);
            }
        if (parent) {
          for (const paragraphId of fragmentParagraphs(block)) {
            const previous = paragraphs.get(paragraphId);
            if (!previous || previous.tableId.length < parent.tableId.length)
              paragraphs.set(paragraphId, parent);
          }
        }
        continue;
      }
      let table = tables.get(block.tableId);
      if (!table) {
        table = { rows: new Set(), headers: new Set(), columns: 0 };
        tables.set(block.tableId, table);
      }
      table.columns = Math.max(table.columns, (block.columnEdges?.length ?? 1) - 1);
      for (const row of block.rows) {
        table.rows.add(row.id);
        if (row.isHeaderRow) table.headers.add(row.id);
        for (const cell of row.cells) {
          table.columns = Math.max(table.columns, cell.gridColumn + Math.max(1, cell.gridSpan));
          visit(
            cell.blocks,
            row.isHeaderRepeat
              ? undefined
              : {
                  tableId: block.tableId,
                  rowId: row.id,
                  columnIndex: cell.logicalGridColumn ?? cell.gridColumn,
                }
          );
        }
      }
    }
  };
  visit(blocks);
  const result: Contribution = { paragraphs, tables, textboxes: found ?? NO_TEXTBOXES };
  storyContributions.set(blocks, result);
  return result;
}
const NO_TEXTBOXES: readonly TextboxStoryLayout[] = Object.freeze([]);

/** Reused pages keep their caret lookup data without rebuilding every placed cell. */
export function tableCaretContext(
  layout: SemanticLayout,
  paragraphId: string
): TableCellContext | null {
  let known = answers.get(layout);
  if (!known) answers.set(layout, (known = new Map()));
  if (known.has(paragraphId)) return known.get(paragraphId)!;
  const result = readTableCaretContext(layout, paragraphId);
  // Toolbar reads touch few paragraphs; bulk callers must not retain an unbounded answer map.
  if (known.size >= 32) known.delete(known.keys().next().value!);
  known.set(paragraphId, result);
  return result;
}

/** The tables of a layout, from the kept result of each story: only new pages are walked. */
function layoutTables(layout: SemanticLayout): Map<string, LayoutTable> {
  const known = layoutSummaries.get(layout);
  if (known) return known;
  const built = new Map<string, LayoutTable>();
  const add = (part: Contribution): void => {
    for (const [id, piece] of part.tables) {
      let table = built.get(id);
      if (!table) {
        table = { rows: new Map(), headers: new Set(), columns: 0 };
        built.set(id, table);
      }
      table.columns = Math.max(table.columns, piece.columns);
      for (const row of piece.rows) if (!table.rows.has(row)) table.rows.set(row, table.rows.size);
      for (const row of piece.headers) table.headers.add(row);
    }
  };
  for (const page of layout.pages) eachContribution(page, add);
  layoutSummaries.set(layout, built);
  return built;
}

/** The row of the innermost table that draws a paragraph, or undefined outside a table. */
function locationOf(layout: SemanticLayout, paragraphId: string): Location | undefined {
  // The callback assigns it, so the declared type must stay a union.
  let location = undefined as Location | undefined;
  const find = (part: Contribution): void => {
    const candidate = part.paragraphs.get(paragraphId);
    if (candidate && (!location || location.tableId.length < candidate.tableId.length))
      location = candidate;
  };
  for (const page of layout.pages) eachContribution(page, find);
  return location;
}

function readTableCaretContext(
  layout: SemanticLayout,
  paragraphId: string
): TableCellContext | null {
  // Most selections are outside a w:tbl (CT_Tbl, ECMA-376 Part 1, 17.4.37).
  // Check membership before indexing w:tr rows (CT_Row, §17.4.78).
  const location = locationOf(layout, paragraphId);
  if (!location) return null;
  const table = layoutTables(layout).get(location.tableId)!;
  return {
    tableId: location.tableId,
    rows: table.rows.size,
    columns: table.columns,
    rowIndex: table.rows.get(location.rowId)!,
    columnIndex: location.columnIndex,
  };
}

/**
 * The rows of a table that layout places in its header group (`w:tblHeader`, 17.4.49, from the
 * row, its table style, or a merge from a header row), by row id. Null for an unknown table.
 */
export function tableHeaderRowIds(
  layout: SemanticLayout,
  tableId: string
): ReadonlySet<string> | null {
  return layoutTables(layout).get(tableId)?.headers ?? null;
}

/** The first occurrence of a cell, and of its row, that draws a paragraph itself. */
export interface TableParagraphCell {
  readonly tableId: string;
  readonly row: TableRowFragmentRecord;
  readonly cell: TableCellFragmentRecord;
}

/**
 * The innermost cell (w:tc, CT_Tc, ECMA-376 Part 1 §17.4.65) that draws a paragraph. It walks
 * the cells of one story on one page, so a caret read does not index a long table.
 */
export function tableCellOfParagraph(
  layout: SemanticLayout,
  paragraphId: string
): TableParagraphCell | null {
  // Every table command of a toolbar asks for the same caret.
  const last = lastCell.get(layout);
  if (last?.paragraphId === paragraphId) return last.found;
  const found = readTableCell(layout, paragraphId);
  lastCell.set(layout, { paragraphId, found });
  return found;
}

const lastCell = new WeakMap<
  SemanticLayout,
  { readonly paragraphId: string; readonly found: TableParagraphCell | null }
>();

function readTableCell(layout: SemanticLayout, paragraphId: string): TableParagraphCell | null {
  const location = locationOf(layout, paragraphId);
  if (!location) return null;
  let found: TableParagraphCell | null = null;
  const search = (blocks: readonly BlockFragmentRecord[]): TableParagraphCell | null => {
    for (const block of blocks) {
      if (block.kind !== 'table') continue;
      for (const row of block.rows) {
        const own =
          !row.isHeaderRepeat && block.tableId === location.tableId && row.id === location.rowId;
        for (const cell of row.cells) {
          if (
            own &&
            cell.blocks.some(
              (inner) =>
                inner.kind === 'paragraph' && fragmentParagraphs(inner).includes(paragraphId)
            )
          )
            return { tableId: block.tableId, row, cell };
          const nested = search(cell.blocks);
          if (nested) return nested;
        }
      }
    }
    return null;
  };
  for (const page of layout.pages) {
    eachContribution(page, (part, blocks) => {
      if (!found && part.paragraphs.get(paragraphId)?.tableId === location.tableId)
        found = search(blocks);
    });
    if (found) return found;
  }
  return null;
}
