import { createRecentRootCache } from '../store/store/recent-root-cache.ts';
import { createSubtreeAggregateMemo } from '../store/package/subtree-memo-policy.ts';
import {
  collectStoryParagraphs,
  storyRootsOf,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';

// Reuse each unchanged part across keystrokes. Bound the cache because undo history
// can retain hundreds of revisions, each with a document-sized paragraph list.
const paragraphsByPart = createRecentRootCache<OoxmlNode[]>(16);
const paragraphsByStoryChild = createSubtreeAggregateMemo<readonly OoxmlNode[]>();

function appendStoryChildParagraphs(child: OoxmlNode, into: OoxmlNode[]): void {
  let paragraphs = paragraphsByStoryChild.get(child);
  if (!paragraphs) {
    const collected: OoxmlNode[] = [];
    collectStoryParagraphs([child], collected, 0);
    paragraphs = Object.freeze(collected);
    paragraphsByStoryChild.set(child, paragraphs, paragraphs.length);
  }
  for (const paragraph of paragraphs) into.push(paragraph);
}

/** Editable paragraphs in reading order, including nested cells, headers, footers, and notes. */
export function allParagraphs(part: OoxmlPart): OoxmlNode[] {
  const cached = paragraphsByPart.get(part);
  if (cached) return cached;
  // The walk itself lives in the store lane (`story-blocks.ts`) because the automation lane
  // asks the same question and the two must not answer it differently — a paragraph inside a
  // nested table or a content control has to be in the story for both, or an offset computed
  // through one and applied through the other lands in a different paragraph.
  const paragraphs: OoxmlNode[] = [];
  for (const story of storyRootsOf(part)) {
    if (story.root.kind === 'textValue') continue;
    for (const child of story.root.children) appendStoryChildParagraphs(child, paragraphs);
  }
  paragraphsByPart.set(part, paragraphs);
  return paragraphs;
}
