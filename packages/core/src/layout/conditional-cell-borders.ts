import type { OoxmlElement } from '@docx-editor.dev/core/store';
import { wmlAttributeValue, wmlChildNamed } from '../store/store/tree-op-table-shared.ts';
import { mergeCellBorders, mergeCellDiagonalBorders } from './table-border-cascade.ts';
import { EMPTY_CELL_BORDER_BOX, readCellBorders, type CellBorderBox } from './table-borders.ts';

/** Resolve basedOn diagonals within one condition before the next condition takes precedence. */
export function readConditionalCellBorders(
  properties: OoxmlElement | undefined,
  layers: readonly OoxmlElement[] = []
): CellBorderBox {
  let diagonals = EMPTY_CELL_BORDER_BOX;
  for (const layer of layers) {
    const tcPr = layer.children.find(
      (child) => child.kind !== 'textValue' && child.localName === 'tcPr'
    );
    diagonals = mergeCellDiagonalBorders(
      diagonals,
      readCellBorders(tcPr?.kind !== 'textValue' ? tcPr : undefined)
    );
  }
  // Physical sides retain the existing resolved-condition path.
  return mergeCellDiagonalBorders(readCellBorders(properties), diagonals);
}

/**
 * ECMA-376 Part 1, 17.4.66 defines w:tcBorders (CT_TcBorders). A stroke
 * size is positive (ST_EighthPointMeasure, 17.18.23). Some files use
 * four zero-size 'none' sides (ST_Border, 17.18.2) with automatic color
 * (ST_HexColor, 17.18.38) to clear the cell's overrides.
 * In that case the table supplies the edges (w:tblBorders, CT_TblBorders,
 * 17.4.38). A partial box, an explicit color, or 'nil' still hides an edge.
 */
function clearsCellEdges(properties: OoxmlElement, own: CellBorderBox): boolean {
  if (
    own.top.state !== 'none' ||
    own.bottom.state !== 'none' ||
    own.left.state !== 'none' ||
    own.right.state !== 'none'
  )
    return false;
  const box = wmlChildNamed(properties, 'tcBorders');
  if (!box) return false;
  const cleared = (side: string, alternate?: string): boolean => {
    const edge =
      wmlChildNamed(box, side) ?? (alternate ? wmlChildNamed(box, alternate) : undefined);
    return (
      !!edge &&
      wmlAttributeValue(edge, 'val') === 'none' &&
      wmlAttributeValue(edge, 'sz') === '0' &&
      (wmlAttributeValue(edge, 'color') ?? 'auto') === 'auto' &&
      wmlAttributeValue(edge, 'themeColor') === undefined &&
      (wmlAttributeValue(edge, 'space') ?? '0') === '0'
    );
  };
  return cleared('top') && cleared('bottom') && cleared('left', 'start') && cleared('right', 'end');
}

/** Direct w:tcPr (CT_TcPr, ECMA-376 Part 1, 17.4.69) follows conditional
 * w:tcPr (CT_TcPr, 17.7.6.8). Diagonals resolve independently of the sides. */
export function resolveCellBorders(
  properties: OoxmlElement | undefined,
  conditional: CellBorderBox
): CellBorderBox {
  if (!properties) return conditional;
  const own = readCellBorders(properties);
  // An absent w:tcBorders (CT_TcBorders, ECMA-376 Part 1 §17.4.66) leaves
  // all inherited sides and diagonals intact. Reuse the box across pages.
  if (own === EMPTY_CELL_BORDER_BOX) return conditional;
  const merged = mergeCellBorders(conditional, own);
  return clearsCellEdges(properties, own) ? { ...merged, ...EMPTY_CELL_BORDER_BOX } : merged;
}
