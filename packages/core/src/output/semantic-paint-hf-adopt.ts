// Repaint the header and footer layer of a retained sheet in place.
//
// A header or footer edit changes the furniture of every page that shows the story. Their
// body blocks, notes and drawings did not move, so the sheet keeps them and only the layer
// the header and footer paint is rebuilt: its behind-text drawings, bands, hover targets,
// page-relative in-front drawings and edit pills.

import type { PageRecord } from '../layout/semantic-records.ts';
import {
  paintHeaderFooterLayer,
  type HeaderFooterLayerPainter,
} from './semantic-paint-hf-layer.ts';

/** Whether a sheet child belongs to the header and footer layer, pills excluded. */
function inLayer(element: HTMLElement): boolean {
  const data = element.dataset;
  return (
    data.docxHfBehind !== undefined ||
    data.docxHfHover !== undefined ||
    data.docxHfFront !== undefined ||
    (data.docxHf !== undefined && !element.classList.contains('docx-hf--placeholder'))
  );
}

/**
 * Replace the header and footer layer on `sheet` with one painted from `page`. Returns false,
 * touching nothing, when the sheet does not hold a layer to replace where the new one goes.
 */
export function replaceHeaderFooterLayer(
  document: Document,
  sheet: HTMLElement,
  page: PageRecord,
  painter: HeaderFooterLayerPainter,
  pageCountChanged: boolean
): boolean {
  const layer: HTMLElement[] = [];
  const hints: HTMLElement[] = [];
  for (const child of sheet.children as HTMLCollectionOf<HTMLElement>) {
    if (child.dataset.docxHfHint !== undefined) hints.push(child);
    else if (inLayer(child)) layer.push(child);
  }
  if (layer.length === 0) return false;
  const scratch = document.createElement('div');
  const nextHints = paintHeaderFooterLayer(document, scratch, page, painter);
  // Pills go where the old ones were, over the body; with none there, no place is known.
  if (nextHints.length > 0 && hints.length === 0) return false;
  if (pageCountChanged && refreshBands(layer, hints, scratch, nextHints)) return true;
  const anchor = layer[0]!;
  for (const element of [...scratch.children]) sheet.insertBefore(element, anchor);
  const hintAnchor = hints.at(-1)?.nextSibling ?? null;
  for (const hint of nextHints) sheet.insertBefore(hint, hintAnchor);
  for (const element of [...layer, ...hints]) element.remove();
  return true;
}

/**
 * NUMPAGES (ECMA-376 Part 1 §17.16.5.42) can change every visible w:hdr
 * and w:ftr (CT_HdrFtr, §§17.10.4 and 17.10.3) at once. A sheet-level
 * insertion can invalidate sibling styles throughout the body. Keep the
 * bands when their attributes, order and hover targets are unchanged.
 * Lifted drawings or a resized band need the full layer replacement.
 */
function refreshBands(
  layer: readonly HTMLElement[],
  hints: readonly HTMLElement[],
  scratch: HTMLElement,
  nextHints: readonly HTMLElement[]
): boolean {
  if (layer.length !== scratch.childElementCount || hints.length !== nextHints.length) return false;
  if (!hints.every((hint, i) => hint.isEqualNode(nextHints[i]!))) return false;
  const replacements: [HTMLElement, Element][] = [];
  for (const [index, band] of layer.entries()) {
    const next = scratch.children[index]!;
    if (band.dataset.docxHfHover !== undefined && band.isEqualNode(next)) continue;
    if (
      band.dataset.docxHf === undefined ||
      !band.cloneNode(false).isEqualNode(next.cloneNode(false))
    )
      return false;
    replacements.push([band, next]);
  }
  // Validate the complete layer before mutating any live band. Keep the newly
  // painted descendants, including their drawing registrations.
  for (const [band, next] of replacements) {
    const contents = scratch.ownerDocument.createDocumentFragment();
    while (next.firstChild) contents.append(next.firstChild);
    band.replaceChildren(contents);
  }
  return true;
}
