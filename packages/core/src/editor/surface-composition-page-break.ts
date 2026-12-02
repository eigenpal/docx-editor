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

/** How long after the deferred break a repeat of the chord is still the same key press. */
const REPEAT_MS = 500;

/** The chord the keymap maps to a page break: Ctrl+Enter, or Cmd+Enter on macOS. */
function isPageBreakChord(event: KeyboardEvent): boolean {
  return event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey;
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

/** @internal */
export function createCompositionPageBreak(deps: {
  readonly insertPageBreak: () => void;
  readonly editable: () => boolean;
  readonly now: () => number;
}): CompositionPageBreak {
  let pending = false;
  let insertedAt = Number.NEGATIVE_INFINITY;
  const insert = (): void => {
    if (!deps.editable()) return;
    deps.insertPageBreak();
    insertedAt = deps.now();
  };
  return {
    keydown(event, inputMethodKey, composing) {
      const chord = isPageBreakChord(event);
      if (inputMethodKey) {
        if (!chord) return false;
        if (composing || event.isComposing) pending = true;
        else insert();
        return false;
      }
      // Any other keydown closes the window, so a later press is the user's again.
      const repeat = chord && deps.now() - insertedAt <= REPEAT_MS;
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
