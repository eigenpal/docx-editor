import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { createSubtreeAggregateMemo } from '../store/package/subtree-memo-policy.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import type { RevisionDisplayMode, RevisionAuthorFilter } from './revision-projection.ts';
import { readTableStructure } from './semantic-table.ts';

/**
 * Each table's paragraph ids in reading order, per table node and per input set. An edit
 * outside a table shares the table node, so a pass does not walk every row of every table
 * again to number paragraphs that did not move.
 */
const tableParagraphIds = createSubtreeAggregateMemo<{
  readonly key: string;
  readonly ids: readonly string[];
}>();

/** A top-level block, as section preparation holds it. */
interface OrderedBlock {
  readonly kind: 'paragraph' | 'table';
  readonly paragraph?: OoxmlElement;
  readonly table?: OoxmlElement;
}

/**
 * The order of a whole section, for passes over its first blocks only. The wrap bands of such a
 * pass can belong to objects after its last block, and only the whole order ranks their anchors.
 */
export interface WholeWrapOrder {
  readonly blocks: readonly OrderedBlock[];
  ranks?: ReadonlyMap<string, number>;
}

export function wholeWrapOrder(bodies: readonly OoxmlElement[]): WholeWrapOrder {
  return {
    blocks: bodies.map((body) =>
      body.kind === 'table'
        ? { kind: 'table', table: body }
        : { kind: 'paragraph', paragraph: body }
    ),
  };
}

/** Walk top-level prepared blocks and table cell paragraphs in document order. */
export function paragraphDocumentOrderOf(
  prepared: readonly OrderedBlock[],
  contentWidth: number,
  styleCascade: StyleCascadeTable | undefined,
  displayMode: RevisionDisplayMode,
  authorFilter?: RevisionAuthorFilter,
  compatibilityMode?: number
): ReadonlyMap<string, number> {
  const key = [
    contentWidth,
    styleCascade?.cacheToken ?? '',
    displayMode,
    authorFilter?.cacheKey ?? '',
    compatibilityMode ?? '',
  ].join('|');
  const collect = (table: OoxmlElement, ids: string[]): void => {
    const structure = readTableStructure(
      table,
      contentWidth,
      0,
      styleCascade,
      displayMode,
      authorFilter,
      compatibilityMode
    );
    if (!structure) return;
    for (const row of structure.rows) {
      for (const cell of row.cells) {
        for (const block of cell.blocks) {
          if (block.localName === 'p') ids.push(block.id);
          else if (block.localName === 'tbl') collect(block, ids);
        }
      }
    }
  };
  const order = new Map<string, number>();
  let index = 0;
  const walkTable = (table: OoxmlElement): void => {
    let cached = tableParagraphIds.get(table);
    if (cached?.key !== key) {
      const ids: string[] = [];
      collect(table, ids);
      tableParagraphIds.set(table, (cached = { key, ids }), ids.length);
    }
    for (const id of cached.ids) order.set(id, index++);
  };
  for (const block of prepared) {
    if (block.kind === 'paragraph' && block.paragraph) {
      order.set(block.paragraph.id, index++);
    } else if (block.kind === 'table' && block.table) {
      // A text-positioned floating table (`w:tblpPr`, CT_TblPPr, §17.4.57) can anchor at an
      // in-flow table, so the table takes the place before its first cell paragraph.
      order.set(block.table.id, index++);
      walkTable(block.table);
    }
  }
  return order;
}

/**
 * A floating w:tblpPr (CT_TblPPr, ECMA-376 Part 1 §17.4.57) or drawing can
 * compare an anchor with a w:p (CT_P, §17.3.1.22) inside a w:tc (CT_Tc,
 * §17.4.65). Only build the ranks if wrap actually asks. Keep the ranks
 * alone across passes, so an unused lookup never retains old table trees.
 */
export function paragraphOrderForWrap(
  memo: { ranks?: ReadonlyMap<string, number> },
  prepared: readonly OrderedBlock[],
  contentWidth: number,
  styleCascade: StyleCascadeTable | undefined,
  displayMode: RevisionDisplayMode,
  authorFilter?: RevisionAuthorFilter,
  compatibilityMode?: number
): Pick<ReadonlyMap<string, number>, 'get'> {
  return {
    get(id) {
      return (memo.ranks ??= paragraphDocumentOrderOf(
        prepared,
        contentWidth,
        styleCascade,
        displayMode,
        authorFilter,
        compatibilityMode
      )).get(id);
    },
  };
}
