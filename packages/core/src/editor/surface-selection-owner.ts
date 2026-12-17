// Which element holds the browser's selection, for the two-way selection mirror.

import type { SemanticSelection } from '@docx-editor.dev/core/layout';
import { selectionsEqual, semanticSelectionFromDom } from './dom-selection.ts';

/** The pages' tree: the document, or the shadow root the editor is mounted in. */
type FocusRoot = Node & { readonly activeElement?: Element | null };

/**
 * The element that has focus, as seen from the pages. In a shadow root, the document reports
 * the shadow host, so the root's own `activeElement` names the element. From there, focus
 * inside an open shadow root shows as its host, so the walk goes down to the inner element.
 */
export function focusedElement(pagesLayer: Element): Element | null {
  const root = pagesLayer.getRootNode() as FocusRoot;
  let active = (root.activeElement ?? null) || pagesLayer.ownerDocument.activeElement;
  for (let depth = 0; depth < 32 && active?.shadowRoot?.activeElement; depth += 1) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

/**
 * Whether these pages own the browser's selection, so that a write would take it from nobody
 * else and a selection change may be read back as theirs.
 *
 * True when focus or the selection is already inside these pages, and also when NOTHING
 * holds a selection — writing one then takes it from nobody. What this refuses is the case
 * that matters: a caret living in another element, which a repaint here would otherwise
 * yank away without an interaction.
 */
export function pagesOwnSelection(pagesLayer: HTMLElement): boolean {
  const doc = pagesLayer.ownerDocument;
  const active = focusedElement(pagesLayer);
  if (active && pagesLayer.contains(active)) return true;
  // Text inputs can own focus while the document Selection is empty or still
  // points into our pages. Their native caret is not represented by that Selection.
  if (active && active !== doc.body && active !== doc.documentElement) return false;
  const domSelection = doc.getSelection();
  if (!domSelection || domSelection.rangeCount === 0) return true;
  const anchor = domSelection.anchorNode;
  if (!anchor) return true;
  // A selection anchored in a subtree that has been removed from the document belongs to
  // nobody — a surface that was torn down, or a re-rendered host. Refusing to write over
  // it would leave this surface unable to show its own caret.
  if (!anchor.isConnected) return true;
  return pagesLayer.contains(anchor);
}

/**
 * A proofing extension can select w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31)
 * before the browser delivers selectionchange. Ignore both the range we wrote
 * and its visible part, which can be shorter when a page is outside the viewport.
 * Before the first mirror, require focus. A refused mirror leaves no safe baseline.
 */
export function unmirroredSelection(
  pages: HTMLElement,
  lastMirror: SemanticSelection | null | undefined,
  visibleMirror: SemanticSelection | null
): SemanticSelection | null {
  if (lastMirror === null) return null;
  const dom = pages.ownerDocument.getSelection();
  if (!dom || dom.isCollapsed || !pages.contains(dom.anchorNode)) return null;
  if (lastMirror === undefined && focusedElement(pages) !== pages) return null;
  const range = semanticSelectionFromDom(pages, dom);
  if (!range || (visibleMirror && selectionsEqual(range, visibleMirror))) return null;
  return lastMirror && selectionsEqual(range, lastMirror) ? null : range;
}
