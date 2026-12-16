// An explicit formula reads a rectangular table in the current document.
// ECMA-376 Part 1 §17.16.3.5 (cell references), §17.16.3.4 (list functions),
// tbl (CT_Tbl, §17.4.37), tr (CT_Row, §17.4.78), tc (CT_Tc, §17.4.65).
// Only real cells supply values. Never run text from a cell as a formula.
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import { withFieldResultsMode } from '../store/package/field-result-mode.ts';
import { WML_NAMESPACE_URI as W } from '../store/package/ooxml-shared.ts';
import type {
  OoxmlElement,
  OoxmlPart,
  OoxmlTableCellNode as Cell,
  OoxmlTableNode,
} from '../store/package/ooxml-tree.ts';
import { FIELD, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import { locatePlainFields, type LocatedField } from '../store/store/tree-op-field-locate.ts';
import { segmentsOf } from '../store/store/tree-op-segments.ts';
import { piecesOfParagraph } from './field-projection.ts';
import {
  cascadeParagraphFormatting,
  cascadeRunProperties,
  type StyleCascadeTable,
} from './style-cascade.ts';

const MAX_GRID_CELLS = 16384;
const MAX_CELL_VISITS = 262144;
const MAX_DEPENDENCIES = 8;
const DIRECTIONS = new Map<string, readonly [number, number]>([
  ['ABOVE', [-1, 0]],
  ['BELOW', [1, 0]],
  ['LEFT', [0, -1]],
  ['RIGHT', [0, 1]],
]);

// Refuse ambiguous coordinates. Check gridBefore / gridAfter (CT_DecimalNumber,
// §§17.4.15, 17.4.14) in trPr (CT_TrPr, §17.4.81), and gridSpan
// (CT_DecimalNumber, §17.4.17) and vMerge (CT_VMerge, §17.4.84) in tcPr
// (CT_TcPr, §17.4.69). Never use a file-supplied span to construct a grid.
// Skip pending cellDel, cellIns, del and ins (CT_TrackChange §§17.13.5.1,
// 17.13.5.2, 17.13.5.12, 17.13.5.17), cellMerge (CT_CellMergeTrackChange
// §17.13.5.3), tcPrChange (CT_TcPrChange §17.13.5.36) and trPrChange
// (CT_TrPrChange §17.13.5.37). Their effective grid depends on the view.
function gridOf(table: OoxmlTableNode) {
  const rows: Cell[][] = [];
  const positions = new Map<string, readonly [number, number]>();
  for (const row of table.children) {
    if (row.kind === 'tableProperties' || row.kind === 'tableGrid') continue;
    if (row.kind !== 'tableRow') return null;
    const cols: Cell[] = [];
    for (const cell of row.children) {
      if (cell.kind !== 'tableCell') {
        if (
          cell.namespaceUri !== W ||
          cell.localName !== 'trPr' ||
          cell.children.some(
            (c) =>
              c.kind !== 'textValue' &&
              ['gridBefore', 'gridAfter', 'ins', 'del', 'trPrChange'].includes(c.localName)
          )
        )
          return null;
        continue;
      }
      if (positions.size >= MAX_GRID_CELLS) return null;
      if (
        cell.children.some(
          (props) =>
            props.namespaceUri === W &&
            props.localName === 'tcPr' &&
            props.children.some(
              (c) =>
                c.kind !== 'textValue' &&
                [
                  'gridSpan',
                  'vMerge',
                  'hMerge',
                  'cellIns',
                  'cellDel',
                  'cellMerge',
                  'tcPrChange',
                ].includes(c.localName)
            )
        )
      )
        return null;
      positions.set(cell.id, [rows.length, cols.length]);
      cols.push(cell);
    }
    if (!cols.length || (rows.length && cols.length !== rows[0]!.length)) return null;
    rows.push(cols);
  }
  return { rows, positions };
}

// These are lookup keys only. No parsed row or column ever controls allocation
// or iteration. A range must fit the actual rows and columns in this table.
function coordinate(text: string) {
  const match = /^([A-Z]{0,3})(\d{0,6})$/.exec(text);
  if (!match || !text) return null;
  let col = 0;
  for (const c of match[1]!) col = 26 * col + c.charCodeAt(0) - 64;
  return { row: match[2] ? Number(match[2]) - 1 : null, col: col ? col - 1 : null };
}

type Reader = (paragraph: OoxmlElement, field: LocatedField) => string | null;
export function tableValueReader(
  part: OoxmlPart,
  styles: StyleCascadeTable | undefined,
  evaluate: Reader
) {
  const grids = new Map<string, ReturnType<typeof gridOf>>();
  const active = new Set<string>();
  const cache = new Map<string, string | null>();
  let visits = 0;
  const cascade: Parameters<typeof piecesOfParagraph>[3] = styles
    ? (base, direct) => cascadeRunProperties(base, direct, styles)
    : undefined;

  // A dependent cell may hold a single field. Recalculate it from its sources
  // even when F9 selects only the total. Never substitute a stale saved value.
  function read(cell: Cell): string | null {
    const content = cell.children.filter((child) => child.localName !== 'tcPr');
    const p = content[0];
    if (content.length !== 1 || p?.kind !== 'paragraph') return null;
    if (paragraphContentFlags(p) & FIELD) {
      const fields = locatePlainFields(p, false, false, true);
      const field = fields[0];
      if (fields.length !== 1 || !field?.rewritable) return null;
      const segments = withFieldResultsMode('atomic', () => segmentsOf(p));
      if (segments.length !== 1 || segments[0]!.node.id !== field.fieldNodeId) return null;
      return evaluate(p, field)?.trim() ?? null;
    }
    if (p.children.some((child) => child.kind !== 'run' && child.kind !== 'paragraphProperties'))
      return null;
    const inherited = styles
      ? cascadeParagraphFormatting(
          styles,
          p.children.find((node) => node.kind === 'paragraphProperties')
        ).runProperties
      : [];
    let text = '';
    for (const piece of piecesOfParagraph(p, inherited, undefined, cascade)) {
      if (
        piece.style.hidden ||
        piece.inlineDrawing ||
        piece.breakKind ||
        piece.equation ||
        piece.noteNav
      )
        return null;
      text += piece.text;
      if (text.length > 256) return null;
    }
    return text.trim();
  }

  function scalar(cell: Cell) {
    if (++visits > MAX_CELL_VISITS || active.has(cell.id) || active.size >= MAX_DEPENDENCIES)
      return null;
    if (cache.has(cell.id)) return cache.get(cell.id)!;
    active.add(cell.id);
    const value = read(cell);
    active.delete(cell.id);
    // A refusal at a depth limit need not hold for a later independent formula.
    if (value !== null) cache.set(cell.id, value);
    return value;
  }

  return (paragraph: OoxmlElement, reference: string): readonly string[] | null | undefined => {
    const host = parentNodeOf(part, paragraph.id);
    if (host?.kind !== 'tableCell') return;
    const row = parentNodeOf(part, host.id);
    const table = row && parentNodeOf(part, row.id);
    if (table?.kind !== 'table') return null;
    if (!grids.has(table.id)) grids.set(table.id, gridOf(table));
    const grid = grids.get(table.id);
    const pos = grid?.positions.get(host.id);
    if (!grid || !pos) return null;
    const { rows } = grid;
    const direction = DIRECTIONS.get(reference);
    const result: string[] = [];
    const width = rows[0]!.length;
    if (direction) {
      const [dr, dc] = direction;
      let [r, c] = pos;
      for (;;) {
        r += dr;
        c += dc;
        const cell = rows[r]?.[c];
        if (!cell) break;
        const value = scalar(cell);
        if (value === null) return null;
        if (value === '' && !result.length) result.push('0');
        else if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) break;
        else result.push(value);
        if (result.length > 4096) return null;
      }
      return result;
    }
    const [from, to = from] = reference.split(':');
    const a = coordinate(from!),
      b = coordinate(to!);
    if (!a || !b) return null;
    const top = a.row ?? 0,
      bottom = b.row ?? rows.length - 1,
      left = a.col ?? 0,
      right = b.col ?? width - 1;
    if (
      top > bottom ||
      left > right ||
      bottom >= rows.length ||
      right >= width ||
      (bottom - top + 1) * (right - left + 1) > 4096
    )
      return null;
    for (const row of rows.slice(top, bottom + 1)) {
      for (const cell of row.slice(left, right + 1)) {
        const value = scalar(cell);
        if (value === null) return null;
        result.push(value);
      }
    }
    return result;
  };
}
