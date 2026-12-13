import { sameOrderedChildren } from '../store/package/same-ordered-children.ts';
import { findParagraphProperties } from './style-definition-reader.ts';
import { styleSeparatorMembersOf } from './style-separator-group.ts';
import { ordinaryTableParagraph } from './table-ordinary-paragraph.ts';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import type { ResolvedListItem } from './list-resolve.ts';
import {
  resolveParagraphLayoutInputs,
  type ParagraphLayoutInputs,
  type StyleCascadeTable,
  type TableCellStyleFormatting,
} from './style-cascade.ts';
import {
  prepareParagraphBreakInputs,
  type ParagraphBreakDependencies,
} from './paragraph-break-request.ts';
import { rememberLayoutProperties } from './layout-cache.ts';

interface Memo {
  cascade: StyleCascadeTable | undefined;
  list: ResolvedListItem | undefined;
  cell: TableCellStyleFormatting | undefined;
  lineUnit: number | undefined;
  width: number;
  inputs: ParagraphLayoutInputs;
  prepared?: {
    interval: number | undefined;
    dependencies: ParagraphBreakDependencies;
    value: ReturnType<typeof prepareParagraphBreakInputs>;
  };
}
const memos = new WeakMap<OoxmlElement, Memo>();

// Adjacent w:tc (CT_Tc, ECMA-376 Part 1, 17.4.65) frequently contain the
// same w:pPr (CT_PPr, §17.3.1.26), even when the w:t values differ. A
// conditional w:tblStylePr (CT_TblStylePr, §17.7.6.6) can change the
// inherited properties, so the resolved cell style must match by identity.
// Keep only ordinary paragraphs. In particular, math, style separators,
// revision ids and lists introduce dependencies outside these properties.
interface RecentFormatting {
  readonly pPr: OoxmlElement | undefined;
  readonly memo: Memo;
}

const recentByCascade = new WeakMap<StyleCascadeTable, RecentFormatting[]>();

function matchingFormatting(
  paragraph: OoxmlElement,
  cascade: StyleCascadeTable,
  cell: TableCellStyleFormatting | undefined,
  lineUnit: number | undefined,
  width: number
): Memo | undefined {
  if (styleSeparatorMembersOf(paragraph) || !ordinaryTableParagraph(paragraph)) return;
  const pPr = findParagraphProperties(paragraph);
  let recent = recentByCascade.get(cascade);
  if (!recent) recentByCascade.set(cascade, (recent = []));
  for (const entry of recent) {
    const memo = entry.memo;
    if (
      memo.cell === cell &&
      memo.lineUnit === lineUnit &&
      memo.width === width &&
      (entry.pPr === pPr || (entry.pPr && pPr && sameOrderedChildren(entry.pPr, pPr)))
    )
      return { ...memo };
  }
  const inputs = resolveParagraphLayoutInputs(
    paragraph,
    width,
    cascade,
    undefined,
    cell,
    true,
    lineUnit
  );
  const memo = { cascade, cell, lineUnit, width, list: undefined, inputs };
  if (recent.length === 12) recent.shift();
  recent.push({ pPr, memo });
  return memo;
}

/** Internal immutable tree inputs; available width is the only width-dependent field. */
export function cellParagraphInputs(
  paragraph: OoxmlElement,
  width: number,
  cascade: StyleCascadeTable | undefined,
  list: ResolvedListItem | undefined,
  cell: TableCellStyleFormatting | undefined,
  lineUnit: number | undefined
): ParagraphLayoutInputs {
  const memo = memos.get(paragraph);
  if (
    memo &&
    memo.cascade === cascade &&
    memo.list === list &&
    memo.cell === cell &&
    memo.lineUnit === lineUnit
  ) {
    if (memo.width !== width) {
      memo.width = width;
      memo.inputs = {
        ...memo.inputs,
        available: cellAvailableWidth(memo.inputs, width),
      };
    }
    return memo.inputs;
  }
  if (cascade && !list) {
    const shared = matchingFormatting(paragraph, cascade, cell, lineUnit, width);
    if (shared) {
      memos.set(paragraph, shared);
      return shared.inputs;
    }
  }
  const inputs = resolveParagraphLayoutInputs(
    paragraph,
    width,
    cascade,
    list,
    cell,
    true,
    lineUnit
  );
  memos.set(paragraph, { cascade, list, cell, lineUnit, width, inputs });
  return inputs;
}

/** The line width `inputs` leave at a cell content `width`; the one formula resolve also uses. */
export function cellAvailableWidth(inputs: ParagraphLayoutInputs, width: number): number {
  return cellWidthAfterIndents(width, inputs.indent.left, inputs.indent.right);
}

/** The width expression shared by placement and grouped width-fit proofs. */
export function cellWidthAfterIndents(width: number, left: number, right: number): number {
  return Math.max(1, width - left - right);
}

/**
 * The memoized inputs for these dependencies, whatever width they were last read at, without
 * replacing the memo. Every field but `available` is width-independent; callers that only
 * move a placed line read `available` through {@link cellAvailableWidth} instead.
 */
export function memoizedCellParagraphInputs(
  paragraph: OoxmlElement,
  cascade: StyleCascadeTable | undefined,
  list: ResolvedListItem | undefined,
  cell: TableCellStyleFormatting | undefined,
  lineUnit: number | undefined
): ParagraphLayoutInputs | undefined {
  const memo = memos.get(paragraph);
  return memo &&
    memo.cascade === cascade &&
    memo.list === list &&
    memo.cell === cell &&
    memo.lineUnit === lineUnit
    ? memo.inputs
    : undefined;
}

/**
 * The prepared break inputs `cellParagraphBreakInputs` would return from its memo for these
 * values, or undefined on a miss. Builds no dependency object; callers fall back to
 * `cellParagraphBreakInputs` on a miss.
 */
export function memoizedCellParagraphBreakInputs(
  paragraph: OoxmlElement,
  inputs: ParagraphLayoutInputs,
  interval: number | undefined,
  listToken: string | undefined,
  hostedListToken: string,
  refToken: string
): ReturnType<typeof prepareParagraphBreakInputs> | undefined {
  const memo = memos.get(paragraph);
  const known = memo?.prepared;
  return memo?.inputs === inputs &&
    known &&
    known.interval === interval &&
    known.dependencies.listToken === listToken &&
    known.dependencies.hostedListToken === hostedListToken &&
    known.dependencies.refToken === refToken
    ? known.value
    : undefined;
}

export function cellParagraphBreakInputs(
  paragraph: OoxmlElement,
  inputs: ParagraphLayoutInputs,
  interval: number | undefined,
  dependencies: ParagraphBreakDependencies
): ReturnType<typeof prepareParagraphBreakInputs> {
  const memo = memos.get(paragraph);
  const known = memo?.prepared;
  if (
    memo?.inputs === inputs &&
    known &&
    known.interval === interval &&
    known.dependencies.listToken === dependencies.listToken &&
    known.dependencies.hostedListToken === dependencies.hostedListToken &&
    known.dependencies.refToken === dependencies.refToken
  )
    return known.value;
  const value = prepareParagraphBreakInputs(inputs, interval, dependencies);
  rememberLayoutProperties(value.properties);
  if (memo?.inputs === inputs) memo.prepared = { interval, dependencies, value };
  return value;
}
