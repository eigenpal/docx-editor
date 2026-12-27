// Delete one shape of a group, and the pictures only that shape shows, in one package undo unit.
//
// The op edits the group (`tree-op-group-member.ts`). A shape can fill itself with a picture
// (`a:blipFill`, CT_BlipFillProperties, ECMA-376 Part 1 §20.1.8.14) whose relationship the owner
// part holds, so the relationship and its image part go when nothing else names them, as a
// deleted picture's do.

import { cleanupOrphanImageMedia } from '../package/drawing-package-edit.ts';
import { resolveImageRelationship } from '../package/relationships.ts';
import { collectRelationshipIds } from './clipboard-fragment-closure.ts';
import { withoutGroupMember } from './tree-op-group-member.ts';
import {
  deleteImage,
  transactPackageImage,
  type ImageIntentResult,
} from './tree-package-images.ts';
import type { StoryScope, TreePackageStore } from './tree-package-store.ts';

/**
 * Delete a member of wpg:wgp (CT_WordprocessingGroup, ECMA-376 Part 1 §20.4.2.39).
 * Delete the whole w:drawing (CT_Drawing, §17.3.3.9) for its last member or a whole selection.
 */
export function deleteImageOrGroupMember(
  store: TreePackageStore,
  scope: StoryScope,
  drawingNodeId: string,
  memberNodeId?: string
): ImageIntentResult {
  if (!memberNodeId) return deleteImage(store, scope, drawingNodeId);
  const resolved = store.resolveStory(scope);
  if (!resolved.ok)
    return {
      ok: false,
      reason: resolved.reason,
      ...(resolved.detail ? { detail: resolved.detail } : {}),
    };
  const owner = resolved.story.partName;
  const pkg = store.currentPackage();
  const part = pkg.parts.get(owner);
  if (!part) return { ok: false, reason: 'unknown-drawing' };
  const planned = withoutGroupMember(part, drawingNodeId, memberNodeId);
  if (planned === 'last-member') return deleteImage(store, scope, drawingNodeId);
  if (typeof planned === 'string') return { ok: false, reason: 'invalidArgs', detail: planned };
  const ids = new Set<string>();
  collectRelationshipIds([planned.removed], ids);
  const media = [...ids].flatMap((id) => {
    const target = resolveImageRelationship(pkg.relationships.get(owner), owner, id);
    if (target.mode === 'missing') return [];
    return [{ id, partName: target.mode === 'internal' ? target.partName : null }];
  });
  return transactPackageImage(store, scope, (ctx, ownerPart) => {
    if (!ctx.apply({ op: 'deleteDrawingMember', drawingNodeId, memberNodeId })) return null;
    for (const { id, partName } of media)
      ctx.applyPackage((current) => cleanupOrphanImageMedia(current, ownerPart, partName, id));
    return drawingNodeId;
  });
}
