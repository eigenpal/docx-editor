import { fragmentContainsClipboardObject } from './clipboard-object-selection.ts';
// Paste flavour routing (rich-clipboard-fidelity task 4.1).
//
// Fidelity order: internal fragment, then external `text/html`, then `text/plain` — and
// the degrade is CONTINUOUS: a payload that fails decoding, fails the bounded package
// read, or has a recoverable apply refusal falls to the next flavour. Unsupported object
// content refuses without fallback. Other failures do not leave a no-op
// paste. Non-body stories force the plain lane. Suggesting mode with an author lands the rich
// lanes as one tracked insertion; without an author it falls to the plain lane, which refuses.
// A drop from another application routes through here when it carries `text/html`.

import { fragmentFromHtml } from './clipboard-fragment-codec.ts';
import { projectExternalHtml } from './clipboard-html-read.ts';

export interface PasteRouteTarget {
  /** True when a fragment landing is even possible: body story, editing or suggesting. */
  readonly richLaneOpen: boolean;
  /**
   * False permits fallback; unsupported-content refuses the complete paste; refused stops the
   * routing after the target published its reason. `wholeRows` is true for a copy of whole
   * table rows, false for a copy of cells that are not whole rows, and absent otherwise.
   * `ownCopy` is true for the fragment this editor embedded, false for projected HTML.
   */
  pasteFragment(
    bytes: Uint8Array,
    lastMarkCovered: boolean,
    wholeRows?: boolean,
    ownCopy?: boolean
  ): boolean | 'unsupported-content' | 'refused';
  insertPlainText(text: string): void;
}

export interface PasteRouteInput {
  readonly html: string | null;
  readonly text: string;
  /** Cmd+Shift+V or the pasteWithoutFormatting command: plain lane, no questions. */
  readonly forcePlain: boolean;
}

export type PasteRouteLane =
  'fragment' | 'external-html' | 'plain' | 'none' | 'unsupported-content';

/** Route one paste payload; reports the lane that actually landed. */
export function routePaste(target: PasteRouteTarget, input: PasteRouteInput): PasteRouteLane {
  const plain = (): PasteRouteLane => {
    if (input.text.length === 0) return 'none';
    target.insertPlainText(input.text);
    return 'plain';
  };

  if (input.forcePlain) return plain();
  const html = input.html;
  if (html === null || html.length === 0) return plain();

  const embedded = fragmentFromHtml(html);
  const rows = embedded?.wholeRows ? true : embedded?.partialCells ? false : undefined;
  // The projection of the same HTML keeps a partial cell copy's marker, so it overwrites
  // selected rows too. Only the fragment carries whole rows into a table at a caret.
  const projectedRows = rows === false ? false : undefined;
  if (!target.richLaneOpen) {
    if (embedded && fragmentContainsClipboardObject(embedded.bytes)) return 'unsupported-content';
    return plain();
  }
  if (embedded) {
    const result = target.pasteFragment(embedded.bytes, embedded.lastMarkCovered, rows, true);
    if (result === 'unsupported-content') return 'unsupported-content';
    // Copied rows that the table refused do not land as a nested table instead.
    if (result === 'refused') return 'none';
    if (result) return 'fragment';
  }

  const projected = projectExternalHtml(html);
  if (projected.ok && projected.truncated && input.text.length > 0) return plain();
  if (projected.ok) {
    const result = target.pasteFragment(
      projected.fragmentBytes,
      projected.lastMarkCovered,
      projectedRows,
      false
    );
    if (result === 'unsupported-content') return 'unsupported-content';
    if (result === 'refused') return 'none';
    if (result) return 'external-html';
  }

  return plain();
}
