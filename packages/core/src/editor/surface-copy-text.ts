import {
  bodyCopyText,
  markDeletedIn,
  fieldResultSpeller,
  REMOVED_COPY_UNIT,
  copiedText,
} from '../layout/field-copy-text.ts';
import { cellSelectionText, type CellSelection } from '../layout/semantic-cell-selection.ts';
import type { SemanticPosition } from '../layout/semantic-interaction.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { mayHaveRemovedMarks } from '../store/store/clipboard-deferral-policy.ts';
import { equationPlainText } from './surface-equations.ts';
import { selectedTextIn } from './surface-selection-ops.ts';
import {
  paragraphTextMarkingOptionalHyphens,
  withoutOptionalHyphens,
} from '../layout/optional-hyphen-copy-text.ts';

export function copyTextReader(layout: SemanticLayout, proposed: boolean) {
  // Plain text is the proposed text: deleted words and deleted paragraph marks stay out, as
  // the HTML flavour already leaves them out. The Original view shows the text before the
  // changes, so it copies what it shows.
  const baseText = copiedText(paragraphTextMarkingOptionalHyphens, !proposed);
  // An optional hyphen element is a hint for line breaking, not a character of the text, so
  // plain text leaves it out. A literal U+00AD in run text is text and stays. The HTML
  // flavour keeps both.
  const plainCopyText = (text: string): string =>
    withoutOptionalHyphens(text).replaceAll(REMOVED_COPY_UNIT, '');
  // Plain text spells each computed field with its painted result, not its one model unit.
  const fields = fieldResultSpeller(layout, baseText);
  return {
    cells: (rectangle: CellSelection) =>
      plainCopyText(cellSelectionText(layout, rectangle, fields.spelledText)),
    range(
      textPart: OoxmlPart,
      from: SemanticPosition,
      to: SemanticPosition,
      order: readonly string[],
      largeBody: boolean
    ) {
      // Plain text spells each equation in its linear form instead of U+FFFC.
      return plainCopyText(
        selectedTextIn(
          layout,
          from,
          to,
          order,
          (id, offset) => fields.resultAt(id, offset) ?? equationPlainText(textPart, id, offset),
          largeBody ? bodyCopyText(layout, fields.markedText, proposed) : fields.markedText,
          proposed && mayHaveRemovedMarks(textPart.root)
            ? (id) => markDeletedIn(textPart, id)
            : undefined
        )
      );
    },
  };
}
