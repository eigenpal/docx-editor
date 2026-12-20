// One Find query can survive an adjacent edit of a single body paragraph.
// The index is built inside the ordinary search, never by an edit. Mixed
// stories, structural changes and missing evidence take the complete path.
import type { OoxmlNode, OoxmlParagraphNode, TreeModelChange } from '@docx-editor.dev/core/store';
import {
  DRAWING,
  NESTED_PARAGRAPH,
  paragraphContentFlags,
} from '../store/package/paragraph-content-flags.ts';
import { cachedUniqueNode } from '../store/package/ooxml-edit.ts';
import { collectStoryParagraphs } from '../store/package/story-blocks.ts';
import { keepsBodyOrder, unchangedPrefix, type BodyOrder } from './body-search-order.ts';
import {
  paragraphHasMoreMatches,
  paragraphOccurrences,
  scanSearchParagraph,
  searchLimit,
  searchScanOptions,
  type DocumentSearchMatch,
  type DocumentSearchOptions,
  type DocumentSearchResult,
} from './document-search.ts';
import type { ProjectedTextOccurrences } from '../store/store/text-projection.ts';

type Body = Exclude<OoxmlNode, { kind: 'textValue' }>;
export interface BodySearch extends BodyOrder {
  readonly key: string;
  readonly result: DocumentSearchResult;
}

/**
 * A story ordinal can name a paragraph in a cell (w:tc, CT_Tc, §17.4.65)
 * or follow one. Outside the direct prefix, use the existing unique part
 * index only. An absent index must never cause a build for the early answer.
 */
function editedParagraph(order: BodyOrder, body: Body, root: Body, id: string) {
  const at = order.slots.get(id);
  if (at === undefined) return;
  const paragraph = at < order.direct ? body.children[at] : cachedUniqueNode(root, id);
  if (
    paragraph?.kind !== 'paragraph' ||
    paragraph.id !== id ||
    paragraphContentFlags(paragraph) & (DRAWING | NESTED_PARAGRAPH)
  )
    return;
  return { at, paragraph };
}

// ECMA-376 Part 1: a change to w:t (CT_Text, §17.3.3.31) inside a w:r
// (CT_R, §17.3.2.25) can change all addresses within its w:p (CT_P,
// §17.3.1.22). Rebuild that paragraph even when the hit text is identical.
export function updateBodySearch(
  before: BodySearch,
  change: TreeModelChange,
  revision: number,
  body: Body,
  query: string,
  options: DocumentSearchOptions,
  root: Body,
  // Share the lookup and the scan with the early count.
  known?: EditedParagraphCount
): DocumentSearchResult | undefined {
  if (!keepsBodyOrder(before, change, revision, body)) return;
  // Matches outside the body have a separate paragraph order.
  if (before.result.matches.some((match) => match.scope)) return;
  const id = change.dirty[0]!;
  const flags = searchScanOptions(options);
  const unchanged = unchangedCappedResult(before, id, body, query, flags);
  if (unchanged) return unchanged;
  const edited = known ?? editedParagraph(before, body, root, id);
  if (!edited) return;
  const { at, paragraph: changed } = edited;
  const result = { matches: [] as DocumentSearchMatch[], truncated: false };
  const limit = searchLimit(options);
  const old = before.result;
  // A truncated paragraph may itself contain hidden matches. Resume at
  // its start, not at the following paragraph, if a slot opens up.
  const boundary = old.truncated ? old.matches.at(-1) : undefined;
  // Refill starts at a w:body child (CT_Body, §17.2.2), so it needs a direct
  // position even when a local update can use a story ordinal alone.
  if (
    boundary &&
    (boundary.paragraphIndex >= before.direct ||
      before.slots.get(boundary.blockId) !== boundary.paragraphIndex)
  )
    return;
  const resume = boundary?.paragraphIndex ?? Infinity;
  const queries = [query];
  const open = [0];
  const results = [result];
  const scan = (node: OoxmlParagraphNode, index: number, read?: ProjectedTextOccurrences) =>
    scanSearchParagraph(node, index, undefined, queries, open, results, flags, limit, read);
  for (const match of old.matches) {
    if (match.paragraphIndex >= Math.min(at, resume)) break;
    result.matches.push(match);
  }
  if (at < resume) {
    if (scan(changed, at, known?.found)) return result;
    for (const match of old.matches) {
      if (match.paragraphIndex <= at) continue;
      if (match.paragraphIndex >= resume) break;
      if (result.matches.length === limit) return { ...result, truncated: true };
      result.matches.push(match);
    }
  }
  if (!old.truncated) return result;
  // A match is still known to exist in the unchanged boundary paragraph.
  if (at < resume && result.matches.length === limit) return { ...result, truncated: true };
  // Resume in body order. The common story walk flattens w:tbl (CT_Tbl,
  // §17.4.37) and w:sdt (CT_SdtBlock, §17.5.2.29) and ignores a final
  // w:sectPr (CT_SectPr, §17.6.17). Never restart an already scanned prefix.
  let ordinal = resume;
  for (let index = resume; index < body.children.length; index++) {
    const node = body.children[index]!;
    if (node.kind === 'paragraph') {
      if (scan(node, ordinal++)) break;
      continue;
    }
    const nested: OoxmlNode[] = [];
    collectStoryParagraphs([node], nested, 0);
    for (const paragraph of nested) {
      if (paragraph.kind === 'paragraph' && scan(paragraph, ordinal++)) return result;
    }
  }
  return result;
}

/** The one read of an edited paragraph that an early refresh makes. */
export interface EditedParagraphCount {
  readonly at: number;
  readonly paragraph: OoxmlParagraphNode;
  /** The edit keeps the match count of its paragraph. */
  readonly unchanged: boolean;
  /** The occurrences read, for `updateBodySearch` as `known`. */
  readonly found: ProjectedTextOccurrences;
  /** The least number of matches in the updated answer. */
  readonly size: number;
}

/**
 * Count the matches in the w:p (CT_P, §17.3.1.22) that `change` edited. `unchanged` when
 * the count stays, so every match of the last answer stays in the same paragraph. The
 * check reads the edited paragraph alone, once, up to the budget that `updateBodySearch`
 * gives it, so the update can take this read. Undefined when the edit is not one body
 * paragraph that the update can take. In a capped answer the last paragraph and the
 * paragraphs after it can hide matches, so an edit there is undefined too.
 */
export function countEditedParagraph(
  before: BodySearch,
  change: TreeModelChange,
  revision: number,
  body: Body,
  query: string,
  options: DocumentSearchOptions,
  root: Body
): EditedParagraphCount | undefined {
  if (!keepsBodyOrder(before, change, revision, body)) return;
  const id = change.dirty[0]!;
  const edited = editedParagraph(before, body, root, id);
  if (!edited) return;
  const { at, paragraph: changed } = edited;
  const old = before.result;
  const last = old.matches.at(-1);
  if (old.truncated && (!last || at >= last.paragraphIndex)) return;
  // Matches outside the body have a separate paragraph order.
  if (hasScopedMatch(old)) return;
  // Both the matches and the edited paragraph use story ordinals.
  const first = firstAfter(old.matches, at - 1);
  const count = firstAfter(old.matches, at) - first;
  // `updateBodySearch` scans this paragraph with the budget that the matches before it leave.
  const limit = searchLimit(options);
  const budget = Math.max(count + 1, limit - first);
  const found = paragraphOccurrences(changed, query, budget, searchScanOptions(options));
  return {
    at,
    paragraph: changed,
    unchanged: !found.truncated && found.matches.length === count,
    found,
    size: Math.min(limit, old.matches.length - count + found.matches.length),
  };
}

const scoped = new WeakMap<DocumentSearchResult, boolean>();

function hasScopedMatch(result: DocumentSearchResult): boolean {
  let value = scoped.get(result);
  if (value === undefined) {
    value = result.matches.some((match) => match.scope);
    scoped.set(result, value);
  }
  return value;
}

/** The index of the first match after paragraph ordinal `index`. */
function firstAfter(matches: readonly DocumentSearchMatch[], index: number): number {
  let low = 0;
  let high = matches.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (matches[middle]!.paragraphIndex <= index) low = middle + 1;
    else high = middle;
  }
  return low;
}

// A capped answer holds matches up to its last paragraph and evidence of one
// more. If the edited w:p (CT_P, §17.3.1.22) follows the last paragraph, the
// matches stay the same. Read the current evidence in story order, in the
// same w:tbl (CT_Tbl, §17.4.37) and w:sdt (CT_SdtBlock, §17.5.2.29) order.
function unchangedCappedResult(
  before: BodySearch,
  id: string,
  body: Body,
  query: string,
  flags: ReturnType<typeof searchScanOptions>
): DocumentSearchResult | undefined {
  const old = before.result;
  const last = old.matches.at(-1);
  if (!old.truncated || !last || last.scope) return;
  const boundary = last.paragraphIndex;
  if (
    boundary >= before.direct ||
    boundary >= unchangedPrefix(before, id) ||
    before.slots.get(last.blockId) !== boundary
  )
    return;
  const paragraph = body.children[boundary];
  if (paragraph?.kind !== 'paragraph' || paragraph.id !== last.blockId) return;
  let count = 0;
  for (let index = old.matches.length - 1; index >= 0; index--) {
    if (old.matches[index]!.paragraphIndex !== boundary) break;
    count++;
  }
  const more = (node: OoxmlNode, seen: number) =>
    node.kind === 'paragraph' && paragraphHasMoreMatches(node, query, seen, flags);
  let truncated = more(paragraph, count);
  for (let index = boundary + 1; !truncated && index < body.children.length; index++) {
    const node = body.children[index]!;
    if (node.kind === 'paragraph') {
      truncated = more(node, 0);
      continue;
    }
    const nested: OoxmlNode[] = [];
    collectStoryParagraphs([node], nested, 0);
    truncated = nested.some((inner) => more(inner, 0));
  }
  return { matches: old.matches, truncated };
}
