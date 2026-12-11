// A write into the painted pages that came with no `beforeinput`.
//
// The surface handles every edit as a `beforeinput`, which it prevents and applies to the
// model. `document.execCommand('insertText')`, or a script that writes a text node and fires
// `input`, changes the DOM with no `beforeinput` first. Proofing extensions apply their fixes
// this way. Without a browser proofing module, nothing reads such a write back, so the page
// showed text that the document did not hold until the next repaint. This lane repaints the
// pages from the document at once, so the page always shows what the document holds. The
// browser proofing module replaces this lane and reads the write back as an edit.

/**
 * Edits with text. A format or history `input` changes no text; an empty type is synthetic.
 * Composition input belongs to the input method lane, so it is left out.
 */
const TEXT_INPUT = /^(insert(?!.*Composition)|delete(?!.*Composition)|$)/;

/**
 * Whether an `input` comes from a form control or from content that is not editable text: a
 * picker, a host component in a custom element slot. Those fire `input` with no `beforeinput`,
 * and they are not a write into the painted text. Tag names, not `instanceof`: the pages can be
 * in another window.
 */
function isFormControlInput(event: Event, pages: HTMLElement): boolean {
  const target = event.target as Element | null;
  if (!target || target.nodeType !== 1) return false;
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return true;
  const locked = target.closest('[contenteditable="false"]');
  return locked !== null && pages.contains(locked);
}

export interface StrayInputRepaintDeps {
  readonly pages: HTMLElement;
  isComposing(): boolean;
  /** Land buffered typing, then rebuild the painted pages from the document. */
  repaint(): void;
}

/** @internal */
export function bindStrayInputRepaint(deps: StrayInputRepaintDeps): { destroy(): void } {
  const { pages } = deps;
  // The last `beforeinput`, forgotten after its task. An `input` after one, prevented or
  // not, belongs to the surface's own lanes: a let-through edit, or a prevented deletion that
  // the repair lane repaints.
  let announced: Event | null = null;
  const onBeforeInput = (event: Event): void => {
    announced = event;
    pages.ownerDocument.defaultView?.setTimeout(() => {
      if (announced === event) announced = null;
    }, 0);
  };
  // A composition that ended in this task. Some browsers fire the last `input` of a
  // composition after `compositionend`, with no `beforeinput` of its own.
  let compositionEnded = false;
  const onCompositionEnd = (): void => {
    compositionEnded = true;
    pages.ownerDocument.defaultView?.setTimeout(() => {
      compositionEnded = false;
    }, 0);
  };
  const onInput = (event: Event): void => {
    const input = event as InputEvent;
    const own = announced !== null;
    announced = null;
    if (own || compositionEnded || input.isComposing || deps.isComposing()) return;
    if (isFormControlInput(event, pages)) return;
    if (!TEXT_INPUT.test(input.inputType ?? '')) return;
    deps.repaint();
  };
  pages.addEventListener('beforeinput', onBeforeInput, true);
  pages.addEventListener('input', onInput);
  pages.addEventListener('compositionend', onCompositionEnd, true);
  return {
    destroy() {
      pages.removeEventListener('compositionend', onCompositionEnd, true);
      pages.removeEventListener('beforeinput', onBeforeInput, true);
      pages.removeEventListener('input', onInput);
    },
  };
}
