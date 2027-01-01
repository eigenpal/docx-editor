import { isContentRevisionKind, isInlineRunContainer } from '../package/ooxml-shared.ts';
import type { OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import type { TextInsertionBias } from './text-edit-op-types.ts';
import { contentSiblingBefore, siteBeforeControl } from './tree-op-before-control.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import { insertionAuthor } from './tree-op-retraction.ts';
import {
  deletionWrappersWithId,
  revisionDateOf,
  sameEditingMoment,
  type AdjacentDeletion,
} from './tree-op-tracked-adjacency.ts';

/**
 * Whether a tracked insertion before a named control needs its own place. It does not when the
 * author's insertion (`w:ins`, ECMA-376 Part 1, 17.13.5.18) of the same moment ends directly
 * before that control: the new text then extends that insertion. Nor does it when a link
 * (`w:hyperlink`, 17.16.22) that ends there holds all of `struck`, the deletion that the insertion
 * replaces: the new text then follows the struck text in the link.
 */
export function hasOwnSiteBeforeControl(
  paragraph: OoxmlParagraphNode,
  offset: number,
  bias: TextInsertionBias | undefined,
  revision: { readonly author: string; readonly date?: string },
  struck: AdjacentDeletion | null
): boolean {
  const site = siteBeforeControl(paragraph, offset, bias);
  if (site?.kind !== 'newRun') return site !== null;
  const offsets = paragraphOffsetIndex(paragraph);
  const prior = contentSiblingBefore(site.holder, site.index ?? 0, offsets);
  if (!prior) return true;
  if (
    struck &&
    isInlineRunContainer(prior) &&
    !isContentRevisionKind(prior.kind) &&
    offsets.spanOf(prior)?.end === offset
  ) {
    const held = deletionWrappersWithId(prior, struck.id);
    if (held > 0 && held === deletionWrappersWithId(paragraph, struck.id)) return false;
  }
  return !(
    insertionAuthor([prior]) === revision.author &&
    sameEditingMoment(revisionDateOf(prior), revision.date)
  );
}
