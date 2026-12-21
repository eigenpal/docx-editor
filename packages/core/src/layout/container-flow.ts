// Read the unstyled flow of a container during navigation. Body pagination
// has different inputs (styles, separators and exclusions) and uses storyBlocks.
import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import { currentFieldResultsMode } from '../store/package/field-result-mode.ts';
import { cacheProjection } from './bounded-projection-cache.ts';
import type { RevisionAuthorFilter, RevisionDisplayMode } from './revision-projection.ts';
import { mergedFlowBlocks } from './story-roots.ts';

// A cell can survive a new projected document, style table, or numbering
// index. Distinguish those views without retaining the surrounding document.
const inputs = new WeakMap<object, number>();
let nextInput = 1;
export function flowInputId(input: object | undefined): number {
  if (!input) return 0;
  let id = inputs.get(input);
  if (!id) inputs.set(input, (id = nextInput++));
  return id;
}

// A filter's key omits the revision records that the review queue hides.
// Include their identity and put the arbitrary filter key last.
export function flowViewKey(mode: RevisionDisplayMode, filter?: RevisionAuthorFilter): string {
  return `${currentFieldResultsMode()}|${mode}|${flowInputId(filter?.unlisted)}|${filter ? '1' + filter.cacheKey : '0'}`;
}

const flows = new WeakMap<readonly OoxmlNode[], Map<string, readonly OoxmlElement[]>>();

/**
 * Return the blocks that field navigation and caret placement see in a w:tc
 * (CT_Tc, ECMA-376 Part 1 §17.4.65) or another container. An edit replaces
 * the immutable child list. Keep only the bounded set of views of each list.
 */
export function containerFlow(
  children: readonly OoxmlNode[],
  mode: RevisionDisplayMode,
  filter?: RevisionAuthorFilter
): readonly OoxmlElement[] {
  let views = flows.get(children);
  if (!views) flows.set(children, (views = new Map()));
  const key = flowViewKey(mode, filter);
  const known = views.get(key);
  if (known) return known;
  const blocks = mergedFlowBlocks(children, mode, filter);
  cacheProjection(views, key, blocks);
  return blocks;
}
