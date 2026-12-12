// CTRL/CMD+ENTER WHILE AN INPUT METHOD COMPOSES (#2286).
//
// The keymap leaves every key of an active composition to the input method
// (`isComposingKeyEvent`). For the page-break chord that dropped the break: Chromium on macOS
// sends the chord's keydown with `isComposing` set, commits the composition, and sends no
// second keydown after `compositionend`. Other platforms send the chord again after
// `compositionend`, and the keymap acts on that one.
//
// So a page-break chord seen during a composition is remembered, and the break goes in once the
// composed text is committed. A repeat of the chord right after that is the same key press,
// so it is skipped and the break goes in once.

import type { PaginatedSurface } from './paginated-surface-contract.ts';

/** How long after the deferred break a repeat of the chord is still the same key press. */
const REPEAT_MS = 500;

/** The chord the keymap maps to a page break: Ctrl+Enter, or Cmd+Enter on macOS. */
function isPageBreakChord(event: KeyboardEvent): boolean {
  return event.key === 'Enter' && (event.ctrlKey || event.metaKey);
}

/** @internal */
export interface CompositionPageBreak {
  /**
   * Read a keydown before the keymap. Answers true when the keymap must skip it: it repeats a
   * chord already acted on.
   *
   * A chord that the input method owns (`inputMethodKey`) waits for the commit while a
   * composition is active. After `compositionend` (the commit key that Safari sends then), the
   * composed text is already in, so the break goes in now.
   */
  keydown(event: KeyboardEvent, inputMethodKey: boolean, composing: boolean): boolean;
  /** Wrap the `compositionend` handler: the waiting break goes in after the commit. */
  afterCompositionEnd(
    onCompositionEnd: (event: CompositionEvent) => void
  ): (event: CompositionEvent) => void;
}

/**
 * The page-break chord during a composition, for one surface. The break goes in only while the
 * surface is editable.
 *
 * @internal
 */
export function createCompositionPageBreak(
  surface: Pick<PaginatedSurface, 'insertPageBreak' | 'editingMode'>,
  pagesLayer: HTMLElement,
  destroyed: () => boolean
): CompositionPageBreak {
  const now = (): number => globalThis.performance?.now() ?? Date.now();
  let pending = false;
  let insertedAt = Number.NEGATIVE_INFINITY;
  const insert = (): void => {
    if (destroyed() || surface.editingMode() === 'view' || pagesLayer.contentEditable === 'false')
      return;
    surface.insertPageBreak();
    insertedAt = now();
  };
  return {
    keydown(event, inputMethodKey, composing) {
      const chord = isPageBreakChord(event);
      if (inputMethodKey) {
        // Another key of the composition means the chord did not end it: the user went on
        // composing, so a later commit is not the chord's.
        if (!chord) pending = false;
        else if (composing || event.isComposing) pending = true;
        else if (now() - insertedAt > REPEAT_MS) insert();
        return false;
      }
      // Any other keydown closes the window, so a later press is the user's again.
      const repeat = chord && now() - insertedAt <= REPEAT_MS;
      insertedAt = Number.NEGATIVE_INFINITY;
      if (repeat) event.preventDefault();
      return repeat;
    },
    afterCompositionEnd(onCompositionEnd) {
      return (event) => {
        onCompositionEnd(event);
        if (!pending) return;
        pending = false;
        insert();
      };
    },
  };
}
