// The rest of a footnote or endnote that a page could not hold, carried to the next page.

import type { BlockFragmentRecord } from './semantic-records.ts';

/**
 * The rest of one note that continues on the next page. `opened` is true once a page placed
 * a piece of the note: the next piece is then a continuation. `mark` is the mark the opening
 * piece shows. It is null once the note is open, and for a custom mark (customMarkFollows,
 * ST_OnOff, on footnoteReference and endnoteReference, CT_FtnEdnRef; ECMA-376 Part 1, 17.11.14
 * and 17.11.7). A null mark alone cannot tell the two apart.
 */
export interface NoteCarry {
  readonly fragments: readonly BlockFragmentRecord[];
  readonly height: number;
  readonly mark: string | null;
  readonly opened: boolean;
}

/** The carried notes by scope id, in placement order. */
export type NoteCarryMap = Map<string, NoteCarry>;

/**
 * Whether a page that places this carry continues a note that an earlier page opened. Only
 * then does the page separate its notes with the continuation separator (continuationSeparator,
 * ECMA-376 Part 1, 17.11.1; the `continuationSeparator` value of ST_FtnEdn, 17.18.33). A note
 * that no earlier page could start moves whole: the page opens it, and it uses the separator
 * (separator, 17.11.23).
 */
export function noteCarryContinues(carry: NoteCarryMap): boolean {
  for (const { opened } of carry.values()) if (opened) return true;
  return false;
}

/** The notes a carry continues and how much of each is left, as a comparable string. */
export function noteCarryKey(carry: NoteCarryMap): string {
  let key = '';
  for (const [scope, { fragments, height, mark, opened }] of carry) {
    key += `${scope}:${height}:${fragments.length}:${mark ?? ''}:${opened ? 'o' : ''};`;
  }
  return key;
}

/**
 * The mark of a piece that a page places from a carry. A note no page opened yet opens here,
 * with its mark (null for a custom mark). Only a note that an earlier page opened continues.
 */
export function carriedPieceMark(carry: NoteCarry): {
  readonly mark: string | null;
  readonly continuation?: true;
} {
  return carry.opened ? { mark: carry.mark, continuation: true } : { mark: carry.mark };
}

/**
 * What is left of a note after a page placed `split.head` of it. `mark` is the mark the
 * opening piece shows. A note that places nothing keeps it for the page that opens it.
 */
export function noteCarryRest(
  split: {
    readonly head: readonly BlockFragmentRecord[];
    readonly tail: readonly BlockFragmentRecord[];
    readonly tailHeight: number;
  },
  mark: string | null,
  openedBefore = false
): NoteCarry {
  const opened = openedBefore || split.head.length > 0;
  return { fragments: split.tail, height: split.tailHeight, mark: opened ? null : mark, opened };
}
