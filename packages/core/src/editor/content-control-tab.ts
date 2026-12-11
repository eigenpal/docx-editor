// Tab and Shift+Tab from inside a content control.
//
// From a control that is not rich text (plain text `w:text`, ECMA-376 Part 1, §17.5.2.44; date
// §17.5.2.7; combo box §17.5.2.5; drop-down list §17.5.2.15; check box), Tab moves to the next
// control in document order and Shift+Tab to the previous one, wrapping at either end. Locked
// and data-bound controls count too, and so does a table: Tab goes to the next control, not to
// the next cell. In a rich text control Tab types a tab character, as in body text.

import type { SemanticSelection } from '@docx-editor.dev/core/layout';
import type { ContentControlBoundaryRecord } from '../layout/semantic-records.ts';

/**
 * The control a Tab press leaves from. A selection of exactly one inline control's content is
 * that control: adjacent zero-width prompts (`w:showingPlcHdr`, §17.5.2.39) share their edges,
 * so the caret's owner alone can name a neighbour. A caret at the end of a typed value is in
 * that control, and a caret at the start of an empty prompt otherwise is in the prompt's
 * control. Otherwise the caret's owner (`atCaret`) decides.
 */
function tabOrigin(
  controls: readonly ContentControlBoundaryRecord[],
  selection: SemanticSelection,
  atCaret: () => ContentControlBoundaryRecord | null
): ContentControlBoundaryRecord | null {
  const { anchor, head } = selection;
  if (anchor.paragraphId === head.paragraphId) {
    const from = Math.min(anchor.offset, head.offset);
    const to = Math.max(anchor.offset, head.offset);
    const inline = controls.filter(
      (control) => control.level === 'inline' && control.range?.paragraphId === head.paragraphId
    );
    const exact = inline.find(
      (control) => from < to && control.range!.start === from && control.range!.end === to
    );
    if (exact) return exact;
    // A caret at the end of a typed value is in that control, even where the next control's
    // empty prompt starts: that is where typing leaves the caret.
    const value =
      from === to
        ? inline.find((control) => !control.placeholder && control.range!.end === from)
        : undefined;
    if (value) return value;
    const prompt =
      from === to
        ? inline.find((control) => control.placeholder && control.range!.start === from)
        : undefined;
    if (prompt) return prompt;
  }
  return atCaret();
}

/**
 * The control a Tab press goes to, or null when Tab keeps its ordinary meaning: the press
 * leaves from no control, or from a rich text one.
 *
 * @param controls - Every control of the story, in document order.
 */
export function controlTabTarget(
  controls: readonly ContentControlBoundaryRecord[],
  selection: SemanticSelection,
  atCaret: () => ContentControlBoundaryRecord | null,
  direction: 'next' | 'previous'
): ContentControlBoundaryRecord | null {
  const current = tabOrigin(controls, selection, atCaret);
  if (!current || current.controlType === 'richText') return null;
  const index = controls.findIndex((control) => control.id === current.id);
  if (index < 0) return null;
  const step = direction === 'next' ? 1 : -1;
  return controls[(index + step + controls.length) % controls.length] ?? null;
}
