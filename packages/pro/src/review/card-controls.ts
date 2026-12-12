import { isElementNode } from '@docx-editor.dev/core/editor';
/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

/**
 * The controls inside a review card that handle their own presses: the packaged ones, and
 * anything a host passes in as a card child. A click on one must not activate the card.
 */
export const CARD_OWN_CONTROLS =
  'a[href], button, input, select, textarea, [contenteditable]:not([contenteditable="false"]), ' +
  '.docx-review__reply-box';

/** True when a click on `target` belongs to a control inside the card, not to the card. */
export function isCardControl(target: EventTarget | null): boolean {
  return isElementNode(target) && target.closest(CARD_OWN_CONTROLS) !== null;
}

/**
 * Press targets that act, not read: the card's own controls, plus host controls that are
 * not native ones (`asChild` actions, menus, disclosures). A press on one keeps the guard,
 * so the document keeps its caret and selection. The card itself also has
 * `role="button"`, so the role selector leaves it out.
 */
const PRESS_CONTROLS =
  `${CARD_OWN_CONTROLS}, summary, label, form, ` +
  '[role="button"]:not(.docx-review__card), [role="link"], [role="menuitem"], ' +
  '[role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="tab"], ' +
  '[role="checkbox"], [role="switch"]';

/**
 * The rail regions whose text the reader can select and copy. The slot wraps every card,
 * so a host's own card from a List render prop is selectable too.
 */
const SELECTABLE_REGIONS =
  '.docx-review__slot, .docx-review__card, .docx-review__balloon, [data-review-selectable]';

/**
 * True when a press on `target` starts a native text selection: it lands on text inside a
 * card, a balloon, or a selectable rail part, not on a control. The press keeps its default
 * action, so a drag selects the text and the clipboard copies it. A press on the bare
 * region (card padding) is not a text press, unless the region holds bare text itself: the
 * guard keeps the document caret there.
 */
export function pressSelectsText(target: EventTarget | null): boolean {
  if (!isElementNode(target) || target.closest(PRESS_CONTROLS) !== null) return false;
  const region = target.closest(SELECTABLE_REGIONS);
  if (region === null) return false;
  return region !== target || target.hasAttribute('data-review-selectable') || ownsText(target);
}

/** True when `element` holds visible text itself, as a host card with bare text does. */
function ownsText(element: Element): boolean {
  for (const child of element.childNodes) {
    if (child.nodeType === 3 && (child.nodeValue ?? '').trim() !== '') return true;
  }
  return false;
}

/**
 * True when a mousedown on `target` must leave focus where the browser puts it: a control,
 * or card text the reader may be selecting. Refocusing the card there would blur the host's
 * input or drop the selection.
 */
export function keepsPressFocus(target: EventTarget | null): boolean {
  return isCardControl(target) || pressSelectsText(target);
}

/** The selected range inside `card`, or null when the selection is collapsed or elsewhere. */
function selectedRangeIn(card: Element): Range | null {
  const selection = card.ownerDocument.defaultView?.getSelection() ?? null;
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return card.contains(range.commonAncestorContainer) ? range : null;
}

const rangeAtPress = new WeakMap<Element, Range | null>();

/** Records the card's selection when a press starts, for {@link endsTextSelection}. */
export function notePressSelection(card: Element): void {
  rangeAtPress.set(card, selectedRangeIn(card)?.cloneRange() ?? null);
}

function sameRange(a: Range, b: Range): boolean {
  return (
    a.startContainer === b.startContainer &&
    a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer &&
    a.endOffset === b.endOffset
  );
}

/**
 * True when the press that ended in `card` made a new text selection inside it. That click
 * selects text for copy, so it must not activate the card: activation can move the
 * document caret and re-render the card under the selection. A plain click on text that
 * an earlier drag left selected does not change the selection, so it still activates.
 */
export function endsTextSelection(card: Element): boolean {
  // One press, one answer: a later click with no press of its own (a scripted `click()`,
  // or an assistive technology that sends only `click`) is an activation.
  if (!rangeAtPress.has(card)) return false;
  const before = rangeAtPress.get(card) ?? null;
  rangeAtPress.delete(card);
  const now = selectedRangeIn(card);
  if (!now) return false;
  return !before || !sameRange(before, now);
}
