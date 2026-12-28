// A partial selection can enclose every large w:tbl (CT_Tbl, §17.4.37).
// Keep the ordinary join rules for its boundary w:p (CT_P, §17.3.1.22).
import { paragraphTextFromLayout, type SemanticPosition } from '../layout/semantic-interaction.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { OoxmlElement, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';
import { enclosedBookmarkDeletionsByIndex } from '../store/store/tree-op-bookmarks.ts';
import {
  currentFieldResultsMode,
  withFieldResultsMode,
} from '../store/package/field-result-mode.ts';
import { removeBodyInterior, removeBodyInteriorSteps } from '../store/store/whole-body-removal.ts';
import { planRangeDeletion } from './surface-selection-ops.ts';

// Preparing an edit can span several idle periods. No operations reach
// the store until the user actually deletes or replaces the selection.
export function prepareInterior(
  part: OoxmlPart,
  layout: SemanticLayout,
  from: SemanticPosition,
  to: SemanticPosition,
  index: ReadonlyMap<string, number>
) {
  const mode = currentFieldResultsMode();
  const steps = removeBodyInteriorSteps(
    part,
    from,
    to,
    (id) => paragraphTextFromLayout(layout, id).length,
    index
  );
  let result: ReturnType<typeof removeBodyInterior> | undefined;
  function step() {
    if (result !== undefined) return true;
    const next = steps.next();
    if (next.done) result = next.value;
    return next.done;
  }
  return {
    part,
    layout,
    from,
    to,
    mode,
    index,
    advance: () => withFieldResultsMode(mode, step),
    finish() {
      while (result === undefined) step();
      return result;
    },
  };
}

export function planInteriorDeletion(
  part: OoxmlPart,
  layout: SemanticLayout,
  from: SemanticPosition,
  to: SemanticPosition,
  index: ReadonlyMap<string, number>,
  replace: boolean,
  prepared?: ReturnType<typeof prepareInterior>
) {
  const middle =
    prepared &&
    prepared.part === part &&
    prepared.layout === layout &&
    prepared.index === index &&
    prepared.mode === currentFieldResultsMode() &&
    prepared.from.paragraphId === from.paragraphId &&
    prepared.from.offset === from.offset &&
    prepared.to.paragraphId === to.paragraphId &&
    prepared.to.offset === to.offset
      ? prepared.finish()
      : removeBodyInterior(
          part,
          from,
          to,
          (id) => paragraphTextFromLayout(layout, id).length,
          index
        );
  if (!middle) return null;
  const { remaining: source, order } = middle;
  // Bookmark coverage needs the original order, including removed cells.
  // w:bookmarkStart / w:bookmarkEnd (CT_Bookmark / CT_MarkupRange,
  // ECMA-376 Part 1 §§17.13.6.2 and 17.13.6.1).
  const bookmarks = enclosedBookmarkDeletionsByIndex(part, from, to, index);
  const edges = planRangeDeletion(
    layout,
    source,
    from,
    to,
    order,
    undefined,
    undefined,
    undefined,
    !replace,
    replace
  );
  return {
    prefix: middle.ops,
    order,
    source,
    ops: [...bookmarks, ...edges.ops],
    collapseTo: edges.collapseTo,
  };
}

// A deletion can leave the caret ahead of thousands of empty rows.
// Show completed pages only. The normal opening pass measures all rows,
// including the widths of later cells, before it publishes the final pages.
// w:body / w:sectPr (CT_Body / CT_SectPr, §§17.2.2, 17.6.17) and
// w:tbl / w:tr (CT_Tbl / CT_Row, §§17.4.37, 17.4.78).
const PREVIEW_ROWS = 40;
function tablePrefix(part: OoxmlPart, minimum: number, pinned?: ReadonlySet<string>) {
  const body = part.root.children.find((n) => n.kind === 'body');
  if (body?.kind !== 'body') return;
  const at = body.children.findIndex((n) => n.kind === 'table');
  if (at < 0 || at > (pinned ? 1024 : 32)) return;
  const table = body.children[at]!;
  if (table.kind !== 'table' || table.children.length < minimum) return;
  const rows = table.children.slice(0, PREVIEW_ROWS);
  if (pinned) {
    for (let i = PREVIEW_ROWS; i < table.children.length; i++) {
      const row = table.children[i]!;
      if (pinned.has(row.id)) rows.push(row);
    }
    if (rows.length === PREVIEW_ROWS && !rows.some((row) => pinned.has(row.id))) return;
  }
  // One exceptionally wide row can already exceed a screen's budget.
  let cells = 0;
  for (const row of rows) {
    if (row.kind === 'tableRow') cells += row.children.length;
    if (cells > 1024) return;
  }
  const children = body.children.slice(0, at);
  children.push({ ...table, children: rows });
  const section = body.children.at(-1);
  if (section?.localName === 'sectPr') children.push(section);
  const prefix = { ...body, children };
  const root = {
    ...part.root,
    children: part.root.children.map((n) => (n === body ? prefix : n)),
  } as OoxmlElement;
  return { part: { ...part, root }, limit: at + 1 };
}

// A pending format needs both selection boundaries and the targets of
// the ordinary edge operations. Keep those rows in the private draft
// only. The view always stops before the first omitted row.
export function interiorPreviewPart(
  part: OoxmlPart,
  to: SemanticPosition,
  ops: readonly TreeDocOp[]
) {
  const rows = new Set<string>();
  function keep(id: string) {
    const cell = parentNodeOf(part, id);
    if (cell?.kind !== 'tableCell') return;
    const row = parentNodeOf(part, cell.id);
    if (row?.kind === 'tableRow') rows.add(row.id);
  }
  keep(to.paragraphId);
  if (!rows.size) return;
  for (const op of ops) {
    if ('paragraphId' in op) keep(op.paragraphId);
    if (op.op === 'joinParagraphs') {
      keep(op.firstId);
      keep(op.secondId);
    }
  }
  return tablePrefix(part, 256, rows)?.part;
}

export function firstTablePages(
  part: OoxmlPart,
  preview: (part: OoxmlPart) => SemanticLayout,
  shortened = false
) {
  const prefix = tablePrefix(part, shortened ? PREVIEW_ROWS : 256);
  if (!prefix) return;
  const layout = preview(prefix.part);
  if (layout.pages.length < 2) return;
  return { layout: { ...layout, pages: layout.pages.slice(0, -1) }, limit: prefix.limit };
}
