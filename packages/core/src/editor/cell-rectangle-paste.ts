// Plain text pasted over a cell rectangle (table cells, `w:tc`, CT_Tc, ECMA-376 Part 1,
// 17.4.65, in a `w:tbl`, CT_Tbl, 17.4.37).
//
// The text is read as a grid: each line is a row and each tab starts the next column, the shape
// that a copy of a rectangle writes (`cellSelectionText`). The grid fills the rectangle from its
// first cell and repeats when the rectangle is larger, so one word fills every selected cell and
// one row fills every selected row. Grid rows and columns past the rectangle are dropped, and
// cells outside the selection do not change. Each selected cell loses its content first, so it
// holds only the pasted text.
//
// Rich text follows the same rule with paragraphs as rows: paragraph `row` of the pasted
// content, with its run formatting, fills each cell of that rectangle row
// (`FragmentPasteInput.cells`). A pasted table with a plain grid, such as a copied cell
// rectangle, fills cell by cell with each source cell's paragraphs and run formatting, and the
// rectangle stays selected (`fragment-cell-source.ts`). Other content pastes as text.

import type { SemanticPosition } from '@docx-editor.dev/core/layout';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
import type { CellLanding } from './surface-range-edit.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import { resolveNotesPart } from '../store/package/note-references.ts';
import {
  canonicalNoteId,
  noteDefinitionLookup,
} from '../store/store/clipboard-fragment-closure.ts';
import { attributeValueOf } from '../store/store/tree-op-nodes.ts';
import { readFragmentPackage } from '../store/package/fragment-package-read.ts';
import { withoutStoryEndParagraph } from '../store/package/ooxml-story-end-repair.ts';
import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
import { isClipboardDrawing } from '../store/store/clipboard-deferral-policy.ts';
import { isOwnFragment } from '../store/store/clipboard-own-fragment.ts';
import {
  MAX_FRAGMENT_DECODED_BYTES,
  MAX_OWN_FRAGMENT_BYTES,
} from '../store/store/tree-package-fragment.ts';
import { fragmentCellFill, type FragmentCellFill } from '../store/store/fragment-cell-source.ts';

/**
 * Markup that names a package-wide id or an anchor: a copy in each cell would repeat the id
 * (bookmarks, §17.13.6; notes, §17.11; permissions, §17.13.7; content
 * controls, §17.5.2). Keep comments on the first copy in fragment-cell-source.ts.
 */
const ONCE_ONLY = new Set([
  'bookmarkStart',
  'bookmarkEnd',
  'footnoteReference',
  'endnoteReference',
  'permStart',
  'permEnd',
  'sdt',
]);

// A w:drawing or w:object (CT_Drawing and CT_Object, ECMA-376 Part 1
// §§17.3.3.9, 17.3.3.19) cannot fall back to its label after a cut.
function cellContent(pkg: OoxmlPackage, blocks: readonly OoxmlNode[]) {
  // A w:footnoteReference or w:endnoteReference (CT_FtnEdnRef, ECMA-376
  // Part 1 §§17.11.14, 17.11.7) can be the only path to a drawing. Follow
  // each cited definition once, including nested and circular references.
  const noteBody = noteDefinitionLookup((kind) => resolveNotesPart(pkg, kind));
  const visited = new Set<OoxmlNode>();
  let onceOnly = false;
  let hasDrawing = false;
  const pending = [...blocks];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (next.kind === 'textValue') continue;
    onceOnly ||= ONCE_ONLY.has(next.localName);
    hasDrawing ||= isClipboardDrawing(next);
    if (onceOnly && hasDrawing) break;
    if (next.kind === 'noteReference') {
      const kind = next.localName === 'footnoteReference' ? 'footnote' : 'endnote';
      const id = attributeValueOf(next, 'id');
      const note = id !== undefined && noteBody(kind, canonicalNoteId(id));
      if (note && !visited.has(note)) {
        visited.add(note);
        pending.push(note);
      }
    }
    for (const child of next.children) pending.push(child);
  }
  return { onceOnly, hasDrawing };
}

/**
 * How a clipboard fragment fills a cell rectangle: `paragraphs` (row by row), `table` (cell by
 * cell, from a table with a plain grid), or null when it pastes as text. Null also covers
 * markup with a package-wide id and an unreadable fragment.
 */
export function fragmentCellShape(bytes: Uint8Array): FragmentCellFill['shape'] | null {
  return fragmentCellLayout(bytes)?.shape ?? null;
}

/**
 * The shape and widest row for a fill. A drawing without a usable shape must
 * refuse the fill before the router can replace selected cells with plain text.
 */
export function fragmentCellLayout(bytes: Uint8Array): {
  shape: FragmentCellFill['shape'] | null;
  columns: number;
  hasDrawing: boolean;
  hasTable: boolean;
} | null {
  const content = fragmentContent(bytes);
  if (!content) return null;
  const { blocks, onceOnly, hasDrawing } = content;
  const fill = onceOnly ? null : fragmentCellFill(blocks);
  // A table with wrappers or merged cells cannot always fill a rectangle.
  // Keep the table intent so a rejected row insertion cannot clear cells.
  const hasTable = fill ? fill.shape === 'table' : blocks.some((block) => block.kind === 'table');
  if (!fill && !hasDrawing && !hasTable) return null;
  return { shape: fill?.shape ?? null, columns: fill?.columns ?? 0, hasDrawing, hasTable };
}

/** Only a failed rich paste needs to check whether a fallback would lose a drawing. */
export function fragmentHasDrawing(bytes: Uint8Array): boolean {
  return fragmentContent(bytes)?.hasDrawing === true;
}

function fragmentContent(bytes: Uint8Array) {
  // Use the same limits as the paste itself. Only the editor's retained
  // bytes qualify for the larger limit, never an incoming HTML attribute.
  const own = isOwnFragment(bytes);
  if (bytes.byteLength > (own ? MAX_OWN_FRAGMENT_BYTES : MAX_FRAGMENT_DECODED_BYTES)) return null;
  const read = readFragmentPackage(bytes, own);
  if (!read.ok) return null;
  const pkg = withoutStoryEndParagraph(read.package);
  const root = pkg.parts.get(pkg.mainDocumentPart)?.root;
  const body = root?.kind === 'document' ? root.children.find((c) => c.kind === 'body') : undefined;
  if (!body || body.kind !== 'body') return null;
  const blocks = body.children.filter(
    (child) => child.kind !== 'generic' || child.localName !== 'sectPr'
  );
  return { blocks, ...cellContent(pkg, blocks) };
}

/** The widest row of pasted plain text, in columns (`pastedTextGrid`). */
export function pastedTextColumns(text: string): number {
  return pastedTextGrid(text).reduce((widest, row) => Math.max(widest, row.length), 1);
}

/** The rows and columns of pasted plain text. One final line break ends the last row. */
export function pastedTextGrid(text: string): string[][] {
  const rows = (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
  return rows.map((row) => row.split('\t'));
}

/**
 * The inserts that put `grid` into the cells of a rectangle, after the ops that clear them,
 * and where the caret goes: the start of the text in the first cell.
 */
export function cellRectanglePasteOps(
  grid: readonly (readonly string[])[],
  cells: readonly CellLanding[]
): { readonly ops: TreeDocOp[]; readonly caret: SemanticPosition | null } {
  const ops: TreeDocOp[] = [];
  // A reduce, not a spread: a long paste has more rows than a call takes arguments.
  const width = grid.reduce((widest, row) => Math.max(widest, row.length), 1);
  for (const cell of cells) {
    const row = grid[cell.row % grid.length] ?? [];
    const text = row[cell.column % width] ?? '';
    if (text.length === 0) continue;
    const { paragraphId, offset } = cell.landing;
    ops.push({ op: 'insertText', paragraphId, offset, text });
  }
  return { ops, caret: cells[0]?.landing ?? null };
}
