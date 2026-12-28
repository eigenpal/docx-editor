// Copy, cut and paste of ONE selected drawing that is not a chart: a picture, a shape, a line,
// a text box or a group, DrawingML or legacy VML. The chart clipboard also
// carries a token for pasting a chart as a selected drawing.
//
// A selected drawing is a collapsed caret at its anchor, so the range copy finds nothing to
// copy. This lane copies the drawing's one offset unit as an ordinary clipboard fragment
// instead. The paste then takes the ordinary fragment lane: it lands at the caret, gets a fresh
// `wp:docPr` id, keeps its size, formatting and position offsets, and replicates like every
// other rich paste. A paste that lands exactly one floating drawing selects it, so the copy is
// ready to move. An inline drawing keeps the caret after it, so typing continues the line.
//
// The drawing brings every part it names: a diagram, an embedded object, a linked picture. A copy
// never refuses. A shape selected inside a group copies as a drawing of its own, a drawing whose
// data is missing copies as the placeholder it shows, and a drawing too large for the clipboard
// stays in this page's memory, where a paste in the same page takes it.
//
// In the interop HTML and the plain text, a text box gives its text, and a
// shape with nothing to show gives nothing rather than an empty paragraph.

import type { FragmentCoverage, OoxmlNode, OoxmlPart } from '@docx-editor.dev/core/store';
import { findNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import { isRunLevelMcAlternateContent } from '../store/package/drawing-projection.ts';
import { WML_NAMESPACE_URI, type OoxmlElement } from '../store/package/ooxml-tree.ts';
import { WP_NAMESPACE_URI } from '../store/package/ooxml-shared.ts';
import { VML, attribute } from '../store/package/legacy-vml-values.ts';
import { travelPartsOf } from '../store/store/clipboard-travel-parts.ts';
import { isRememberedCopy } from '../store/store/clipboard-own-fragment.ts';
import {
  groupMemberDrawing,
  placeholderDrawing,
  withDrawing,
} from '../store/store/clipboard-standalone-drawing.ts';
import { withoutDanglingReferences } from '../store/store/clipboard-dangling-references.ts';
import { binaryPartBytes } from '../store/package/chart-edit/data.ts';
import { IMAGE_RELATIONSHIP_TYPE } from '../store/package/relationships.ts';
import { resolveInternalTarget } from '../store/package/opc-names.ts';
import { relationshipsOf } from '../store/package/package-edit.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import { collectRelationshipIds } from '../store/store/clipboard-fragment-closure.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { buildCopyFlavours, escapeHtml, type CopyFlavours } from './clipboard-copy-payload.ts';
import { fragmentFromHtml } from './clipboard-fragment-codec.ts';
import type { SurfaceClipboardDeps } from './surface-clipboard-ops.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { resolveSelectedDrawingRecord } from './selected-drawing-record.ts';
import { GROUP_MEMBER_REFERENCE_REASON, selectedGroupMember } from './group-member-selection.ts';

/**
 * Why a drawing too large for the clipboard refuses to paste outside the page that copied it.
 * Translated the same way.
 */
export const DRAWING_CLIPBOARD_SIZE_REASON =
  'this drawing is too large to paste outside the tab that copied it';

export const DRAWING_PASTE_CELLS_REASON = 'place the caret in the text to paste a drawing';
export const DRAWING_PASTE_FAILED_REASON = 'this drawing cannot be pasted here';

/** Why a copied drawing refuses to paste while the document is open for viewing. Shared. */
export const DRAWING_PASTE_VIEWING_REASON = 'the document is open for viewing';

/** Why text refuses to paste into a selected text box whose text cannot be edited. Translated the same way. */
export const TEXT_BOX_PASTE_REASON =
  'the text in this text box cannot be edited; place the caret in the text to paste';

/** Why text refuses to paste into a text box that continues another box's text. Translated the same way. */
export const LINKED_TEXT_BOX_PASTE_REASON =
  'text cannot be pasted into a linked text box; place the caret in the text to paste';

/** A text box cannot contain another text box or legacy VML. */
export const TEXT_BOX_PICTURE_PASTE_REASON =
  'this object cannot go inside a text box; paste it in the document body';

/** Every sentence the drawing clipboard refuses with, which `exec` gives back as its reason. */
export const DRAWING_CLIPBOARD_REASONS: ReadonlySet<string> = new Set([
  GROUP_MEMBER_REFERENCE_REASON,
  DRAWING_CLIPBOARD_SIZE_REASON,
  DRAWING_PASTE_VIEWING_REASON,
  DRAWING_PASTE_CELLS_REASON,
  DRAWING_PASTE_FAILED_REASON,
  TEXT_BOX_PASTE_REASON,
  LINKED_TEXT_BOX_PASTE_REASON,
  TEXT_BOX_PICTURE_PASTE_REASON,
]);

/** Markup compatibility, whose `mc:Fallback` repeats the `mc:Choice` content. */
const MC_NAMESPACE_URI = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

/** The attribute that marks the HTML flavour of one copied drawing. */
const DRAWING_COPY_ATTRIBUTE = 'data-docx-editor-drawing';

/** Whether `html` is the HTML flavour of one copied drawing. */
export function isDrawingCopyHtml(html: string | null): boolean {
  return html !== null && html.includes(`${DRAWING_COPY_ATTRIBUTE}="1"`);
}

/** The attribute that marks a copied drawing whose fragment stayed in the page's memory. */
export const KEPT_IN_PAGE_ATTRIBUTE = 'data-docx-editor-drawing-kept';

/** Whether `html` names a copied drawing that only the page that copied it can paste. */
export function isDrawingOfAnotherPage(html: string | null): boolean {
  if (html === null || !html.includes(`${KEPT_IN_PAGE_ATTRIBUTE}="1"`)) return false;
  const written = fragmentFromHtml(html);
  return !written || !isRememberedCopy(written.bytes);
}

/** A run-level drawing the clipboard can address: DrawingML, its `mc` wrapper, VML, or an object. */
function isDrawingAtom(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  if (node.kind === 'drawing' || isRunLevelMcAlternateContent(node)) return true;
  const element = node as OoxmlElement;
  return (
    element.namespaceUri === WML_NAMESPACE_URI &&
    (element.localName === 'pict' || element.localName === 'object')
  );
}

/** The paragraph and the offset unit that hold the drawing `drawingNodeId`, or null. */
export function drawingUnitIn(
  part: OoxmlPart,
  drawingNodeId: string
): { readonly paragraphId: string; readonly start: number; readonly end: number } | null {
  const drawing = findNode(part, drawingNodeId);
  if (!drawing || !isDrawingAtom(drawing)) return null;
  for (let node = parentNodeOf(part, drawingNodeId); node; node = parentNodeOf(part, node.id)) {
    if (node.kind === 'paragraph') {
      const span = paragraphOffsetIndex(node).spanOf(drawingNodeId);
      return span && span.end > span.start
        ? { paragraphId: node.id, start: span.start, end: span.end }
        : null;
    }
  }
  return null;
}

/**
 * Whether the drawing floats: a DrawingML anchor, or a VML shape positioned on its own. A pasted
 * floating drawing is selected; an inline one keeps the caret after it.
 */
export function isFloatingDrawing(drawing: OoxmlNode): boolean {
  const pending: OoxmlNode[] = [drawing];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.kind === 'textValue') continue;
    const element = node as OoxmlElement;
    // A text box story holds its own drawings; they say nothing about this one.
    if (element.namespaceUri === WML_NAMESPACE_URI && element.localName === 'txbxContent') continue;
    if (element.namespaceUri === WP_NAMESPACE_URI && element.localName === 'anchor') return true;
    if (
      element.namespaceUri === VML &&
      /position\s*:\s*absolute/i.test(attribute(element, 'style') ?? '')
    )
      return true;
    for (const child of node.children) pending.push(child);
  }
  return false;
}

/** The relationships of the drawing whose data the document does not hold. */
function missingReferences(
  pkg: OoxmlPackage,
  part: OoxmlPart,
  drawing: OoxmlNode
): ReadonlySet<string> {
  const missing = new Set<string>();
  collectRelationshipIds([drawing], missing);
  for (const record of relationshipsOf(pkg, part.name)) {
    if (!missing.has(record.id)) continue;
    const target =
      record.targetMode === 'External'
        ? null
        : resolveInternalTarget(record.ownerPart, record.rawTarget);
    if (
      target === null ||
      travelPartsOf(pkg, record, 'own') !== null ||
      (target.ok &&
        record.type === IMAGE_RELATIONSHIP_TYPE &&
        binaryPartBytes(pkg, target.partName))
    )
      missing.delete(record.id);
  }
  return missing;
}

/** What a copy of the drawing `node` takes, when that is not the drawing as it stands. */
function standInFor(
  pkg: OoxmlPackage,
  part: OoxmlPart,
  node: OoxmlNode,
  memberNodeId: string | null | undefined
): OoxmlElement | null {
  if (memberNodeId) return groupMemberDrawing(node, memberNodeId);
  const missing = missingReferences(pkg, part, node);
  return withoutDanglingReferences([node], missing).length === 0
    ? placeholderDrawing(node, missing)
    : null;
}

/**
 * The selected drawing as the clipboard lanes read it: its node and part, and the shape inside
 * it that is selected rather than the drawing itself. Null when no drawing is selected.
 */
export function clipboardSelectedDrawing(surface: PaginatedSurface): {
  readonly drawingNodeId: string;
  readonly ownerPartName: string;
  readonly memberNodeId: string | null;
} | null {
  const record = resolveSelectedDrawingRecord(surface);
  if (!record) return null;
  return {
    drawingNodeId: record.drawingNodeId,
    ownerPartName: record.ownerPartName,
    memberNodeId: selectedGroupMember(surface, record.drawingNodeId),
  };
}

/** Select a pasted drawing and bring the whole of it into view, as a chart insert does. */
export function selectPastedDrawing(
  surface: PaginatedSurface,
  drawingNodeId: string,
  paragraphId: string
): void {
  if (surface.selectDrawing(drawingNodeId, paragraphId))
    surface.revealPosition(surface.state().selection.head, { block: 'nearest' });
}

/**
 * The range of one drawing: its own offset unit, never its paragraph mark, so the paste lands
 * inline at the caret. Null when the drawing has no place in the text.
 */
export function drawingCoverage(
  pkg: OoxmlPackage,
  drawing: { readonly drawingNodeId: string; readonly ownerPartName: string }
): FragmentCoverage | null {
  const part = pkg.parts.get(drawing.ownerPartName);
  const unit = part && drawingUnitIn(part, drawing.drawingNodeId);
  return unit
    ? {
        partName: part.name,
        paragraphIds: [unit.paragraphId],
        startOffset: unit.start,
        endOffset: unit.end,
        coveredParagraphIds: [],
        fullyCoveredBlockIds: [],
        lastMarkCovered: false,
      }
    : null;
}

/**
 * The flavours of the one selected drawing, or null when the selection is not one drawing. A
 * shape selected inside a group copies on its own.
 */
export function drawingCopyFlavours(deps: SurfaceClipboardDeps): CopyFlavours | null {
  if (deps.cellSelection()) return null;
  const { from, to } = deps.orderedRange();
  if (from.paragraphId !== to.paragraphId || from.offset !== to.offset) return null;
  const drawing = deps.selectedDrawing?.();
  if (!drawing) return null;
  const current = deps.session.currentPackage();
  const part = current.parts.get(drawing.ownerPartName);
  const held = part && findNode(part, drawing.drawingNodeId);
  const coverage = drawingCoverage(current, drawing);
  if (!held || !coverage) return null;
  const standIn = standInFor(current, part, held, drawing.memberNodeId);
  const isolated =
    held.kind !== 'textValue' &&
    withDrawing(current, part.name, drawing.drawingNodeId, standIn ?? held);
  const text = textBoxTextOf(standIn ?? held);
  const flavours = buildCopyFlavours({
    text,
    cellRectangle: false,
    coverage: isolated ? { ...coverage, startOffset: 0, endOffset: 1 } : coverage,
    pkg: isolated || current,
    keepOversized: true,
    // The interop HTML holds the text box's text, or a picture, or nothing at all.
    interopHtml: (rendered) =>
      text
        ? text
            .split('\n')
            .map((line) => `<p>${escapeHtml(line)}</p>`)
            .join('')
        : rendered.includes('<img')
          ? rendered
          : '',
  });
  // Marked, so a paste where no drawing can land refuses instead of pasting the text alone.
  const kept = flavours.oversized ? ` ${KEPT_IN_PAGE_ATTRIBUTE}="1"` : '';
  const html =
    flavours.html?.replace(/^<div /, `<div ${DRAWING_COPY_ATTRIBUTE}="1"${kept} `) ?? null;
  return { text: flavours.text, html, drawingNodeId: drawing.drawingNodeId };
}

/** The floating drawing that fills the one offset unit ending at `offset`, or null. */
export function floatingDrawingEndingAt(
  part: OoxmlPart,
  paragraphId: string,
  offset: number
): string | null {
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return null;
  const index = paragraphOffsetIndex(paragraph);
  const pending: OoxmlNode[] = [...paragraph.children];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.kind === 'textValue') continue;
    const span = index.spanOf(node);
    if (!span || span.end < offset || span.start >= offset) continue;
    if (isDrawingAtom(node))
      return span.start === offset - 1 && span.end === offset && isFloatingDrawing(node)
        ? node.id
        : null;
    for (const child of node.children) pending.push(child);
  }
  return null;
}

/**
 * The text of the text box stories inside a drawing, one line per paragraph, or the empty
 * string. A group copies every box's text, in document order.
 */
function textBoxTextOf(drawing: OoxmlNode): string {
  const lines: string[] = [];
  const visit = (node: OoxmlNode, inBox: boolean): void => {
    if (node.kind === 'textValue') return;
    const element = node as OoxmlElement;
    // A compatibility wrapper holds the same box twice; its fallback is not more text.
    if (element.namespaceUri === MC_NAMESPACE_URI && element.localName === 'Fallback') return;
    const box =
      inBox || (element.namespaceUri === WML_NAMESPACE_URI && element.localName === 'txbxContent');
    if (box && node.kind === 'paragraph') {
      lines.push(paragraphPlainText(node));
      return;
    }
    for (const child of node.children) visit(child, box);
  };
  visit(drawing, false);
  return lines.join('\n').trim() === '' ? '' : lines.join('\n');
}

/** A paragraph's run text: `w:t` as written, `w:tab` as a tab, `w:br` as a line break. */
function paragraphPlainText(paragraph: OoxmlNode): string {
  let text = '';
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') {
      text += node.value;
      return;
    }
    const element = node as OoxmlElement;
    if (element.namespaceUri === WML_NAMESPACE_URI) {
      if (element.localName === 'tab') text += '\t';
      else if (element.localName === 'br' || element.localName === 'cr') text += '\n';
      // Deleted text, field instructions and nested boxes are not this paragraph's text.
      if (['delText', 'instrText', 'del', 'txbxContent'].includes(element.localName)) return;
    }
    for (const child of node.children) visit(child);
  };
  if (paragraph.kind !== 'textValue') for (const child of paragraph.children) visit(child);
  return text;
}
