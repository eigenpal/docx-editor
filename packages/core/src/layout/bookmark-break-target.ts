// The paragraph a page reference counts for a bookmark that starts in front of a page break
// in its own paragraph (layout lane, DOM-free).
//
// Inserting a page break at the start of a bookmarked heading ends the break's paragraph in
// front of the heading (#2286). The bookmark start (`w:bookmarkStart`, ECMA-376 Part 1
// §17.13.6.2) stays in that paragraph, at the bottom of the earlier page, while the bookmark
// goes on to cover the heading text. A page reference (`PAGEREF`, §17.16.5.45) to it names the
// page of the heading, as it does when the break and the heading share one paragraph. A
// bookmark that lies wholly in a paragraph of breaks keeps that paragraph.

import { hardBreakKind } from '../store/package/hard-break.ts';
import type { OoxmlElement, OoxmlNode } from '../store/package/ooxml-tree.ts';
import { walkStoryParagraphs } from './story-paragraph-walk.ts';

const idOf = (node: OoxmlElement): string | undefined =>
  node.attributes.find((attribute) => attribute.localName === 'id')?.value;

const nameOf = (node: OoxmlElement): string | undefined =>
  node.attributes.find((attribute) => attribute.localName === 'name')?.value;

/** A run part that shows nothing but a page or column break. */
function isBreakRunPart(node: OoxmlNode): boolean {
  if (node.kind === 'runProperties') return true;
  if (node.kind !== 'hardBreak') return false;
  const kind = hardBreakKind(node);
  return kind === 'page' || kind === 'column';
}

/**
 * The id of bookmark `name` when it starts in `paragraph`, or `startId` when given, as long as
 * `paragraph` shows only page or column breaks and the bookmark does not end in it. Null
 * otherwise: the bookmark ends here, or the paragraph shows something else.
 */
function carriedPastBreaks(
  paragraph: OoxmlElement,
  name: string,
  startId: string | undefined
): string | null {
  let breaks = 0;
  let id = startId;
  const endIds = new Set<string>();
  for (const child of paragraph.children) {
    if (child.kind === 'paragraphProperties') continue;
    if (child.kind === 'bookmarkStart') {
      if (id === undefined && nameOf(child) === name) id = idOf(child);
      continue;
    }
    if (child.kind === 'bookmarkEnd') {
      const end = idOf(child);
      if (end !== undefined) endIds.add(end);
      continue;
    }
    if (child.kind !== 'run' || !child.children.every(isBreakRunPart)) return null;
    breaks += child.children.filter((part) => part.kind === 'hardBreak').length;
  }
  return breaks > 0 && id !== undefined && !endIds.has(id) ? id : null;
}

/**
 * The paragraph whose page a reference to bookmark `name` names: the first paragraph after
 * `owner` that shows more than breaks, when the bookmark starts in front of breaks only in
 * `owner` and goes on past them. Otherwise `owner`.
 */
export function bookmarkPageParagraph(
  owner: OoxmlElement,
  name: string,
  following: (paragraph: OoxmlElement) => OoxmlElement | undefined
): OoxmlElement {
  let id = carriedPastBreaks(owner, name, undefined);
  if (id === null) return owner;
  for (let paragraph = following(owner); paragraph; paragraph = following(paragraph)) {
    const carried = carriedPastBreaks(paragraph, name, id);
    if (carried === null) return paragraph;
    id = carried;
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
