import type { OoxmlPackage } from '../package/ooxml-package.ts';
import type { TreeStoryRef } from './tree-store.ts';

/** The story a part holds: the body, a header or footer by its `rId`, or a notes part. */
export function storyRefOfPart(
  partName: string,
  bodyPartName: string,
  rIdToPartName: ReadonlyMap<string, string>,
  pkg: OoxmlPackage
): TreeStoryRef | null {
  if (partName === bodyPartName) return { kind: 'body', partName };
  for (const [rId, name] of rIdToPartName) {
    if (name === partName) return { kind: 'headerFooter', partName, rId };
  }
  const part = pkg.parts.get(partName);
  if (part?.root.localName === 'footnotes') {
    return { kind: 'notesPart', partName, noteKind: 'footnote' };
  }
  if (part?.root.localName === 'endnotes') {
    return { kind: 'notesPart', partName, noteKind: 'endnote' };
  }
  return null;
}

/**
 * Why a story scope could not be resolved to a part.
 *
 * Several of these are FILE-hostile shapes rather than caller mistakes:
 * `external-relationship` and `bad-relationship-target` are how a crafted document tries to
 * point a story at something outside the package, and both are refused rather than followed.
 */
export type StoryTargetRejection =
  | 'unknown-scope'
  | 'dangling-relationship'
  | 'wrong-relationship-type'
  | 'external-relationship'
  | 'bad-relationship-target'
  | 'missing-part'
  | 'not-a-story-part'
  | 'too-many-story-stores';
