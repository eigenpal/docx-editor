// The rest of a footnote or endnote that a page could not hold, carried to the next page.

import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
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

/**
 * The separator of a footnote area that `carry` feeds. The continuation separator
 * (continuationSeparator, CT_Empty; ECMA-376 Part 1, 17.11.1) separates the body from notes
 * "which began on a previous page". So only a footnote that an earlier page opened makes the
 * page a continuation page. A footnote moved whole begins on this page. From compatibility
 * mode 15 on, a continuation page also draws the separator (separator, CT_Empty; 17.11.23).
 *
 * Footnotes placed at the end of a section or the document (pos, CT_FtnPos, ST_FtnPos;
 * 17.11.21) take the same rule in the end area.
 */
export function footnoteSeparatorKind(
  carry: NoteCarryMap,
  compatibilityMode: number | undefined
): 'separator' | 'continuationSeparator' {
  if (hasCompatibilityRule(compatibilityMode, 'noteContinuationKeepsSeparator')) return 'separator';
  for (const [scopeId, { opened }] of carry) {
    if (opened && scopeId.startsWith('footnote:')) return 'continuationSeparator';
  }
  return 'separator';
}
