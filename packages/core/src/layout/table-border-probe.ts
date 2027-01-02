// Bounded eligibility checks for speculative table-border measurement.
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import type { SemanticTableRow, SemanticTableStructure } from './semantic-table.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MAX_CANDIDATE_NODES = 8192;
const MAX_CANDIDATE_DEPTH = 32;
// Resolved structures are immutable. Do not scan a large table again on every page.
const mergePresence = new WeakMap<SemanticTableStructure, boolean>();
export function hasTableMerge(structure: SemanticTableStructure): boolean {
  const known = mergePresence.get(structure);
  if (known !== undefined) return known;
  const present = structure.rows.some((row) => row.cells.some((cell) => cell.vMergeContinue));
  mergePresence.set(structure, present);
  return present;
}
// Break types (ST_BrType) that leave a cell row text-only; see `canProbeBorderRows`.
const INERT_CELL_BREAKS = new Set(['textWrapping', 'page', 'column']);
const CONTENT_ELEMENTS = new Set([
  'p',
  'r',
  't',
  'tab',
  'br',
  'cr',
  'noBreakHyphen',
  'softHyphen',
  'hyperlink',
  'fldSimple',
  'fldChar',
  'ffData',
  'instrText',
  'bookmarkStart',
  'bookmarkEnd',
  'proofErr',
  // w:lastRenderedPageBreak (CT_Empty, ECMA-376 Part 1 §17.3.3.13) records an earlier
  // layout. It takes no space. Still measure the cell and table w:bottom borders
  // (CT_Border, §§17.4.3 and 17.4.4) before placing the row.
  'lastRenderedPageBreak',
  'pPr',
  'rPr',
]);

// Boundary sweeps run in physical grid order; RTL row arrays retain document order.
export function physicalCells(row: SemanticTableRow): SemanticTableRow['cells'] {
  return row.cells[0]?.logicalGridColumn === undefined ? row.cells : [...row.cells].reverse();
}

/** Text-only rows keep the candidate probe independent of drawing and note publication. */
export function canProbeBorderRows(rows: readonly SemanticTableRow[], columns: number): boolean {
  let visited = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    let end = 0;
    for (const cell of physicalCells(row)) {
      if (cell.vMergeContinue || cell.textDirection !== 'horizontal' || cell.gridColumn !== end)
        return false;
      end += cell.gridSpan;
      if (end > columns) return false;
      for (let at = 0; at < cell.blocks.length; at += 1) {
        const block = cell.blocks[at]!;
        if (block.kind !== 'paragraph') return false;
        const stack: { node: OoxmlNode; depth: number; properties: boolean }[] = [
          { node: block, depth: 0, properties: false },
        ];
        while (stack.length > 0) {
          const { node, depth, properties } = stack.pop()!;
          if (++visited > MAX_CANDIDATE_NODES || depth > MAX_CANDIDATE_DEPTH) return false;
          if (node.kind === 'textValue') continue;
          if (node.namespaceUri !== W || (!properties && !CONTENT_ELEMENTS.has(node.localName)))
            return false;
          // A page or column break (`w:br`, CT_Br, ST_BrType, ECMA-376 Part 1, 17.3.3.1 and
          // 17.18.4) inside a cell breaks nothing and takes no room
          // (`table-cell-column-breaks.ts`), so it leaves a row text-only.
          if (
            node.localName === 'br' &&
            node.attributes.some(
              (attribute) =>
                attribute.localName === 'type' && !INERT_CELL_BREAKS.has(attribute.value)
            )
          )
            return false;
          // Drawing, nested story and merge markup are not paragraph/run formatting.
          if (
            ['drawing', 'pict', 'object', 'txbxContent', 'tbl', 'vMerge', 'framePr'].includes(
              node.localName
            )
          )
            return false;
          if (visited + stack.length + node.children.length > MAX_CANDIDATE_NODES) return false;
          // Form field properties (`w:ffData`, CT_FFData, ECMA-376 Part 1, 17.16.17) inside a
          // field character (17.16.18) describe the field and take no room, like run properties.
          const childProperties =
            properties ||
            node.localName === 'pPr' ||
            node.localName === 'rPr' ||
            node.localName === 'ffData';
          for (let position = 0; position < node.children.length; position += 1) {
            const child = node.children[position]!;
            stack.push({ node: child, depth: depth + 1, properties: childProperties });
          }
        }
      }
    }
    if (end !== columns) return false;
  }
  return true;
}
