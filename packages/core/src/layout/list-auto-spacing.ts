import type { OoxmlElement, OoxmlProperty } from '@docx-editor.dev/core/store';
import { collapsingSpaceAfter } from './adjacent-paragraph-spacing.ts';
import {
  blockOrEdge,
  flowNeighbourStyle,
  type SectionEdges,
} from './contextual-paragraph-spacing.ts';
import { paragraphSpacing, type ParagraphSpacing } from './paragraph-style.ts';
import { resolveParagraphLayoutInputs, type StyleCascadeTable } from './style-cascade.ts';
import { styleSeparatorMembersOf } from './style-separator-group.ts';
import { extendedFlowKey } from './flow-key-intern.ts';

type SpacingBlock =
  | {
      readonly kind: 'paragraph';
      readonly props: readonly OoxmlProperty[];
      readonly spacing: ParagraphSpacing;
      /** The prepared spacing before this resolver changed it; reused entries keep it. */
      readonly rawSpacing?: ParagraphSpacing;
      readonly contextualSpacing: boolean;
      readonly styleId: string | null;
      readonly listItem?: { readonly numId: string };
      readonly paragraph?: OoxmlElement;
    }
  | { readonly kind: 'table' };

/**
 * Automatic spacing is suppressed inside a list, but its outer margins remain.
 *
 * Contextual spacing compares against the neighbour `flowNeighbourStyle` names, so a
 * paragraph a hidden mark removed from the flow still counts; `styles` resolves its style.
 * `edges` gives the neighbours outside the section (`section-edge-neighbours.ts`). They have
 * no list item, so a list never continues across a section edge.
 */
export function resolveListAutoSpacing<T extends SpacingBlock>(
  blocks: readonly T[],
  lineUnitPt = 12,
  styles?: StyleCascadeTable,
  reuseResolved = true,
  edges?: SectionEdges
): T[] {
  let replaced: number[] | undefined;
  const resolved = blocks.map((input, index) => {
    if (input.kind !== 'paragraph') return input;
    const above = blockOrEdge(blocks, index - 1, edges);
    const below = blockOrEdge(blocks, index + 1, edges);
    // Only list and contextual paragraphs, and those below one, read their neighbors.
    if (!readsNeighbors(blocks, index, edges))
      return resolveBlockSpacing(blocks, index, lineUnitPt, styles, edges);
    const memo = resolvedSpacing.get(input);
    let result: T;
    if (
      memo &&
      refersTo(memo.above, above) &&
      refersTo(memo.below, below) &&
      memo.lineUnitPt === lineUnitPt &&
      memo.styles === styles
    ) {
      result = memo.result as T;
    } else {
      result = resolveBlockSpacing(blocks, index, lineUnitPt, styles, edges);
      resolvedSpacing.set(input, {
        above: neighborRef(memo?.above, above),
        below: neighborRef(memo?.below, below),
        lineUnitPt,
        styles,
        result,
      });
    }
    if (reuseResolved && result !== input) (replaced ??= []).push(index);
    return result;
  });
  // Only a single column without a frame probe keeps the results as prepared entries.
  // Multiple columns (w:cols, CT_Columns, ECMA-376 Part 1 §17.6.4) start from
  // the raw entries. Preserve the raw neighbor identities for that case.
  // When the next pass starts with these results, key each replaced entry,
  // and the neighbors that now see it, by the identities that pass reads.
  if (replaced) {
    for (const index of replaced) {
      for (let at = Math.max(0, index - 1); at <= index + 1 && at < resolved.length; at++) {
        const entry = resolved[at]!;
        if (entry.kind !== 'paragraph' || !readsNeighbors(resolved, at, edges)) continue;
        const memo = resolvedSpacing.get(entry);
        resolvedSpacing.set(entry, {
          above: neighborRef(memo?.above, blockOrEdge(resolved, at - 1, edges)),
          below: neighborRef(memo?.below, blockOrEdge(resolved, at + 1, edges)),
          lineUnitPt,
          styles,
          result: resolved[at]!,
        });
      }
    }
  }
  return resolved;
}

/** A list or contextual paragraph, or one below a contextual paragraph, reads its neighbors. */
function readsNeighbors(
  blocks: readonly SpacingBlock[],
  index: number,
  edges: SectionEdges | undefined
): boolean {
  const block = blocks[index];
  return (
    block?.kind === 'paragraph' &&
    (!!block.listItem || block.contextualSpacing || underContextual(blocks, index, edges))
  );
}

/** Whether the block above can drop its space after by its own contextual spacing. */
function underContextual(
  blocks: readonly SpacingBlock[],
  index: number,
  edges: SectionEdges | undefined
): boolean {
  const above = blockOrEdge(blocks, index - 1, edges);
  if (above?.kind === 'edge') return above.contextualAfter > 0;
  return above?.kind === 'paragraph' && above.contextualSpacing;
}

/**
 * The last answer for a prepared paragraph. The answer is a pure function of the paragraph,
 * its two neighbors, the line unit, and the style table. No block above means the paragraph
 * opens the story, and a section edge above means it opens a later section. A reused prepass
 * entry keeps its identity, so a typing pass skips the w:spacing (CT_Spacing, ECMA-376 Part 1
 * §17.3.1.33) reads for every list paragraph that the edit did not touch.
 *
 * A result is also a key: resolving it again with its resolved neighbors gives the same
 * spacing, because the neighbors keep their kind, style, list item, contextual spacing,
 * and raw spacing. So the first edit after opening hits too.
 *
 * The neighbors are weak. An entry outlives its pass while its key stays alive, and a strong
 * neighbor would keep earlier versions of edited paragraphs, and their own entries, alive:
 * memory then grew with every key. A collected neighbor is never the current one, so its
 * entry misses.
 */
const resolvedSpacing = new WeakMap<
  object,
  {
    readonly above: WeakRef<object> | undefined;
    readonly below: WeakRef<object> | undefined;
    readonly lineUnitPt: number;
    readonly styles: StyleCascadeTable | undefined;
    readonly result: object;
  }
>();

/** True when `ref` holds `block`, or both are absent: the paragraph opens or closes the story. */
function refersTo(ref: WeakRef<object> | undefined, block: object | undefined): boolean {
  // A collected target derefs to undefined. That must not match "no neighbor".
  return ref === undefined ? block === undefined : block !== undefined && ref.deref() === block;
}

/** A weak reference to `block`; keeps `previous` when it already holds it. */
function neighborRef(
  previous: WeakRef<object> | undefined,
  block: object | undefined
): WeakRef<object> | undefined {
  if (block === undefined) return undefined;
  return previous?.deref() === block ? previous : new WeakRef(block);
}

function resolveBlockSpacing<T extends SpacingBlock>(
  blocks: readonly T[],
  index: number,
  lineUnitPt: number,
  styles: StyleCascadeTable | undefined,
  edges: SectionEdges | undefined
): T {
  const input = blocks[index]!;
  const block = autoSpacingOf(blocks, index, lineUnitPt, styles, edges);
  if (block.kind !== 'paragraph' || input.kind !== 'paragraph') return block;
  // ECMA-376 Part 1 §17.3.1.9 w:contextualSpacing (CT_OnOff) suppresses
  // the preceding w:spacing (CT_Spacing, §17.3.1.33) for the same style.
  // With additive gaps under w:doNotUseHTMLParagraphAutoSpacing (CT_OnOff,
  // Part 4 §14.8.3.15), its removal leaves the next gap intact.
  const removed = collapsingSpaceAfter(contextualAfterAbove(blocks, index, styles, edges), styles);
  // A list or contextual paragraph was resolved again above; any other keeps its raw value.
  const resolvedAbove = block !== input || !!input.listItem || input.contextualSpacing;
  const own = resolvedAbove ? block.spacing.before : (input.rawSpacing ?? input.spacing).before;
  const before = Math.max(0, own - removed);
  if (before === block.spacing.before) return block;
  return {
    ...block,
    spacing: { before, after: block.spacing.after },
    rawSpacing: input.rawSpacing ?? input.spacing,
  };
}

/** List and contextual suppression of automatic spacing, before the removal from above. */
function autoSpacingOf<T extends SpacingBlock>(
  blocks: readonly T[],
  index: number,
  lineUnitPt: number,
  styles: StyleCascadeTable | undefined,
  edges: SectionEdges | undefined
): T {
  const block = blocks[index]!;
  if (block.kind !== 'paragraph' || (!block.listItem && !block.contextualSpacing)) return block;
  const sameStyle = (side: -1 | 1): boolean => {
    const adjacent = blockOrEdge(blocks, index + side, edges);
    const style = block.paragraph
      ? flowNeighbourStyle(block.paragraph, side, adjacent, styles)
      : adjacent?.kind === 'paragraph'
        ? adjacent.styleId
        : adjacent?.kind === 'edge'
          ? adjacent.style
          : undefined;
    return style !== undefined && style === block.styleId;
  };
  const suppressesAuto = (side: -1 | 1): boolean => {
    const neighbor = blocks[index + side];
    const previousEndsUnnumbered =
      side < 0 &&
      neighbor?.kind === 'paragraph' &&
      neighbor.paragraph !== undefined &&
      styleSeparatorMembersOf(neighbor.paragraph) !== undefined;
    const sameList =
      !previousEndsUnnumbered &&
      neighbor?.kind === 'paragraph' &&
      block.listItem !== undefined &&
      neighbor.listItem?.numId === block.listItem.numId;
    return sameList || (block.contextualSpacing && sameStyle(side));
  };
  // Recompute both answers from properties: a reused prepass entry may have been the
  // last item before Enter, or an interior item before the next paragraph was deleted.
  // Include contextual suppression here so keep-with-next prices the same margins
  // as placement, including explicit spacing on unnamed paragraphs.
  const fixedAutoSpacing = styles?.fixedParagraphSpacing === true;
  const lastMember = block.paragraph
    ? styleSeparatorMembersOf(block.paragraph)?.at(-1)?.paragraph
    : undefined;
  const afterProps = lastMember
    ? resolveParagraphLayoutInputs(
        lastMember,
        1000,
        styles,
        undefined,
        undefined,
        false,
        lineUnitPt
      ).props
    : block.props;
  const outer = paragraphSpacing(block.props, { lineUnitPt, fixedAutoSpacing });
  const inner = paragraphSpacing(block.props, {
    inList: block.listItem !== undefined,
    lineUnitPt,
    fixedAutoSpacing,
  });
  // Layout also suppresses automatic before-spacing at the start of a story/section.
  let before = (block.listItem && index === 0) || suppressesAuto(-1) ? inner.before : outer.before;
  let after = lastMember
    ? paragraphSpacing(afterProps, { lineUnitPt, fixedAutoSpacing }).after
    : suppressesAuto(1)
      ? inner.after
      : outer.after;
  if (block.contextualSpacing) {
    if (sameStyle(-1)) before = 0;
    if (sameStyle(1)) after = 0;
  }
  if (before === block.spacing.before && after === block.spacing.after) return block;
  return { ...block, spacing: { before, after }, rawSpacing: block.rawSpacing ?? block.spacing };
}

/** The space after that the block above drops by its own contextual spacing, or 0. */
function contextualAfterAbove(
  blocks: readonly SpacingBlock[],
  index: number,
  styles: StyleCascadeTable | undefined,
  edges: SectionEdges | undefined
): number {
  const above = blockOrEdge(blocks, index - 1, edges);
  const block = blocks[index];
  if (above?.kind === 'edge') return above.contextualAfter;
  if (above?.kind !== 'paragraph' || !above.contextualSpacing || block?.kind !== 'paragraph') {
    return 0;
  }
  const style = above.paragraph
    ? flowNeighbourStyle(above.paragraph, 1, block, styles)
    : block.styleId;
  return style !== undefined && style === above.styleId
    ? (above.rawSpacing ?? above.spacing).after
    : 0;
}

/**
 * Neighbor changes must invalidate placement before keep-next folds consume the keys.
 *
 * A paragraph under a contextual-spacing paragraph also folds its spacing: its space before
 * depends on the space after above, see {@link resolveListAutoSpacing}.
 */
export function listAutoSpacingFlowKeys(
  keys: string[],
  blocks: readonly SpacingBlock[],
  edges?: SectionEdges
): string[] {
  let flow = keys;
  blocks.forEach((block, index) => {
    if (block.kind !== 'paragraph') return;
    if (block.listItem === undefined && !underContextual(blocks, index, edges)) return;
    if (flow === keys) flow = [...keys];
    flow[index] = extendedFlowKey(
      flow[index]!,
      '~ls~',
      `${block.spacing.before},${block.spacing.after}`
    );
  });
  return flow;
}
