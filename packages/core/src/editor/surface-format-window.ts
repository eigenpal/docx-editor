// A click during a long format can target text beyond the first pages.
// Measure a bounded part of the story there. The real edit still uses
// the complete document and the original selection, in input order.
import { allParagraphs } from '../binding/story-paragraphs.ts';
import { indexPositions } from '../layout/document-order.ts';
import { movedListMarker } from '../layout/list-marker-move.ts';
import { translateParagraphFragment } from '../layout/paragraph-frame.ts';
import { pageMayNameParagraph, paragraphFragmentsOnPage } from '../layout/story-fragments.ts';
import type {
  BlockFragmentRecord,
  ParagraphFragmentRecord,
  SemanticLayout,
} from '../layout/semantic-records.ts';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import type {
  OoxmlBodyNode,
  OoxmlElement,
  OoxmlNode,
  OoxmlPart,
} from '../store/package/ooxml-tree.ts';
import { createBodyFormatDraft } from '../store/store/body-format-draft.ts';
import type { RangeFormat } from './surface-format-batch.ts';
import { joinPreviewPages } from './surface-format-preview.ts';

export type EditWindow = { kind: 'body'; id: string; first: string } | { kind: 'cell'; id: string };

// Use a complete w:p (CT_P, §17.3.1.22) at a page boundary. An edit
// below a page break can start in a paragraph on the preceding page.
function bodyWindow(body: OoxmlBodyNode, layout: SemanticLayout, id: string) {
  const page = layout.pages.findIndex((p) => pageMayNameParagraph(p, id));
  for (let at = page; at >= 0 && at >= page - 6; at--) {
    const top = layout.pages[at]!.fragments[0];
    if (top?.kind !== 'paragraph' || top.fragmentIndex) continue;
    const first = top.paragraphId;
    const start = body.children.findIndex((node) => node.id === first);
    if (start < 0) return;
    const children = body.children.slice(start, start + 64);
    const hit = children.findIndex((node) => node.id === id);
    if (hit < 0) return;
    const end = children.findIndex(
      (node: OoxmlNode) =>
        node.kind !== 'paragraph' && node.kind !== 'bookmarkStart' && node.kind !== 'bookmarkEnd'
    );
    if (end !== -1) children.length = end;
    if (children.length <= hit) return;
    // Keep the remaining paragraphs of the page with the edit. Stop
    // before unrelated pages even if the body contains no more tables.
    const bottom = layout.pages[page]!.fragments.at(-1);
    if (bottom?.kind === 'paragraph') {
      const last = children.findIndex((child) => child.id === bottom.paragraphId);
      if (last >= hit) children.length = last + 1;
    }
    return { window: { kind: 'body', id, first } as const, children };
  }
}

// Keep the w:tblGrid (CT_TblGrid, §17.4.48) and w:tr (CT_Row, §17.4.78)
// around this w:tc (CT_Tc, §17.4.65). Only the edited paragraph may move.
function cellWindow(part: OoxmlPart, cell: OoxmlElement, id: string) {
  const row = parentNodeOf(part, cell.id);
  if (row?.kind !== 'tableRow' || row.children.length > 64) return;
  const table = parentNodeOf(part, row.id);
  if (table?.kind !== 'table' || parentNodeOf(part, table.id)?.kind !== 'body') return;
  const children = table.children.filter(
    (c) => c.kind === 'tableProperties' || c.kind === 'tableGrid' || c === row
  );
  return { window: { kind: 'cell', id } as const, children: [{ ...table, children }] };
}

export function formattedWindow(
  pkg: OoxmlPackage,
  part: OoxmlPart,
  layout: SemanticLayout,
  jobs: readonly { plan: RangeFormat }[],
  id: string
) {
  if (jobs.some(({ plan }) => !plan.properties || plan.bounds)) return;
  const body = part.root.children.find((n) => n.kind === 'body');
  if (body?.kind !== 'body') return;
  const parent = parentNodeOf(part, id);
  const local =
    parent === body
      ? bodyWindow(body, layout, id)
      : parent?.kind === 'tableCell'
        ? cellWindow(part, parent, id)
        : undefined;
  if (!local) return;
  const children = [...local.children];
  // One long paragraph or nested table can still exceed the frame budget.
  const stack: OoxmlNode[] = [...children];
  let budget = 8192;
  let characters = 32_768;
  while (stack.length) {
    const node = stack.pop()!;
    if (--budget < 0) return;
    if (node.kind === 'textValue') {
      characters -= node.value.length;
      if (characters < 0) return;
      continue;
    }
    if (node.children.length > budget - stack.length) return;
    for (const child of node.children) stack.push(child);
  }
  const section = body.children.at(-1);
  if (section?.localName === 'sectPr') children.push(section);
  const copy = { ...body, children };
  const root = {
    ...part.root,
    children: part.root.children.map((n) => (n === body ? copy : n)),
  } as OoxmlElement;
  const draft = createBodyFormatDraft(pkg, { ...part, root });
  const ids = allParagraphs(draft.part()).map((n) => n.id);
  if (!ids.includes(id)) return;
  for (const { plan } of jobs) {
    const start = indexPositions(plan.ids).get(ids[0]!);
    if (start === undefined || !ids.every((key, i) => plan.ids[start + i] === key)) return;
    const ops = plan.ops(start, start + ids.length, draft.part());
    if (ops.length && !draft.apply(ops)) return;
  }
  return { part: draft.part(), window: local.window };
}

function placeCell(layout: SemanticLayout, local: SemanticLayout, id: string) {
  if (local.pages.length !== 1) return null;
  const fresh = paragraphFragmentsOnPage(local.pages[0]!).find((p) => p.paragraphId === id);
  if (!fresh || fresh.fragmentIndex || !fresh.paragraphEnd) return null;
  let placed = false;
  function replace(block: BlockFragmentRecord): BlockFragmentRecord {
    if (
      block.kind !== 'paragraph' ||
      block.paragraphId !== id ||
      block.fragmentIndex ||
      !block.paragraphEnd ||
      !fresh ||
      Math.abs(fresh.box.width - block.box.width) > 0.01 ||
      fresh.box.height > block.box.height + 0.01
    )
      return block;
    placed = true;
    return translateParagraphFragment(fresh, block.box.x - fresh.box.x, block.box.y - fresh.box.y);
  }
  const pages = layout.pages.map((page) => {
    if (!pageMayNameParagraph(page, id)) return page;
    const fragments = page.fragments.map((table) => {
      if (table.kind !== 'table') return table;
      const rows = table.rows.map((row) => ({
        ...row,
        cells: row.cells.map((cell) => ({ ...cell, blocks: cell.blocks.map(replace) })),
      }));
      return { ...table, rows };
    });
    return { ...page, fragments };
  });
  return placed ? { ...layout, pages } : null;
}

export function placeWindow(layout: SemanticLayout, local: SemanticLayout, window: EditWindow) {
  if (window.kind === 'cell') return placeCell(layout, local, window.id);
  const start = layout.pages.findIndex((p) => {
    const first = p.fragments[0];
    return (
      first?.kind === 'paragraph' && first.paragraphId === window.first && !first.fragmentIndex
    );
  });
  if (start < 0) return null;
  // A local layout does not count earlier w:numPr (CT_NumPr, §17.3.1.19)
  // markers. A run edit cannot change their numbers. Carry them by id.
  const markers = new Map<string, ParagraphFragmentRecord>();
  const last = local.pages.at(-1)?.fragments.at(-1);
  if (last?.kind !== 'paragraph') return null;
  for (let i = start; i < layout.pages.length; i++) {
    const page = layout.pages[i]!;
    for (const block of page.fragments) {
      if (block.kind === 'paragraph' && block.marker) markers.set(block.paragraphId, block);
    }
    if (pageMayNameParagraph(page, last.paragraphId)) break;
  }
  const measured = local.pages.map((page) => ({
    ...page,
    fragments: page.fragments.map((block) => {
      if (block.kind !== 'paragraph' || !block.marker) return block;
      const old = markers.get(block.paragraphId);
      if (!old?.marker) return block;
      const marker = movedListMarker(old.marker, (box) => ({
        ...box,
        x: box.x + block.box.x - old.box.x,
        y: box.y + block.box.y - old.box.y,
      }));
      return { ...block, marker };
    }),
  }));
  const { pages, completed } = joinPreviewPages(layout, measured, start);
  return completed > start &&
    pages.slice(start, completed).some((p) => pageMayNameParagraph(p, window.id))
    ? { ...layout, pages }
    : null;
}
