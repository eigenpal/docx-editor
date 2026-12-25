// Paste flavour routing (rich-clipboard-fidelity task 4.1).
//
// Fidelity order: internal fragment, then external `text/html`, then `text/plain` — and
// the degrade is CONTINUOUS: a payload that fails decoding, fails the bounded package
// read, or has a recoverable apply refusal falls to the next flavour. Unsupported object
// content refuses without fallback. Other failures do not leave a no-op
// paste. Text boxes take tables as text. Suggesting mode with an author lands the rich
// lanes as one tracked insertion; without an author it falls to the plain lane, which refuses.
// A drop from another application routes through here when it carries `text/html`.

import { fragmentFromHtml, type FragmentRows } from './clipboard-fragment-codec.ts';
import { projectExternalHtml } from './clipboard-html-read.ts';

// w:moveFrom and w:moveTo (CT_RunTrackChange, ECMA-376 Part 1
// §§17.13.5.22, 17.13.5.25) cannot become nested suggestions. Replacing
// the selection with projected HTML would lose the move and any chart.
export const UNTRACKABLE_PASTE_REASON = 'this selection cannot be pasted as a tracked change';

export interface PasteRouteTarget {
  /** True when the destination accepts rich content in editing or suggesting mode. */
  readonly richLaneOpen: boolean;
  /**
   * False permits fallback; unsupported-content refuses the complete paste; refused stops the
   * routing after the target published its reason. `rows` says what a copy from a cell
   * selection holds ({@link FragmentRows}), and is absent for any other copy. `ownCopy` is
   * true for the fragment this editor embedded, false for projected HTML.
   */
  pasteFragment(
    bytes: Uint8Array,
    lastMarkCovered: boolean,
    rows?: FragmentRows,
    ownCopy?: boolean
  ): boolean | 'refused';
  insertPlainText(text: string): void;
}

export interface PasteRouteInput {
  readonly html: string | null;
  readonly text: string;
  /** Cmd+Shift+V or the pasteWithoutFormatting command: plain lane, no questions. */
  readonly forcePlain: boolean;
}

export type PasteRouteLane = 'fragment' | 'external-html' | 'plain' | 'none';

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
  const rows = embedded?.rows ?? undefined;
  // The projection of the same HTML pastes as cells when the copy held no row ends, so it
  // replaces selected cells too. Only the fragment carries whole rows into a table at a caret.
  const projectedRows = rows === 'cells' || rows === 'row-cells' ? 'cells' : undefined;
  if (!target.richLaneOpen) return plain();
  if (embedded) {
    const result = target.pasteFragment(embedded.bytes, embedded.lastMarkCovered, rows, true);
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
    if (result === 'refused') return 'none';
    if (result) return 'external-html';
  }

  return plain();
}
