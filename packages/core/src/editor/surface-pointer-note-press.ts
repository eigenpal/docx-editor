// The press on a painted note number, split from `surface-pointer.ts`.
//
// A double click navigates: a body citation opens its note, and the note's own mark returns
// to the body. Both are run characters (footnoteReference / endnoteReference, CT_FtnEdnRef;
// footnoteRef / endnoteRef, CT_Empty; ECMA-376 Part 1, 17.11.14, 17.11.7, 17.11.13, and
// 17.11.6), so one press takes the ordinary lane and puts the caret beside the mark in its own
// story. Text typed after one click then stays in that story instead of going into the note.

/** Where a double press on a note number goes. */
export type NotePressNavigation =
  { readonly kind: 'enter'; readonly scopeId: string } | { readonly kind: 'exit' };

/**
 * Track presses on note numbers. Each call takes one primary press; it returns the navigation
 * when this press completes a double click on the same number, and `null` otherwise.
 *
 * Both presses must land on the same number: a fast press beside it, then one on it, starts a
 * double click on the text and must not open the note. Every press on a number is counted, so
 * the first of a pair is on record for the second.
 */
export function createNotePressTracker(): (
  target: Element | null,
  clicks: () => number
) => NotePressNavigation | null {
  let last: string | null = null;
  return (target, clicks) => {
    const ref = target?.closest<HTMLElement>('[data-docx-note-ref]');
    const mark = target?.closest<HTMLElement>('[data-docx-note-mark-back]');
    const refScope = ref?.dataset.docxNoteScope;
    const press = refScope
      ? `ref:${refScope}`
      : mark
        ? `mark:${mark.dataset.docxNoteScope ?? ''}`
        : null;
    const double = press !== null && clicks() >= 2 && press === last;
    // A navigation ends the pair: a third press starts a new one instead of navigating again.
    last = double ? null : press;
    if (!double) return null;
    return refScope ? { kind: 'enter', scopeId: refScope } : { kind: 'exit' };
  };
}
