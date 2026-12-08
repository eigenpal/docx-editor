// `w:between` border grouping for paragraphs inside a `w:tc` (ECMA-376 §17.3.1.24).
//
// Layout treats consecutive paragraphs whose border settings are IDENTICAL as ONE bordered
// block: the top rule draws above the first, the bottom rule below the last, and every
// interior boundary carries `w:between` or nothing. Applying a box to three selected
// paragraphs draws one box, not three. Body flow does this from a prepared array that already
// holds every block's resolved borders; cell flow places one paragraph at a time, so it needs
// a way to ask a NEIGHBOUR for the same identity without paying the neighbour's cascade twice.
//
// That is what this module is. The key is memoized per paragraph node, and the cache is a
// `WeakMap` on the node itself: an edit replaces the node, which retires the entry with it.
// `placeCellParagraph` seeds the entry from the cascade it already ran, so an UNBORDERED
// paragraph — nearly every paragraph in a document — costs one map write and no extra work,
// and only a paragraph that actually carries `w:pBdr` or `w:shd` ever makes a neighbour
// resolve. The fill key rides the same memo: shading runs through the spacing between two
// paragraphs that paint the same fill (§17.3.1.31).

import type { OoxmlElement, OoxmlProperty } from '@docx-editor.dev/core/store';
import { paragraphBoxOutdent } from './paragraph-indent.ts';
import { paragraphIsRtl } from './rtl-paragraph.ts';
import { paragraphBordersFingerprint, type ParagraphBorders } from './paragraph-style.ts';
import {
  resolveParagraphLayoutInputs,
  type StyleCascadeTable,
  type TableCellStyleFormatting,
} from './style-cascade.ts';
import type { ResolvedListItem } from './list-resolve.ts';
import type { PreparedBlock } from './section-prepass-types.ts';

/** Everything that can change what a paragraph's borders and indent resolve to. */
export interface CellBorderGroupContext {
  readonly styleCascade: StyleCascadeTable | undefined;
  readonly tableCellStyle: TableCellStyleFormatting | undefined;
  readonly listItems: ReadonlyMap<string, ResolvedListItem> | undefined;
}

interface CellBorderGroupMemo {
  readonly styleCascade: StyleCascadeTable | undefined;
  readonly tableCellStyle: TableCellStyleFormatting | undefined;
  readonly listItem: ResolvedListItem | undefined;
  readonly keys: CellGroupKeys;
}

/** A cell paragraph's border group key and fill group key. */
export interface CellGroupKeys {
  readonly border: string;
  readonly fill: string;
}

const memos = new WeakMap<OoxmlElement, CellBorderGroupMemo>();

/**
 * The group identity of one paragraph: its border set plus its own box INSETS, measured to
 * the box edges (see `paragraphBoxOutdent`).
 *
 * ONE definition for both flows. Body flow and cell flow have to spell this key identically
 * or the same authored callout groups in a `w:tc` and not in the body, which is the drift
 * this module exists to prevent; a second hand-inlined copy of the string would be exactly
 * that drift waiting to happen.
 *
 * The insets and not `available`: `available` folds in the content width, and the same
 * authored paragraph in two columns of different width would then never group with itself.
 *
 * EVERY FIELD IN THIS KEY MUST BE WIDTH-INDEPENDENT. `cellBorderGroupKey` resolves a
 * NEIGHBOUR at a content width of 1 while `placeCellParagraph` seeds the memo at the real
 * cell width, so a width-dependent field would make grouping asymmetric — A would group with
 * B while B did not group with A, and which of the two ran first would decide what was
 * painted. `borders`, `w:ind` and `w:bidi` are all width-independent today.
 *
 * Empty string means "no borders", which groups with nothing.
 */
export function paragraphBorderGroupKey(inputs: {
  readonly borders: ParagraphBorders;
  readonly indent: {
    readonly left: number;
    readonly right: number;
    readonly hanging: number;
    readonly firstLine: number;
  };
  readonly props: readonly OoxmlProperty[];
}): string {
  const token = paragraphBordersFingerprint(inputs.borders);
  if (token === '') return '';
  // The box edges, not the text indents: a hanging paragraph whose first line starts at the
  // margin shares a box with a flush one, and two paragraphs with equal `w:left` whose first
  // lines start apart do not.
  return `${token}@${paragraphBoxInsetsKey(inputs.indent, inputs.props)}`;
}

/**
 * The box insets of a paragraph (its edges, measured past a hanging first line), in whole
 * twips. Indents are authored in twips, so rounding back to them is exact. Comparing the
 * point values instead split `left="113"` from `left="473" hanging="360"`: 23.65 − 18 is
 * 5.649999… in floating point, not 5.65, so two paragraphs with the same box never grouped.
 */
function paragraphBoxInsetsKey(
  indent: {
    readonly left: number;
    readonly right: number;
    readonly hanging: number;
    readonly firstLine: number;
  },
  props: readonly OoxmlProperty[]
): string {
  const outdent = paragraphBoxOutdent(indent, paragraphIsRtl(props));
  const twips = (points: number): number => Math.round(points * 20);
  return `${twips(indent.left - outdent.left)},${twips(indent.right - outdent.right)}`;
}

/**
 * The fill identity of one paragraph: its shading (`w:shd`, §17.3.1.31), its border set, and
 * its box insets. Two adjacent paragraphs with EQUAL keys paint one continuous fill, through
 * the space after the first and the space before the second. A paragraph that carries no
 * fill answers the empty string, which matches nothing.
 */
export function paragraphFillGroupKey(inputs: {
  readonly shading: string | undefined;
  readonly borders: ParagraphBorders;
  readonly indent: {
    readonly left: number;
    readonly right: number;
    readonly hanging: number;
    readonly firstLine: number;
  };
  readonly props: readonly OoxmlProperty[];
}): string {
  if (inputs.shading === undefined) return '';
  const borders = paragraphBordersFingerprint(inputs.borders);
  return `${inputs.shading}|${borders}@${paragraphBoxInsetsKey(inputs.indent, inputs.props)}`;
}

/**
 * Whether the fill of `before` runs on into `after`, through the spacing between them.
 *
 * Both paragraphs paint the same fill (`paragraphFillGroupKey`). A bordered pair must also be
 * in one border group (`bordersJoin`): a paragraph that leaves the group opens its own box,
 * and its fill starts at its own top rule. A positioned frame never shares a fill.
 */
export function fillGroupJoins(
  before: PreparedBlock | undefined,
  after: PreparedBlock | undefined,
  bordersJoin: boolean
): boolean {
  if (before?.kind !== 'paragraph' || after?.kind !== 'paragraph') return false;
  if (before.fillGroupKey === '' || before.fillGroupKey !== after.fillGroupKey) return false;
  return before.borderGroupKey === '' ? !before.frame && !after.frame : bordersJoin;
}

/** Record the keys a caller already resolved, so a neighbour lookup is a map read. */
export function rememberCellBorderGroupKey(
  paragraph: OoxmlElement,
  context: CellBorderGroupContext,
  keys: CellGroupKeys
): void {
  memos.set(paragraph, {
    styleCascade: context.styleCascade,
    tableCellStyle: context.tableCellStyle,
    listItem: context.listItems?.get(paragraph.id),
    keys,
  });
}

/** Both group keys of resolved layout inputs. */
export function cellGroupKeys(inputs: Parameters<typeof paragraphFillGroupKey>[0]): CellGroupKeys {
  return { border: paragraphBorderGroupKey(inputs), fill: paragraphFillGroupKey(inputs) };
}

/**
 * The group keys of a cell paragraph, resolving its cascade only on a memo miss.
 *
 * Asked with a content width of 1: the keys read the resolved borders, shading and `w:ind`
 * left/right, and none of them depends on the width the paragraph is laid out at.
 */
function cellParagraphGroupKeys(
  paragraph: OoxmlElement,
  context: CellBorderGroupContext
): CellGroupKeys {
  const listItem = context.listItems?.get(paragraph.id);
  const cached = memos.get(paragraph);
  if (
    cached &&
    cached.styleCascade === context.styleCascade &&
    cached.tableCellStyle === context.tableCellStyle &&
    cached.listItem === listItem
  ) {
    return cached.keys;
  }
  const keys = cellGroupKeys(
    resolveParagraphLayoutInputs(
      paragraph,
      1,
      context.styleCascade,
      listItem,
      context.tableCellStyle,
      true
    )
  );
  rememberCellBorderGroupKey(paragraph, context, keys);
  return keys;
}

/** The border group identity of a cell paragraph (`paragraphBorderGroupKey`). */
export function cellBorderGroupKey(
  paragraph: OoxmlElement,
  context: CellBorderGroupContext
): string {
  return cellParagraphGroupKeys(paragraph, context).border;
}

/** The neighbour's keys, or empty keys when there is no paragraph on that side. */
function neighbourGroupKeys(
  block: OoxmlElement | undefined,
  context: CellBorderGroupContext
): CellGroupKeys {
  return block && block.kind === 'paragraph'
    ? cellParagraphGroupKeys(block, context)
    : { border: '', fill: '' };
}

/**
 * Reuse the current paragraph's resolution when checking its cell neighbours: whether the
 * border group (`w:between`) and the fill (`w:shd`) run on above and below. The rules are the
 * body flow's (`fillGroupJoins`). A neighbour resolves only when this paragraph has borders
 * or shading, which most cell paragraphs do not.
 */
export function cellBorderContinuation(
  paragraph: OoxmlElement,
  keys: CellGroupKeys,
  context: CellBorderGroupContext,
  neighbours?: {
    readonly previous: OoxmlElement | undefined;
    readonly next: OoxmlElement | undefined;
  }
): {
  readonly continuesAbove: boolean;
  readonly continuesBelow: boolean;
  readonly fillContinuesAbove: boolean;
  readonly fillContinuesBelow: boolean;
} {
  rememberCellBorderGroupKey(paragraph, context, keys);
  const side = (block: OoxmlElement | undefined): readonly [boolean, boolean] => {
    if ((keys.border === '' && keys.fill === '') || !block) return [false, false];
    const other = neighbourGroupKeys(block, context);
    const borders = keys.border !== '' && other.border === keys.border;
    const fill = keys.fill !== '' && other.fill === keys.fill && (keys.border === '' || borders);
    return [borders, fill];
  };
  const [continuesAbove, fillContinuesAbove] = side(neighbours?.previous);
  const [continuesBelow, fillContinuesBelow] = side(neighbours?.next);
  return { continuesAbove, continuesBelow, fillContinuesAbove, fillContinuesBelow };
}
