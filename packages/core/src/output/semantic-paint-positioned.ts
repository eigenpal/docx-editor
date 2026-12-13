import type { LayoutBox, TableCellFragmentRecord } from '../layout/semantic-records.ts';

type Origin = Pick<LayoutBox, 'x' | 'y'>;

// Repeated w:p (CT_P, ECMA-376 Part 1, §17.3.1.22) and w:tc (CT_Tc,
// §17.4.65) boxes often have identical positions relative to their parent.
// Only clone detached templates. Never cache a cell's id, children or paint.
const relativeBoxes = new WeakMap<Document, Map<string, HTMLElement>>();
const cellBoxes = new WeakMap<Document, Map<string, HTMLElement>>();

export function positionedCell(
  document: Document,
  cell: TableCellFragmentRecord,
  rowBox: Origin,
  scale: number
): HTMLElement {
  return positioned(document, 'div', cell.box, scale, rowBox, cell);
}

export function positioned(
  document: Document,
  tag: string,
  box: LayoutBox,
  scale: number,
  origin?: Origin,
  cell?: TableCellFragmentRecord
): HTMLElement {
  const left = (box.x - (origin?.x ?? 0)) * scale;
  const top = (box.y - (origin?.y ?? 0)) * scale;
  let templates: Map<string, HTMLElement> | undefined;
  let key = '';
  if (origin && tag === 'div') {
    const boxes = cell ? cellBoxes : relativeBoxes;
    templates = boxes.get(document);
    if (!templates) boxes.set(document, (templates = new Map()));
    key = `${left}:${top}:${box.width * scale}:${box.height * scale}`;
    if (cell) key += `:${cell.gridColumn}:${cell.gridSpan}:${cell.rowSpan ?? 0}`;
    const known = templates.get(key);
    if (known) return known.cloneNode(false) as HTMLElement;
  }
  const element = document.createElement(tag);
  element.style.position = 'absolute';
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
  element.style.width = `${box.width * scale}px`;
  element.style.height = `${box.height * scale}px`;
  if (cell) {
    // Keep the resolved grid span and row span on the shell. w:gridSpan
    // (CT_DecimalNumber, §17.4.17), w:vMerge (CT_VMerge, §17.4.84).
    element.className = 'docx-table-cell';
    element.style.boxSizing = 'border-box';
    element.style.overflow = 'visible';
    element.style.border = 'none';
    element.setAttribute('data-grid-column', String(cell.gridColumn));
    element.setAttribute('data-grid-span', String(cell.gridSpan));
    if (cell.rowSpan && cell.rowSpan > 1)
      element.setAttribute('data-row-span', String(cell.rowSpan));
  }
  if (!templates) return element;
  if (templates.size >= (cell ? 256 : 128)) templates.clear();
  templates.set(key, element);
  return element.cloneNode(false) as HTMLElement;
}
