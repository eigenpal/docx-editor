// Where a stretch of text points, and what points at it.
//
// TWO KINDS OF TARGET, one string. A `w:hyperlink` either names a relationship — an address
// outside the document — or a `w:anchor`, a bookmark inside it. The protocol answers one string
// for both because that is what a target IS to a caller: `https://…` or `#name`. What it never
// answers is an authored string the engine would refuse to open. A file's own `javascript:` is
// preserved on save (round-tripping never rewrites a document) but it is reported as no target at
// all, and an AUTHORED one is refused before it reaches the package.
//
// A BOOKMARK IS A RANGE, and the file writes it as two markers that find each other by `@w:id`:
// `w:bookmarkStart` carries the name, `w:bookmarkEnd` closes it, and either may be missing or
// duplicated because a `.docx` is attacker-controlled. So the derivation pairs them, bounds itself,
// and answers only the ones that actually enclose something addressable. A start with no end has
// no range — reporting it as a zero-length one at its own position would invent a bookmark the
// document does not have.

import {
  hyperlinkAnchorOf,
  hyperlinkRelationshipIdOf,
  hyperlinkTargetOf,
  isHyperlinkNode,
} from '../store/package/hyperlink.ts';
import { relationshipTargetIn } from '../store/package/hyperlink-part.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import { listBookmarkPairs, type BookmarkRecord } from '../store/package/bookmark-list.ts';
import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import type { AutomationStoryReads } from './reads.ts';

export type AutomationBookmarkRead = BookmarkRecord;

/** Use one bounded marker walk for the surface and API. A notes part holds many stories. */
export function bookmarkReads(
  reads: AutomationStoryReads,
  options: { readonly includeHidden?: boolean } = {}
): readonly AutomationBookmarkRead[] {
  const named = new Set<string>();
  return Object.freeze(
    listBookmarkPairs(reads.part).filter((pair) => {
      if ((pair.hidden && !options.includeHidden) || named.has(pair.name)) return false;
      if (!reads.has(pair.start.paragraphId) || !reads.has(pair.end.paragraphId)) return false;
      named.add(pair.name);
      return true;
    })
  );
}

/** One story's bookmark by name, or null when nothing in it declares that name now. */
export function bookmarkIn(
  reads: AutomationStoryReads,
  name: string
): AutomationBookmarkRead | null {
  return bookmarkReads(reads).find((bookmark) => bookmark.name === name) ?? null;
}

/** A `w:hyperlink` in one story, with the range of the characters it wraps. */
export interface AutomationLinkRead {
  /** Canonical node id, which is what the retarget and unlink ops name. */
  readonly id: string;
  readonly paragraphId: string;
  readonly start: number;
  readonly end: number;
}

/** Every link in one paragraph, in document order. */
export function linksInParagraph(
  reads: AutomationStoryReads,
  paragraphId: string
): readonly AutomationLinkRead[] {
  const paragraph = reads.node(paragraphId);
  if (paragraph?.kind !== 'paragraph') return Object.freeze([]);
  const offsets = paragraphOffsetIndex(paragraph);
  const found: AutomationLinkRead[] = [];
  const walk = (node: OoxmlNode, depth: number): void => {
    if (node.kind === 'textValue' || depth > 32) return;
    if (isHyperlinkNode(node)) {
      const span = offsets.spanOf(node);
      if (span)
        found.push(Object.freeze({ id: node.id, paragraphId, start: span.start, end: span.end }));
      return;
    }
    for (const child of node.children) walk(child, depth + 1);
  };
  for (const child of paragraph.children) walk(child, 0);
  return Object.freeze(found);
}

/**
 * The SANITIZED target of one link: an absolute URL, `#anchor`, or null.
 *
 * Null covers every case a caller must not be handed a string for — a refused scheme, a
 * relationship the package does not declare, a target with no scheme at all — because the one
 * thing worse than answering nothing is answering something that looks openable and is not.
 */
export function linkTarget(pkg: OoxmlPackage, ownerPart: string, link: OoxmlNode): string | null {
  const resolved = hyperlinkTargetOf(link, (relationshipId) =>
    relationshipTargetIn(pkg, ownerPart, relationshipId)
  );
  if (resolved.kind === 'external') return resolved.href;
  if (resolved.kind === 'internal') {
    const anchor = hyperlinkAnchorOf(link);
    return anchor === undefined || anchor.length === 0 ? null : `#${anchor}`;
  }
  return null;
}

/** Whether a link names a relationship at all, for the retarget-versus-wrap decision. */
export function linkNamesRelationship(link: OoxmlNode): boolean {
  const id = hyperlinkRelationshipIdOf(link);
  return id !== undefined && id.length > 0;
}
