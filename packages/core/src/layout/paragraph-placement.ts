// Whether layout places a body paragraph on a page, answered from the block lists that layout
// itself paginates, without laying out any page.
//
// Every block in a container's flow list (`storyBlocks` for the body, `mergedFlowBlocks` for a
// table cell) reaches pagination and gets a fragment. So a paragraph that is its own block in
// the body list, or in the list of a cell whose row and table layout keeps, is on a page. The
// answer reads the same collectors, so it cannot disagree with the pages.
//
// The rule answers only the shapes it can prove. It answers `undefined`, and the caller reads
// the laid-out pages, for everything else:
//
//   - a paragraph that is not its own block: removed by a hidden mark (17.3.1.29, 17.3.2.41)
//     or a revision view, or merged with a neighbour (a mark-removed run, a style separator, a
//     field code that holds a paragraph mark);
//   - a cell in a vertical merge (`w:vMerge`, 17.4.84), whose content placement depends on the
//     merge;
//   - a row that the view omits (`w:trPr/w:ins` or `w:del`, 17.13.5.17 and 17.13.5.12, or a
//     collapsed hidden row, 17.4.20);
//   - a nested table, a text box, a header, a footer, or a note.

import type { OoxmlElement, OoxmlNode, OoxmlPart } from '@docx-editor.dev/core/store';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import { blockStoryContainerChildren } from '../store/package/story-blocks.ts';
import { WML_NAMESPACE_URI } from '../store/package/ooxml-tree.ts';
import type { NumberingIndex } from './numbering-index.ts';
import type { RevisionAuthorFilter, RevisionDisplayMode } from './revision-projection.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import { mergedFlowBlocks, paragraphMergeGroupOf, storyBlocks } from './story-roots.ts';
import { planTableRow } from './table-structure-rows.ts';

/** The inputs layout lays the body out with. The same values share its block-list caches. */
export interface ParagraphPlacementView {
  readonly displayMode: RevisionDisplayMode;
  readonly authorFilter: RevisionAuthorFilter | undefined;
  readonly styles: StyleCascadeTable | undefined;
  readonly numberingIndex: NumberingIndex | undefined;
}

/** Ids of the blocks in a flow list that stand for themselves, not for a merge. */
const ownBlockIds = new WeakMap<readonly OoxmlElement[], ReadonlySet<string>>();

/** True when `id` is its own block in `flow`, not a member of a merge. */
function ownBlockIn(flow: readonly OoxmlElement[], id: string): boolean {
  let ids = ownBlockIds.get(flow);
  if (!ids) {
    ids = new Set(
      flow.filter((block) => paragraphMergeGroupOf(block) === null).map((block) => block.id)
    );
    ownBlockIds.set(flow, ids);
  }
  return ids.has(id);
}

function hasWmlChild(node: OoxmlElement, localName: string): boolean {
  return node.children.some(
    (child) =>
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === localName
  );
}

/** The nearest ancestor that is not a transparent block wrapper (`w:sdt`, block `w:customXml`). */
function containerOf(part: OoxmlPart, node: OoxmlNode): OoxmlElement | null {
  let parent = parentNodeOf(part, node.id);
  // A content control's `w:sdtContent` and the `w:sdt` around it both flatten into the flow.
  while (
    parent &&
    (blockStoryContainerChildren(parent) !== null ||
      (parent.namespaceUri === WML_NAMESPACE_URI && parent.localName === 'sdtContent'))
  ) {
    parent = parentNodeOf(part, parent.id);
  }
  return parent;
}

/**
 * `true` when layout places the body paragraph `paragraphId` of `part` on a page in `view`,
 * and `undefined` when only the laid-out pages can tell.
 */
export function bodyParagraphPlacement(
  part: OoxmlPart,
  paragraphId: string,
  view: ParagraphPlacementView
): true | undefined {
  const paragraph = parentNodeOf(part, paragraphId)?.children.find(
    (child) => child.id === paragraphId
  );
  if (!paragraph || paragraph.kind !== 'paragraph') return undefined;
  let block: OoxmlElement = paragraph;
  let container = containerOf(part, block);
  if (container?.kind === 'tableCell') {
    const cellProperties = container.children.find((child) => child.localName === 'tcPr');
    if (cellProperties && hasWmlChild(cellProperties, 'vMerge')) return undefined;
    if (
      !ownBlockIn(
        mergedFlowBlocks(container.children, view.displayMode, view.authorFilter),
        block.id
      )
    )
      return undefined;
    const row = containerOf(part, container);
    if (row?.kind !== 'tableRow') return undefined;
    const plan = planTableRow(row, view.displayMode, view.authorFilter);
    if (!plan?.cells.some((cell) => cell.id === container!.id)) return undefined;
    const table = containerOf(part, row);
    if (table?.kind !== 'table') return undefined;
    block = table;
    container = containerOf(part, table);
  }
  if (container?.kind !== 'body') return undefined;
  const flow = storyBlocks(
    part,
    view.displayMode,
    view.authorFilter,
    view.styles,
    view.numberingIndex
  );
  return ownBlockIn(flow, block.id) ? true : undefined;
}
