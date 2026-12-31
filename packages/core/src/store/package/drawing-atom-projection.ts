import {
  createDrawingRelationshipResolver,
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  DEFAULT_SUPPORTED_MC_REQUIRES,
  indexInlineDrawingProjectionsInPart,
  projectDrawing,
  type DrawingProjection,
} from './drawing-projection.ts';
import { namespaceScopeForNode } from './drawing-projection-walk.ts';
import { outerNamespaceScope } from './omml-align-ids.ts';
import { packageDrawingProjectionContext } from './drawing-projection-context.ts';
import type { OoxmlPackage } from './ooxml-package.ts';
import type { OoxmlDrawingNode, OoxmlPart } from './ooxml-tree.ts';
import { createRecentRootCache } from '../store/recent-root-cache.ts';

const indexes = createRecentRootCache<ReadonlyMap<string, DrawingProjection>>(16);
const packageIndexes = createRecentRootCache<{
  readonly pkg: OoxmlPackage;
  readonly index: ReadonlyMap<string, DrawingProjection>;
}>(16);

/**
 * Resolve the selected compatibility branch of a run-level drawing atom.
 *
 * Pass the package the part belongs to whenever it is at hand. A shape whose paint comes from
 * the theme or a shape style projects only with the package's theme and styles; without them
 * the atom resolves to its read-only fallback branch.
 */
export function drawingAtomProjection(
  part: OoxmlPart,
  atomId: string,
  pkg?: OoxmlPackage
): DrawingProjection | null {
  if (pkg) {
    let entry = packageIndexes.get(part.root);
    if (!entry || entry.pkg !== pkg) {
      entry = {
        pkg,
        index: indexInlineDrawingProjectionsInPart(
          part,
          packageDrawingProjectionContext(pkg, part.name)
        ),
      };
      packageIndexes.set(part.root, entry);
    }
    return entry.index.get(atomId) ?? null;
  }
  let index = indexes.get(part.root);
  if (!index) {
    index = indexInlineDrawingProjectionsInPart(part);
    indexes.set(part.root, index);
  }
  return index.get(atomId) ?? null;
}

/**
 * The projection of the drawing `drawing` of `part`, with the relationships of `pkg`.
 * `mc:Choice/@Requires` (ECMA-376 Part 3, 7.6) names prefixes that an ancestor can declare, so
 * the walk starts from the namespaces in scope at the drawing.
 */
export function projectPackageDrawing(
  pkg: OoxmlPackage,
  part: OoxmlPart,
  drawing: OoxmlDrawingNode
): DrawingProjection | null {
  return projectDrawing(drawing, {
    ownerPartName: part.name,
    supportedMcRequires: DEFAULT_SUPPORTED_MC_REQUIRES,
    limits: DEFAULT_DRAWING_PROJECTION_LIMITS,
    resolveRelationship: createDrawingRelationshipResolver(pkg, part.name),
    namespaceScope: namespaceScopeForNode(outerNamespaceScope(part, drawing.id), drawing),
  });
}
