// The image parts that a drawing uses, and their clean-up after an edit takes the drawing or its
// image away.
//
// A drawing can name more than one image: `r:embed` and `r:link` of `a:blip` (CT_Blip, ECMA-376
// Part 1, 20.1.8.13), other versions of the image in the extensions of the blip, and the copy in
// `mc:Fallback` (Part 3, 7.7). A relationship and its part go when nothing else uses them.

import { cleanupOrphanImageMedia } from '../package/drawing-package-edit.ts';
import {
  relationshipTargets,
  withoutOrphanedObjectParts,
} from '../package/embedded-object-package.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlNode } from '../package/ooxml-tree.ts';
import { IMAGE_RELATIONSHIP_TYPE } from '../package/relationships.ts';
import { relationshipIdsIn } from './clipboard-fragment-closure.ts';

/** The source photo of an artistic effect, which `a14:imgLayer` names. */
const PHOTO_RELATIONSHIP_TYPE = 'http://schemas.microsoft.com/office/2007/relationships/hdphoto';

export interface DrawingImageMedia {
  readonly relationshipId: string;
  readonly partName: string | null;
  readonly photo: boolean;
}

/** The image relationships of `owner` that `nodes` name. Read them before the edit. */
export function imageMediaOf(
  pkg: OoxmlPackage,
  owner: string,
  nodes: readonly OoxmlNode[]
): readonly DrawingImageMedia[] {
  const named = relationshipIdsIn(nodes);
  if (named.size === 0) return [];
  return (pkg.relationships.get(owner) ?? []).flatMap((record) => {
    const photo = record.type === PHOTO_RELATIONSHIP_TYPE;
    if (!named.has(record.id) || (!photo && record.type !== IMAGE_RELATIONSHIP_TYPE)) return [];
    return relationshipTargets(pkg, owner, [record.id]).map((target) => ({ ...target, photo }));
  });
}

/** `pkg` without the relationships and parts in `media` that nothing uses after the edit. */
export function withoutUnusedImageMedia(
  pkg: OoxmlPackage,
  owner: string,
  media: readonly DrawingImageMedia[]
): OoxmlPackage {
  return media.reduce(
    (next, entry) =>
      entry.photo
        ? withoutOrphanedObjectParts(next, owner, [entry])
        : cleanupOrphanImageMedia(next, owner, entry.partName, entry.relationshipId),
    pkg
  );
}
