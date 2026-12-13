// Table-cell border paint: scale and draw layout-owned records only.
//
// Conflict resolution, compound stroke/gap/extent/inset math, and corner endpoint
// ownership live in `layout/table-borders.ts`. This module must not invent geometry.

import type {
  ResolvedCellBorders,
  ResolvedTableBorderEdge,
  TableBorderStrokeRecord,
} from '@docx-editor.dev/core/layout';

import { applyDashBackground, applyHatchBackground } from './border-pattern-css.ts';
import { paintCellDiagonals } from './table-cell-diagonal-paint.ts';

const HEX = /^[0-9A-Fa-f]{6}$/;

export type TableBorderSide = 'Top' | 'Right' | 'Bottom' | 'Left';

/** Map a layout-owned table border style to a CSS border-style keyword. */
export function cssBorderStyle(style: ResolvedTableBorderEdge['style']): string {
  switch (style) {
    case 'dashed':
      return 'dashed';
    case 'dotted':
      return 'dotted';
    case 'thick':
    case 'single':
    default:
      return 'solid';
  }
}

function hexColor(color: string | null | undefined): string {
  return color && HEX.test(color) ? color : '000000';
}

// All keys describe detached elements in a single host document. An edit may
// move or restyle a mounted border without changing any subsequent clones.
const overlays = new WeakMap<Document, Map<string, HTMLDivElement>>();
const strokeTemplates = new WeakMap<Document, Map<string, HTMLDivElement>>();

/** Selection-inert overlay shell for layout-owned stroke records. */
function createTableBorderOverlay(document: Document, className: string): HTMLDivElement {
  // Only the three fixed class names in paintPublishedStrokes enter this map.
  let templates = overlays.get(document);
  if (!templates) overlays.set(document, (templates = new Map()));
  const known = templates.get(className);
  if (known) return known.cloneNode(false) as HTMLDivElement;
  const overlay = document.createElement('div');
  overlay.className = className;
  overlay.setAttribute('aria-hidden', 'true');
  overlay.setAttribute('contenteditable', 'false');
  overlay.style.position = 'absolute';
  overlay.style.left = '0';
  overlay.style.top = '0';
  overlay.style.right = '0';
  overlay.style.bottom = '0';
  overlay.style.overflow = 'visible';
  overlay.style.pointerEvents = 'none';
  overlay.style.boxSizing = 'border-box';
  // The next row's background must not cover this cell's shared horizontal rule.
  overlay.style.zIndex = '1';
  templates.set(className, overlay);
  return overlay.cloneNode(false) as HTMLDivElement;
}

function applyCssEdge(
  element: HTMLElement,
  side: TableBorderSide,
  edge: ResolvedTableBorderEdge | undefined,
  scale: number
): void {
  if (!edge) return;
  const color = `#${hexColor(edge.color)}`;
  const widthPx = `${Math.max(0, edge.widthPt * scale)}px`;
  element.style[`border${side}Width` as 'borderTopWidth'] = widthPx;
  element.style[`border${side}Color` as 'borderTopColor'] = color;
  element.style[`border${side}Style` as 'borderTopStyle'] = cssBorderStyle(edge.style);
}

function appendStroke(
  document: Document,
  host: HTMLElement,
  stroke: TableBorderStrokeRecord,
  scale: number,
  className: string
): HTMLElement {
  // w:tcBorders (CT_TcBorders, ECMA-376 Part 1, §17.4.66). An ordinary
  // stroke depends on its scaled rectangle, role, side, line style and color.
  // A pattern can also depend on an arbitrary sequence of dashes and gaps.
  const color = hexColor(stroke.color);
  let templates: Map<string, HTMLDivElement> | undefined;
  let key = '';
  if (!stroke.hatch && !stroke.dashPt) {
    templates = strokeTemplates.get(document);
    if (!templates) strokeTemplates.set(document, (templates = new Map()));
    key =
      `${className}:${stroke.role}:${stroke.side}:${stroke.cssStyle}:${color}:` +
      `${stroke.x * scale}:${stroke.y * scale}:${stroke.width * scale}:${stroke.height * scale}`;
    const known = templates.get(key);
    if (known) return host.appendChild(known.cloneNode(false) as HTMLDivElement);
  }
  const seg = document.createElement('div');
  seg.className = className;
  seg.setAttribute('data-edge', stroke.side);
  seg.setAttribute('data-stroke', stroke.role);
  seg.style.position = 'absolute';
  seg.style.left = `${stroke.x * scale}px`;
  seg.style.top = `${stroke.y * scale}px`;
  seg.style.width = `${stroke.width * scale}px`;
  seg.style.height = `${stroke.height * scale}px`;
  seg.style.pointerEvents = 'none';
  const vertical = stroke.side === 'left' || stroke.side === 'right';
  if (stroke.hatch) applyHatchBackground(seg, color, scale);
  else if (stroke.dashPt) applyDashBackground(seg, color, stroke.dashPt, vertical, scale);
  else {
    // A solid stroke is a one-sided CSS border too, not a filled box. The browser snaps both
    // edges of a box to device pixels, so a thin filled box at a fractional position paints
    // one or two device pixels wide and neighboring rules of one width look different. A
    // border width snaps on its own, to the same whole number of device pixels everywhere.
    const horizontal = stroke.side === 'top' || stroke.side === 'bottom';
    seg.style.boxSizing = 'border-box';
    seg.style[horizontal ? 'borderTop' : 'borderLeft'] =
      `${(horizontal ? stroke.height : stroke.width) * scale}px ${stroke.cssStyle} #${color}`;
  }
  if (!templates) return host.appendChild(seg);
  if (templates.size >= 384) templates.clear();
  templates.set(key, seg);
  return host.appendChild(seg.cloneNode(false) as HTMLDivElement);
}

function paintPublishedStrokes(
  document: Document,
  element: HTMLElement,
  strokes: readonly TableBorderStrokeRecord[],
  scale: number
): HTMLElement[] {
  // w:tcBorders (CT_TcBorders, ECMA-376 Part 1, 17.4.66). A common
  // single rule needs only one overlay. Create each host on first use,
  // then append them in paint order regardless of stroke order.
  let middle: Set<TableBorderStrokeRecord['side']> | undefined;
  for (const stroke of strokes)
    if (stroke.role === 'middle') (middle ??= new Set()).add(stroke.side);
  let doubleHost: HTMLElement | undefined;
  let tripleHost: HTMLElement | undefined;
  let edgeHost: HTMLElement | undefined;
  const painted: HTMLElement[] = [];

  for (const stroke of strokes) {
    if (stroke.role === 'edge') {
      edgeHost ??= createTableBorderOverlay(document, 'docx-table-border-edge');
      painted.push(
        appendStroke(document, edgeHost, stroke, scale, 'docx-table-border-edge-stroke')
      );
      continue;
    }
    if (middle?.has(stroke.side)) {
      tripleHost ??= createTableBorderOverlay(document, 'docx-table-border-triple');
      painted.push(
        appendStroke(document, tripleHost, stroke, scale, 'docx-table-border-triple-stroke')
      );
      continue;
    }
    if (stroke.role === 'outer' || stroke.role === 'inner') {
      doubleHost ??= createTableBorderOverlay(document, 'docx-table-border-double');
      painted.push(
        appendStroke(document, doubleHost, stroke, scale, 'docx-table-border-double-stroke')
      );
    }
  }

  if (doubleHost) element.append(doubleHost);
  if (tripleHost) element.append(tripleHost);
  if (edgeHost) element.append(edgeHost);
  return painted;
}

/**
 * Apply layout-owned cell borders: CSS for simple full-side edges, inert overlays for
 * published stroke records. No metrics, gap, conflict, or corner ownership here.
 *
 * Returns the painted stroke elements, which follow record order with any stroke the overlay
 * rules skip left out, or undefined when the cell publishes no strokes.
 */
export function applyCellBorders(
  document: Document,
  element: HTMLElement,
  borders: ResolvedCellBorders | undefined,
  scale: number
): HTMLElement[] | undefined {
  if (!borders) return;
  paintCellDiagonals(document, element, borders, scale);
  const publishedSides =
    borders.strokes?.length && new Set(borders.strokes.map((stroke) => stroke.side));
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const published = publishedSides && publishedSides.has(side);
    if (!published && !borders[side]) continue;
    const cssSide = `${side[0]!.toUpperCase()}${side.slice(1)}` as TableBorderSide;
    applyCssEdge(element, cssSide, borders[side], scale);
    // Convenience edge metadata must not add a second inward stroke beneath the
    // authoritative layout rectangle (including centered and partial edges).
    if (published) element.style[`border${cssSide}Style` as 'borderTopStyle'] = 'none';
  }
  if (borders?.strokes && borders.strokes.length > 0) {
    return paintPublishedStrokes(document, element, borders.strokes, scale);
  }
  return undefined;
}
