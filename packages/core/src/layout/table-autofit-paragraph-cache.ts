import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { autofitReuseScope } from './autofit-context-reuse.ts';
import { cellStyleKey } from './autofit-value-token.ts';
import { matchingPlainParagraph } from './paragraph-repeat.ts';
import type { RevisionDisplayMode } from './revision-projection.ts';
import { storyMeasurement } from './story-measurer.ts';
import type { SemanticTableCell } from './semantic-table.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import type { AutofitView, ContentWidths, TableAutofitContext } from './table-autofit-widths.ts';

export interface MinimumInputs {
  readonly context: TableAutofitContext;
  readonly view: AutofitView;
  readonly tableCellStyle: SemanticTableCell['styleFormatting'] | undefined;
}

/** What a cached minimum was measured under: view identities and string tokens only. */
interface MinimumKey {
  readonly styleCascade: StyleCascadeTable | undefined;
  readonly displayMode: RevisionDisplayMode;
  readonly authorFilter: string;
  readonly cellStyle: string;
  /** Shared by every paragraph of a pass, so it usually compares by pointer. */
  readonly passToken: string;
  readonly paragraphToken: string;
}

type MinimumsByMeasurer = WeakMap<
  ReturnType<typeof storyMeasurement>,
  WeakMap<
    OoxmlElement,
    { readonly key: MinimumKey; readonly widths: ParagraphWidths; scope?: object; plain?: boolean }
  >
>;

/**
 * The last minimum per measurer and paragraph node, so an edit re-measures only the paragraphs
 * it changed. The measurer and the paragraph are weak keys. An entry keeps its style cascade,
 * tokens, widths, and scope until it is replaced, but no field or drawing context and no
 * disposed export measurer.
 *
 * A view that hides w:ins or w:del (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.18 and
 * §17.13.5.14) also measures the all-markup reading of the same table in the same pass
 * (`AutofitView.markupStructure`). Each reading has its own entry. With one shared entry they
 * replaced each other, and an edit that rebuilt the cells measured the unchanged ones again.
 */
const markupMinimums: MinimumsByMeasurer = new WeakMap();
/** The same for the reading that hides revisions. An editor shows one such view at a time. */
const hiddenRevisionMinimums: MinimumsByMeasurer = new WeakMap();

/** {@link ContentWidths} with the minimum a column that has to widen keeps. */
export interface ParagraphWidths extends ContentWidths {
  /**
   * The minimum once the column has to widen anyway: the first word after spaces that open the
   * paragraph keeps its first-line indent, so it stays on the first line. `min` lets that word
   * start the next line, which decides whether the column widens at all.
   */
  readonly minWidened: number;
  /** Applies only if another block follows this empty paragraph in the cell. */
  readonly markWidth?: number;
}

function minimumKey(paragraph: OoxmlElement, inputs: MinimumInputs): MinimumKey | null {
  const { context, view } = inputs;
  // Both tokens or no cache: a paragraph token alone cannot see the pass inputs change.
  if (!context.paragraphToken || context.passToken === undefined) return null;
  return {
    styleCascade: view.styleCascade,
    displayMode: view.displayMode,
    authorFilter: view.authorFilter?.cacheKey ?? '',
    cellStyle: cellStyleKey(inputs.tableCellStyle),
    passToken: context.passToken,
    paragraphToken: context.paragraphToken(paragraph),
  };
}

function sameKey(a: MinimumKey, b: MinimumKey): boolean {
  return (
    a.styleCascade === b.styleCascade &&
    a.displayMode === b.displayMode &&
    a.authorFilter === b.authorFilter &&
    a.cellStyle === b.cellStyle &&
    a.passToken === b.passToken &&
    a.paragraphToken === b.paragraphToken
  );
}

// Across w:tc elements (CT_Tc, ECMA-376 Part 1 §17.4.65), AutoFit
// (w:tblLayout, CT_TblLayoutType, §17.4.52; ST_TblLayoutType, §17.18.87)
// needs the widths alone. Other properties and addresses stay on their own cells.
export function cachedParagraphWidths(
  paragraph: OoxmlElement,
  inputs: MinimumInputs,
  measure: (paragraph: OoxmlElement, inputs: MinimumInputs) => ParagraphWidths
): ParagraphWidths {
  const { context, view } = inputs;
  const measurement = storyMeasurement(context.measurer);
  const scope = autofitReuseScope(context);
  const minimums = view.displayMode === 'all-markup' ? markupMinimums : hiddenRevisionMinimums;
  let byParagraph = minimums.get(measurement);
  if (!byParagraph) minimums.set(measurement, (byParagraph = new WeakMap()));
  const cached = byParagraph.get(paragraph);
  if (
    scope &&
    cached?.scope === scope &&
    cached.key.styleCascade === view.styleCascade &&
    cached.key.displayMode === view.displayMode &&
    cached.key.authorFilter === (view.authorFilter?.cacheKey ?? '') &&
    cached.key.cellStyle === cellStyleKey(inputs.tableCellStyle) &&
    // A scope can outlive a change to the list of an unchanged paragraph
    // (w:numPr, CT_NumPr, §17.3.1.19). The context keeps each token it builds.
    cached.key.paragraphToken === context.paragraphToken?.(paragraph)
  )
    return cached.widths;
  const key = minimumKey(paragraph, inputs);
  if (key && cached && sameKey(cached.key, key)) {
    cached.scope = scope;
    return cached.widths;
  }
  // Use the measurer's weak paragraph index across sections. The section
  // scope alone cannot prove agreement for different source paragraphs.
  const plain =
    !!scope &&
    !context.listItems?.has(paragraph.id) &&
    !context.fields?.fieldCodeRanges?.has(paragraph.id) &&
    !context.fields?.tocLinkStyleRanges?.has(paragraph.id);
  if (key && plain) {
    const other = matchingPlainParagraph(byParagraph, paragraph);
    const previous = other && byParagraph.get(other);
    if (previous?.plain && sameKey(previous.key, key)) {
      byParagraph.set(paragraph, { key, widths: previous.widths, scope, plain });
      return previous.widths;
    }
  }
  const widths = measure(paragraph, inputs);
  if (key) byParagraph.set(paragraph, { key, widths, scope, plain });
  return widths;
}
