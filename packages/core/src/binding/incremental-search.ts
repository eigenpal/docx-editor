// One Find query can survive an adjacent edit of a single body paragraph.
// The index is built inside the ordinary search, never by an edit. Mixed
// stories, structural changes and missing evidence take the complete path.
import type { OoxmlNode, OoxmlParagraphNode, TreeModelChange } from '@docx-editor.dev/core/store';
import {
  DRAWING,
  NESTED_PARAGRAPH,
  paragraphContentFlags,
} from '../store/package/paragraph-content-flags.ts';
import { collectStoryParagraphs } from '../store/package/story-blocks.ts';
import { keepsBodyOrder, unchangedPrefix, type BodyOrder } from './body-search-order.ts';
import {
  paragraphHasMoreMatches,
  scanSearchParagraph,
  searchLimit,
  searchScanOptions,
  type DocumentSearchMatch,
  type DocumentSearchOptions,
  type DocumentSearchResult,
} from './document-search.ts';

type Body = Exclude<OoxmlNode, { kind: 'textValue' }>;
export interface BodySearch extends BodyOrder {
  readonly key: string;
  readonly result: DocumentSearchResult;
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
  options: DocumentSearchOptions
): DocumentSearchResult | undefined {
  if (!keepsBodyOrder(before, change, revision, body)) return;
  // Matches outside the body have a separate paragraph order.
  if (before.result.matches.some((match) => match.scope)) return;
  const id = change.dirty[0]!;
  const flags = searchScanOptions(options);
  const unchanged = unchangedCappedResult(before, id, body, query, flags);
  if (unchanged) return unchanged;
  const at = before.slots.get(id);
  if (at === undefined) return;
  const changed = body.children[at];
  if (
    changed?.kind !== 'paragraph' ||
    changed.id !== id ||
    paragraphContentFlags(changed) & (DRAWING | NESTED_PARAGRAPH)
  )
    return;
  const result = { matches: [] as DocumentSearchMatch[], truncated: false };
  const limit = searchLimit(options);
  const old = before.result;
  // A truncated paragraph may itself contain hidden matches. Resume at
  // its start, not at the following paragraph, if a slot opens up.
  const boundary = old.truncated ? old.matches.at(-1) : undefined;
  // A previous query may only have proved the first few positions. A
  // flattened w:tc (CT_Tc, §17.4.65) position is not a w:body child index
  // (CT_Body, §17.2.2). Require direct membership for both starting points.
  if (boundary && before.slots.get(boundary.blockId) !== boundary.paragraphIndex) return;
  const resume = boundary?.paragraphIndex ?? Infinity;
  const queries = [query];
  const open = [0];
  const results = [result];
  const scan = (node: OoxmlParagraphNode, index: number) =>
    scanSearchParagraph(node, index, undefined, queries, open, results, flags, limit);
  for (const match of old.matches) {
    if (match.paragraphIndex >= Math.min(at, resume)) break;
    result.matches.push(match);
  }
  if (at < resume) {
    if (scan(changed, at)) return result;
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
  if (boundary >= unchangedPrefix(before, id) || before.slots.get(last.blockId) !== boundary)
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
