// The format ops an insert carries in its own transaction, so the two are one undo step.
//
// Two sources, never both: a format armed at a collapsed caret (Bold pressed with nothing
// selected), and, for text that REPLACES a range, the first replaced character's run
// properties (`surface-replacement-format.ts`). An armed format exists only at a collapsed
// caret, so it wins whenever it is there.

import type { SemanticPosition, SemanticSelection } from '@docx-editor.dev/core/layout';
import type {
  FormattingDisplayMode,
  FormattingRevisionAuthorFilter,
  OoxmlPart,
  TreeDocOp,
} from '@docx-editor.dev/core/store';
import { mergedRunWrite } from '../store/store/direct-properties.ts';
import type { ArmedFormat } from './caret-format-state.ts';
import { authoredRunPropertiesAt } from './surface-formatting.ts';
import { replacementFormatOps } from './surface-replacement-format.ts';

type Range = { readonly start: number; readonly end: number };

export interface PendingFormatOpsDeps {
  /** The armed format, when the caret that armed it is still where it was. */
  armedAtCaret(): ArmedFormat | null;
  /** Where the armed format was armed, when one is. */
  armedPosition(): SemanticPosition | undefined;
  selection(): SemanticSelection;
  /** The selection in document order. */
  orderedRange(): { readonly from: SemanticPosition; readonly to: SemanticPosition };
  textOf(paragraphId: string): string;
  partOf(paragraphId: string): OoxmlPart;
  view(): {
    readonly displayMode: FormattingDisplayMode;
    readonly authorFilter?: FormattingRevisionAuthorFilter;
  };
  /** The ops as the store will receive them: with the suggesting author when one is set. */
  tracked(ops: readonly TreeDocOp[]): TreeDocOp[];
  /** Where a replacement of `[from, to)` lands, past struck text. */
  replacementOffset(from: SemanticPosition, to: SemanticPosition): number;
  /** Where an insert at `position` lands, past hidden paragraph marks. */
  insertPoint(position: SemanticPosition): SemanticPosition;
  complexScriptAtCaret(paragraphId: string, offset: number): boolean;
}

export type ConsumePendingFormatOps = (
  paragraphId: string,
  offset: number,
  length: number,
  /** The range the insert REPLACES, when the caller's insert stands in for one. */
  replacing?: Range,
  /** The edit the format rides on, deletion then insertion, when it replaces a range. */
  planned?: readonly TreeDocOp[]
) => TreeDocOp[];

export function createPendingFormatOps(deps: PendingFormatOpsDeps): ConsumePendingFormatOps {
  /** The range a replacing insert removes, or null when it removes none. */
  function replacedRange(
    paragraphId: string,
    replacing: Range | undefined
  ): { readonly from: SemanticPosition; readonly to: SemanticPosition } | null {
    if (replacing) {
      return replacing.end > replacing.start
        ? {
            from: { paragraphId, offset: replacing.start },
            to: { paragraphId, offset: replacing.end },
          }
        : null;
    }
    const { anchor, head } = deps.selection();
    if (anchor.paragraphId === head.paragraphId && anchor.offset === head.offset) return null;
    return deps.orderedRange();
  }

  return (paragraphId, offset, length, replacing, planned) => {
    const armedNow = deps.armedAtCaret();
    // Text that replaces a range takes the first replaced character's run properties.
    const range = planned && !armedNow ? replacedRange(paragraphId, replacing) : null;
    if (range && planned) {
      const view = deps.view();
      return replacementFormatOps({
        part: deps.partOf(range.from.paragraphId),
        from: range.from,
        to: range.to,
        ops: deps.tracked(planned),
        landing: { paragraphId, offset },
        length,
        displayMode: view.displayMode,
        authorFilter: view.authorFilter,
      });
    }
    const selection = deps.selection();
    // A saved empty paragraph carries its typing face on the mark. It has no run
    // for the insertion operation to extend, so copy that face onto the first text.
    const armed =
      armedNow ??
      (deps.textOf(selection.head.paragraphId).length === 0
        ? {
            base: [],
            properties: authoredRunPropertiesAt(
              deps.partOf(selection.head.paragraphId),
              selection.head.paragraphId,
              selection.head.offset,
              deps.view().displayMode,
              deps.view().authorFilter
            ),
          }
        : null);
    if (!armed || length === 0 || (armed.properties.length === 0 && armed.base.length === 0))
      return [];
    // The insert this format rides RELOCATES past a deletion the caret rests in — the rule
    // `rangeDeletionPlan` applies through `positionPastDeletion`. The armed anchor must
    // follow the same relocation, or the two positions disagree by construction and the
    // armed ops silently vanish: bold armed inside a `w:del`, then a character typed there,
    // landed correctly and unbold. Identity everywhere else, so the exact-position check
    // still guards a consumer that aims somewhere the caret never was.
    //
    // A REPLACEMENT relocates further: `replacementOffset` also subtracts this author's own
    // retracted insertion, so an anchor sitting anywhere in the replaced range must map
    // through the SAME rule the caller's landing came from. The IME readback composes over
    // the caret's own pending text — the anchor sat at the range end, the landing did not,
    // and the armed format silently dropped on every composed replacement.
    const anchor = deps.armedPosition() ?? selection.head;
    const at =
      replacing &&
      anchor.paragraphId === paragraphId &&
      anchor.offset >= replacing.start &&
      anchor.offset <= replacing.end
        ? {
            paragraphId,
            offset: deps.replacementOffset(
              { paragraphId, offset: replacing.start },
              { paragraphId, offset: replacing.end }
            ),
          }
        : deps.insertPoint(anchor);
    if (at.paragraphId !== paragraphId || at.offset !== offset) return [];
    return [
      armedTypingOp(
        armed,
        paragraphId,
        offset,
        length,
        deps.complexScriptAtCaret(paragraphId, offset)
      ),
    ];
  };
}

// The preview and the committed insert must merge the same w:rPr
// (CT_RPr, ECMA-376 Part 1 §17.3.2.28) over the captured run properties.
export function armedTypingOp(
  armed: ArmedFormat,
  paragraphId: string,
  offset: number,
  length: number,
  complexScript: boolean
): TreeDocOp {
  return {
    op: 'setRunProperties',
    paragraphId,
    start: offset,
    end: offset + length,
    // Merged per attribute for the multi-setting properties, exactly as the selection
    // path does: a font armed at a caret and then typed must keep the run's other font
    // slots, or the two halves of one feature disagree.
    properties: mergedRunWrite(armed.base, armed.properties, complexScript),
  };
}
