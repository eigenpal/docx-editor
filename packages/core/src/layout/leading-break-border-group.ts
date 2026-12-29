// Border groups around a paragraph that opens with a page break.
//
// Paragraphs in one border group draw one box (`paragraphBorderGroupKey`). A paragraph whose
// text follows a leading page break does not join the box above it: its text opens a box of
// its own on the next sheet, and the paragraph above closes its box with its bottom rule.
//
// The paragraph above closes before the paragraph below is broken into lines, so the group
// decision reads the display projection that those lines are broken from. It refuses every
// paragraph that placement refuses (`opensWithPageBreak`): an anchored drawing, nothing
// visible after the break, a text frame on either side. A table anchors at the next regular
// paragraph, so a paragraph after a regular paragraph never anchors one.

import type { OoxmlElement, OoxmlParagraphNode } from '@docx-editor.dev/core/store';
import { PAGE_BREAK_CHAR } from '@docx-editor.dev/core/store';
import { paragraphModelTextOf } from '../store/store/paragraph-model-text.ts';
import { anchoredDrawingAtomsInParagraph } from './drawing-atom-walk.ts';
import type { BodyPageFieldContext } from './field-page-furniture.ts';
import { piecesOfParagraphForDisplay } from './field-projection-walk.ts';
import type { SemanticLayoutOptions } from './semantic-layout-options.ts';
import type { RefFieldContext } from './field-ref.ts';
import type { PreparedBlock } from './section-prepass-types.ts';
import { cascadeRunProperties } from './style-cascade.ts';
import { DEFAULT_REVISION_DISPLAY_MODE } from './revision-projection.ts';
import { extendedFlowKey } from './flow-key-intern.ts';
import { groupBoundary, type GroupBoundary } from './paragraph-fragment-borders.ts';
import { paragraphBordersFingerprint } from './paragraph-style.ts';

type PreparedParagraph = Extract<PreparedBlock, { kind: 'paragraph' }>;

/** The layout inputs that decide what a paragraph displays. */
export type LeadingBreakView = Pick<
  SemanticLayoutOptions,
  | 'displayMode'
  | 'revisionAuthorFilter'
  | 'showFieldCodes'
  | 'fieldCodeRanges'
  | 'styleCascade'
  | 'inlineDrawingLayout'
  | 'noteMarks'
  | 'documentProperties'
> & { readonly refFields?: RefFieldContext };

const holdsBreak = new WeakMap<OoxmlElement, boolean>();

/** Whether the model text holds a page break at all: the cheap test before the projection. */
function modelHoldsPageBreak(paragraph: OoxmlElement): boolean {
  const known = holdsBreak.get(paragraph);
  if (known !== undefined) return known;
  const holds = paragraphModelTextOf(paragraph as OoxmlParagraphNode).includes(PAGE_BREAK_CHAR);
  holdsBreak.set(paragraph, holds);
  return holds;
}

const betweenToken = ({ borders }: PreparedParagraph): string =>
  borders.between ? paragraphBordersFingerprint({ between: borders.between }) : '';

/** Stands in for a column break so it counts as something after the opening break. */
const COLUMN_BREAK_MARK = '\u000e';

/** One layout pass's group rule. The answers are memoized for that pass only. */
export function createLeadingBreakGroups(
  view: LeadingBreakView,
  bodyPageFields: BodyPageFieldContext
) {
  const memo = new Map<OoxmlElement, boolean>();
  const displayOpensWithBreak = (block: PreparedParagraph): boolean => {
    const { styleCascade } = view;
    const pieces = piecesOfParagraphForDisplay({
      paragraph: block.paragraph,
      inheritedRunProperties: block.inheritedRunProperties,
      cascadeRuns: styleCascade
        ? (inherited, direct) => cascadeRunProperties(inherited, direct, styleCascade)
        : undefined,
      noteMarks: view.noteMarks,
      displayMode: view.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE,
      inlineDrawingLayout: view.inlineDrawingLayout,
      themeFonts: styleCascade?.themeFonts,
      documentProperties: view.documentProperties,
      bodyPageFields,
      refFields: view.refFields,
      authorFilter: view.revisionAuthorFilter,
      showFieldCodes: view.showFieldCodes,
      fieldCodeRanges: view.fieldCodeRanges?.get(block.paragraph.id),
      // The leading-break test reads only break and text positions, never run styles.
      tocLinkStyleRanges: undefined,
    });
    // The same test `opensWithPageBreak` applies to the lines: the first line holds only the
    // break, and a later line holds text, a picture, or another page or column break.
    let text = '';
    for (const piece of pieces)
      text +=
        piece.inlineDrawing || piece.equation
          ? '\uFFFC'
          : piece.breakKind === 'column'
            ? COLUMN_BREAK_MARK
            : piece.text;
    // Only line breaks after the opening break leave it alone on its line. A line break
    // directly after it cancels the break (`page-break-before-line-break.ts`).
    const rest = text.slice(PAGE_BREAK_CHAR.length);
    // The split mark is itself content on the next sheet (w:splitPgBreakAndParaMark,
    // CT_OnOff, ECMA-376 Part 4 §14.8.3.38).
    if (text === PAGE_BREAK_CHAR) return styleCascade?.pageBreakMarkOnNextPage === true;
    return text.startsWith(PAGE_BREAK_CHAR) && !rest.startsWith('\n') && /[^\n]/.test(rest);
  };

  /** Whether a paragraph's display opens with a page break followed by content or a break. */
  const opensWithBreak = (block: PreparedParagraph): boolean => {
    if (block.frame || !modelHoldsPageBreak(block.paragraph)) return false;
    const known = memo.get(block.paragraph);
    if (known !== undefined) return known;
    const context = view.inlineDrawingLayout;
    const opens =
      !(context && anchoredDrawingAtomsInParagraph(block.paragraph, context).length > 0) &&
      displayOpensWithBreak(block);
    memo.set(block.paragraph, opens);
    return opens;
  };

  /** Whether `block` leaves the group it shares with `before` because it opens with a break. */
  const leaves = (before: PreparedBlock | undefined, block: PreparedBlock | undefined): boolean =>
    block?.kind === 'paragraph' &&
    block.borderGroupKey !== '' &&
    before?.kind === 'paragraph' &&
    before.borderGroupKey === block.borderGroupKey &&
    !before.frame &&
    opensWithBreak(block);

  return {
    /** The boundary `block` shares with the block before it; undefined when it opens a group. */
    boundary: (
      before: PreparedBlock | undefined,
      block: PreparedBlock | undefined
    ): GroupBoundary | undefined =>
      block?.kind === 'paragraph' &&
      block.borderGroupKey !== '' &&
      before?.kind === 'paragraph' &&
      before.borderGroupKey === block.borderGroupKey &&
      !leaves(before, block)
        ? groupBoundary(before.borders.between, block.borders.between)
        : undefined,
    /**
     * Whether placement may keep the leading break of `block`. A paragraph in a group takes
     * the rule only when it left the group, so the paragraph above and this one agree.
     */
    admits: (before: PreparedBlock | undefined, block: PreparedParagraph): boolean =>
      block.borderGroupKey === '' ||
      before?.kind !== 'paragraph' ||
      before.borderGroupKey !== block.borderGroupKey ||
      leaves(before, block),
    /**
     * Flow keys with the two facts about a group that its identity does not hold. The next
     * paragraph can leave the group by opening with a page break, which moves this paragraph's
     * closing rule. A neighbor's `w:between` can differ, and it sets the rule or the space on
     * the shared boundary (`groupBoundary`). Neither fact is in the paragraph's own key.
     */
    flowKeys: (keys: string[], prepared: readonly PreparedBlock[]): string[] => {
      let flow = keys;
      for (let index = 0; index + 1 < prepared.length; index += 1) {
        const block = prepared[index]!;
        const next = prepared[index + 1]!;
        if (leaves(block, next)) {
          if (flow === keys) flow = [...keys];
          flow[index] = extendedFlowKey(flow[index]!, '~lbg', '');
          continue;
        }
        if (block.kind !== 'paragraph' || next.kind !== 'paragraph') continue;
        if (block.borderGroupKey === '' || block.borderGroupKey !== next.borderGroupKey) continue;
        const above = betweenToken(block);
        const below = betweenToken(next);
        if (above === below) continue;
        if (flow === keys) flow = [...keys];
        flow[index] = extendedFlowKey(flow[index]!, '~bwn~', below);
        flow[index + 1] = extendedFlowKey(flow[index + 1]!, '~bwp~', above);
      }
      return flow;
    },
  };
}
