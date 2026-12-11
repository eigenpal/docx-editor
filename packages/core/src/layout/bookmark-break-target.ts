// The paragraph a page reference counts for a bookmark that starts in front of a page break
// in its own paragraph (layout lane, DOM-free).
//
// Inserting a page break at the start of a bookmarked heading ends the break's paragraph in
// front of the heading (#2286). The bookmark start (`w:bookmarkStart`, ECMA-376 Part 1
// §17.13.6.2) stays in that paragraph, at the bottom of the earlier page, while the bookmark
// goes on to cover the heading text. A page reference (`PAGEREF`, §17.16.5.45) to it names the
// page of the heading, as it does when the break and the heading share one paragraph. A
// bookmark that lies wholly in a paragraph of breaks keeps that paragraph. Other references to
// the bookmark keep its start paragraph.

import { hardBreakKind } from '../store/package/hard-break.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
} from '../store/package/ooxml-tree.ts';
import { isInertMarker, isInertRunPart } from './section-mark-break.ts';
import { walkStoryParagraphs } from './story-paragraph-walk.ts';

/** How many break-only paragraphs a bookmark is followed through. A file sets the chain. */
const MAX_CARRIED_PARAGRAPHS = 64;
/** How deep links and revision wrappers are read. */
const MAX_WRAPPER_DEPTH = 4;
/** Wrappers whose runs show as the paragraph's own: a link, and inserted or moved content. */
const WRAPPERS: ReadonlySet<string> = new Set(['hyperlink', 'revisionInsert', 'revisionMoveTo']);

/** What a paragraph shows, for this rule: only breaks or more, and its bookmark markers. */
interface ParagraphSummary {
  readonly breaksOnly: boolean;
  /** `w:id` of each bookmark start, by name; the first start of a name wins. */
  readonly starts: ReadonlyMap<string, string>;
  /** `w:id` of each bookmark end. */
  readonly ends: ReadonlySet<string>;
}
const summaries = new WeakMap<OoxmlElement, ParagraphSummary>();

const wmlAttribute = (node: OoxmlElement, localName: string): string | undefined =>
  node.attributes.find(
    (attribute) => attribute.localName === localName && attribute.namespaceUri === WML_NAMESPACE_URI
  )?.value;

function summaryOf(paragraph: OoxmlElement): ParagraphSummary {
  const cached = summaries.get(paragraph);
  if (cached) return cached;
  const starts = new Map<string, string>();
  const ends = new Set<string>();
  let breaks = 0;
  let other = false;
  const visit = (child: OoxmlNode, depth: number): void => {
    if (other || child.kind === 'textValue' || child.kind === 'paragraphProperties') return;
    if (child.kind === 'bookmarkStart' || child.kind === 'bookmarkEnd') {
      const id = wmlAttribute(child, 'id');
      const name = wmlAttribute(child, 'name');
      if (id === undefined) return;
      if (child.kind === 'bookmarkEnd') ends.add(id);
      else if (name !== undefined && !starts.has(name)) starts.set(name, id);
      return;
    }
    if (isInertMarker(child)) return;
    if (child.kind === 'run') {
      for (const part of child.children) {
        if (part.kind === 'hardBreak') {
          const kind = hardBreakKind(part);
          if (kind === 'page' || kind === 'column') breaks += 1;
          else other = true;
        } else if (!isInertRunPart(part)) other = true;
      }
      return;
    }
    if (WRAPPERS.has(child.kind) && depth < MAX_WRAPPER_DEPTH) {
      for (const inner of child.children) visit(inner, depth + 1);
      return;
    }
    other = true;
  };
  for (const child of paragraph.children) visit(child, 0);
  const summary: ParagraphSummary = { breaksOnly: !other && breaks > 0, starts, ends };
  summaries.set(paragraph, summary);
  return summary;
}

/**
 * The paragraph whose page a page reference to bookmark `name` names: the first paragraph
 * after `owner` that shows more than breaks, when the bookmark starts in front of breaks only
 * in `owner` and goes on past them. Otherwise `owner`.
 */
export function bookmarkPageParagraph(
  owner: OoxmlElement,
  name: string,
  following: (paragraph: OoxmlElement) => OoxmlElement | undefined
): OoxmlElement {
  const first = summaryOf(owner);
  const id = first.starts.get(name);
  if (!first.breaksOnly || id === undefined || first.ends.has(id)) return owner;
  let paragraph = following(owner);
  for (let carried = 0; paragraph && carried < MAX_CARRIED_PARAGRAPHS; carried++) {
    const summary = summaryOf(paragraph);
    if (!summary.breaksOnly) return paragraph;
    if (summary.ends.has(id)) return owner;
    paragraph = following(paragraph);
  }
  return owner;
}

/**
 * The paragraph after each paragraph of `blocks`, in story order. Built on the first call, so a
 * story with no such bookmark pays nothing, and many references share one walk.
 */
export function followingParagraphs(
  blocks: readonly OoxmlElement[]
): (paragraph: OoxmlElement) => OoxmlElement | undefined {
  let next: Map<OoxmlElement, OoxmlElement> | null = null;
  return (paragraph) => {
    if (next === null) {
      next = new Map();
      let previous: OoxmlElement | null = null;
      for (const current of walkStoryParagraphs(blocks)) {
        if (previous) next.set(previous, current);
        previous = current;
      }
    }
    return next.get(paragraph);
  };
}
