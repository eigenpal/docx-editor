import {
  flattenContentControls,
  type OoxmlElement,
  type OoxmlNode,
} from '@docx-editor.dev/core/store';
import {
  paragraphContentFlags,
  FIELD,
  BOOKMARK,
} from '../store/package/paragraph-content-flags.ts';
import { collectFlowBlocks } from '../store/package/content-control-walk.ts';
import { fieldCodeMarkParagraphs } from './field-instruction-paragraphs.ts';
import { readGridSkip, readGridSpan, readVMerge } from './table-row-properties.ts';

/** `blocks` without the paragraphs whose mark is field code, or `blocks` when it has none. */
function withoutFieldCodeParagraphs(blocks: readonly OoxmlElement[]): readonly OoxmlElement[] {
  const fieldCode = fieldCodeMarkParagraphs(blocks);
  return fieldCode.size === 0 ? blocks : blocks.filter((_block, index) => !fieldCode.has(index));
}

/** One cached row walk: its depth budget, the mode and skipped columns, and its paragraphs. */
interface RowParagraphs {
  readonly remaining: number;
  readonly skipped: string;
  readonly paragraphs: readonly OoxmlElement[];
}
// Numbering skips merged continuations; other readers include them. Keep each mode's
// latest answer so alternating readers do not discard every unchanged row's walk.
const rowParagraphs = new WeakMap<OoxmlNode, { plain?: RowParagraphs; merged?: RowParagraphs }>();

const STORY_TABLE_DEPTH = 8;
const MAX_CACHED_ROW_PARAGRAPHS = 256;
const NO_COLUMNS: ReadonlySet<number> = new Set();

/**
 * Collect story paragraphs, preserving table depth limits across immutable row reuse.
 *
 * `skipMergedCells` leaves out the paragraphs of a cell that continues a vertical merge from
 * the cell above it in the same grid column (`w:vMerge` without `restart`). Such a cell shows
 * nothing, so list numbering skips it; a continuation with no merged cell above it starts its
 * own merge and keeps its paragraphs. List numbering also skips a cell paragraph whose mark is
 * field code (see `fieldCodeMarkParagraphs`), also inside a content control. The story's own
 * top-level blocks come from `listCountingBlocks`, which leaves out the same paragraphs. A cell
 * is scanned in its stored form, while the top level is scanned in the revision view, so a
 * field character inside a tracked insertion or deletion can count differently in a cell.
 */
export function walkStoryParagraphs(
  blocks: readonly OoxmlElement[],
  maxTableDepth = STORY_TABLE_DEPTH,
  skipMergedCells = false
): OoxmlElement[] {
  const out: OoxmlElement[] = [];
  pushStoryParagraphs(blocks, maxTableDepth, out, skipMergedCells);
  return out;
}

/**
 * The paragraphs `walkStoryParagraphs` collects for one table row, where `remaining` is the
 * table depth still allowed at the row's table (its walk's `maxTableDepth` minus the depth).
 */
export function storyRowParagraphs(
  row: OoxmlElement,
  remaining = STORY_TABLE_DEPTH
): readonly OoxmlElement[] {
  const cached = rowParagraphs.get(row)?.plain;
  if (cached?.remaining === remaining && cached.skipped === '0|') return cached.paragraphs;
  return paragraphsForRow(row, remaining, NO_COLUMNS, false);
}

const referenceRows = new WeakMap<OoxmlElement, readonly OoxmlElement[]>();
const noReferences: readonly OoxmlElement[] = [];

// REF (ECMA-376 Part 1 §17.16.5.51) needs both fields and w:bookmarkStart
// (CT_Bookmark, §17.13.6.2). An edit replaces the table but keeps unchanged
// rows. Skip their plain paragraphs without reinterpreting fields or targets.
export function referenceParagraphs(block: OoxmlElement): readonly OoxmlElement[] {
  if (block.kind !== 'table') return block.kind === 'paragraph' ? [block] : noReferences;
  const result: OoxmlElement[] = [];
  for (const row of flattenContentControls(block.children)) {
    if (row.kind !== 'tableRow') continue;
    let found = referenceRows.get(row);
    if (!found) {
      const paragraphs = storyRowParagraphs(row);
      found = paragraphs.filter((p) => paragraphContentFlags(p) & (FIELD | BOOKMARK));
      if (found.length <= MAX_CACHED_ROW_PARAGRAPHS)
        referenceRows.set(row, found.length ? found : noReferences);
    }
    for (const paragraph of found) result.push(paragraph);
  }
  return result;
}

function pushStoryParagraphs(
  blocks: readonly OoxmlElement[],
  maxTableDepth: number,
  out: OoxmlElement[],
  skipMergedCells: boolean
): void {
  for (const block of blocks) {
    if (block.kind === 'paragraph') {
      out.push(block);
      continue;
    }
    if (block.kind !== 'table' || maxTableDepth <= 0) continue;
    forEachRow(block, maxTableDepth, skipMergedCells, (paragraphs) => {
      for (const paragraph of paragraphs) out.push(paragraph);
    });
  }
}

// A w:vMerge continuation (CT_VMerge, ECMA-376 Part 1 §17.4.84) depends
// on the row above. Share the projected paragraph list, never the row alone.
export function forEachNumberingRow(
  table: OoxmlElement,
  visit: (paragraphs: readonly OoxmlElement[]) => void
) {
  forEachRow(table, STORY_TABLE_DEPTH, true, visit);
}

function forEachRow(
  table: OoxmlElement,
  remaining: number,
  skipMergedCells: boolean,
  visit: (paragraphs: readonly OoxmlElement[]) => void
) {
  let mergedAbove = NO_COLUMNS;
  for (const row of flattenContentControls(table.children)) {
    if (row.kind !== 'tableRow') continue;
    visit(paragraphsForRow(row, remaining, mergedAbove, skipMergedCells));
    mergedAbove = skipMergedCells ? rowMergePlan(row).merged : NO_COLUMNS;
  }
}

/** A row's cells with their grid columns, and the columns that hold a `w:vMerge` cell. */
interface RowMergePlan {
  readonly cells: readonly { cell: OoxmlElement; column: number; continues: boolean }[];
  readonly merged: ReadonlySet<number>;
}

const rowMergePlans = new WeakMap<OoxmlNode, RowMergePlan>();

function elementNamed(nodes: readonly OoxmlNode[], localName: string): OoxmlElement | undefined {
  for (const node of nodes) {
    if (node.kind !== 'textValue' && node.localName === localName) return node;
  }
  return undefined;
}

function rowMergePlan(row: OoxmlElement): RowMergePlan {
  const known = rowMergePlans.get(row);
  if (known) return known;
  const children = flattenContentControls(row.children);
  const rowProperties = elementNamed(children, 'trPr');
  let column = readGridSkip(rowProperties, 'gridBefore');
  const cells: { cell: OoxmlElement; column: number; continues: boolean }[] = [];
  const merged = new Set<number>();
  for (const cell of children) {
    if (cell.kind !== 'tableCell') continue;
    const cellProperties = elementNamed(cell.children, 'tcPr');
    const vMerge = readVMerge(cellProperties);
    if (vMerge !== 'none') merged.add(column);
    cells.push({ cell, column, continues: vMerge === 'continue' });
    column += readGridSpan(cellProperties);
  }
  const plan = { cells, merged };
  rowMergePlans.set(row, plan);
  return plan;
}

function paragraphsForRow(
  row: OoxmlElement,
  remaining: number,
  mergedAbove: ReadonlySet<number>,
  skipMergedCells: boolean
): readonly OoxmlElement[] {
  const plan = rowMergePlan(row);
  // The mode is part of the key: nested tables inside the row walk in the same mode.
  let key = skipMergedCells ? '1|' : '0|';
  for (const entry of plan.cells) {
    if (entry.continues && mergedAbove.has(entry.column)) key += `${entry.column},`;
  }
  const entries = rowParagraphs.get(row);
  const mode = skipMergedCells ? 'merged' : 'plain';
  const cached = entries?.[mode];
  if (cached?.remaining === remaining && cached.skipped === key) {
    return cached.paragraphs;
  }
  const out: OoxmlElement[] = [];
  for (const entry of plan.cells) {
    if (entry.continues && mergedAbove.has(entry.column)) continue;
    // Flatten cell SDTs under the shared content-control budget; table nesting still
    // uses the remaining depth for the table walk itself.
    const cellBlocks = collectFlowBlocks(entry.cell.children);
    pushStoryParagraphs(
      skipMergedCells ? withoutFieldCodeParagraphs(cellBlocks) : cellBlocks,
      remaining - 1,
      out,
      skipMergedCells
    );
  }
  if (out.length <= MAX_CACHED_ROW_PARAGRAPHS)
    rowParagraphs.set(row, {
      ...entries,
      [mode]: { remaining, skipped: key, paragraphs: out },
    });
  return out;
}
