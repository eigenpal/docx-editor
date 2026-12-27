// Shared sanitized hyperlink projection for body and secondary stories.

import {
  hyperlinkTargetOf,
  relationshipTargetIn,
  type DocumentProperties,
  type HeadlessDocumentView,
  type OoxmlNode,
} from '@docx-editor.dev/core/store';
import {
  relationshipTargetAmong,
  type RelationshipLists,
} from '../store/package/hyperlink-part.ts';
import type { HyperlinkProjector } from './field-projection.ts';
import {
  createStoryProjectionDependencies,
  type StoryProjectionDependencies,
} from './text-projection-epoch.ts';

const MAX_MEMOIZED_PART_PROJECTORS = 512;

function projector(
  resolveRelationship: Parameters<typeof hyperlinkTargetOf>[1]
): HyperlinkProjector {
  return (link) => {
    if (link.kind === 'textValue') return null;
    const target = hyperlinkTargetOf(link, resolveRelationship);
    return {
      id: link.id,
      kind: target.kind,
      href: target.href,
      ...(target.anchor !== undefined ? { anchor: target.anchor } : {}),
      ...(target.tooltip !== undefined ? { tooltip: target.tooltip } : {}),
    };
  };
}

/**
 * Sanitized projectors paired with the cache identities required to use them safely.
 *
 * Keep this object intact when passing it to a document composition helper. Projected text and
 * its dependency tokens are one contract: accepting either half independently permits stale
 * paragraph caches after relationship- or property-only revisions.
 * @public
 */
export interface DocumentLinkProjectors extends StoryProjectionDependencies {
  readonly projectLink: HyperlinkProjector;
  readonly projectLinkForPart: (partName: string) => HyperlinkProjector;
}

/** Sanitized body and per-part link projectors over one neutral document view. @public */
export function createDocumentLinkProjectors(view: HeadlessDocumentView): DocumentLinkProjectors {
  const projectLink = projector((relationshipId) => view.relationshipTarget(relationshipId));
  const projectorsByPart = new Map<string, HyperlinkProjector>();
  const projectLinkForPart = (partName: string): HyperlinkProjector => {
    const cached = projectorsByPart.get(partName);
    if (cached) return cached;
    const created = projector((relationshipId) =>
      relationshipTargetIn(view.currentPackage(), partName, relationshipId)
    );
    // Avoid unbounded retention if a public caller supplies arbitrary owner names. Package
    // parsing caps real part counts; uncached projectors remain fully correct past this bound.
    if (projectorsByPart.size < MAX_MEMOIZED_PART_PROJECTORS) {
      projectorsByPart.set(partName, created);
    }
    return created;
  };
  const dependencies = createStoryProjectionDependencies(view, projectLinkForPart);
  const projectors: DocumentLinkProjectors = Object.freeze({
    projectLink,
    projectLinkForPart,
    ...dependencies,
  });
  const settled = new Map<string, { readonly epoch: string; readonly part: PartProjection }>();
  settledProjections.set(projectors, (partName) => {
    const epoch = dependencies.epochForPart(partName);
    const known = settled.get(partName);
    if (known?.epoch === epoch) return known.part;
    const { relationships, externalTargets } = view.currentPackage();
    const own = new Map([[partName, relationships.get(partName) ?? []]]);
    const part = partProjectionOver(
      partName,
      { relationships: own, externalTargets },
      view.documentProperties()
    );
    if (known || settled.size < MAX_MEMOIZED_PART_PROJECTORS)
      settled.set(partName, { epoch, part });
    return part;
  });
  return projectors;
}

/** The link and property projection of one part. */
export interface PartProjection {
  readonly projectLink: HyperlinkProjector;
  readonly tokenForParagraph: (paragraph: OoxmlNode) => string;
  readonly tokenForTable: (table: OoxmlNode) => string;
}

const settledProjections = new WeakMap<
  DocumentLinkProjectors,
  (partName: string) => PartProjection
>();

/** Made at module level, so it keeps the part's relationships and properties and not the view. */
function partProjectionOver(
  partName: string,
  lists: RelationshipLists,
  properties: DocumentProperties
): PartProjection {
  const projectLink = projector((relationshipId) =>
    relationshipTargetAmong(lists, partName, relationshipId)
  );
  return partProjectionFrom(partName, projectLink, {
    ...createStoryProjectionDependencies(
      {
        packageRevision: () => 0,
        currentPackage: () => lists,
        documentProperties: () => properties,
      },
      () => projectLink
    ),
  });
}

function partProjectionFrom(
  partName: string,
  projectLink: HyperlinkProjector,
  tokens: StoryProjectionDependencies
): PartProjection {
  return {
    projectLink,
    tokenForParagraph: (paragraph) => tokens.tokenForParagraphForPart(partName, paragraph),
    tokenForTable: (table) => tokens.tokenForTableForPart(partName, table),
  };
}

/**
 * The projection of `partName` as its relationships and the document properties are now, without
 * the view. It gives the same links and tokens as `projectors` until `epochForPart` moves. A
 * header or footer story keeps it, because a story can be laid out for another page after its
 * document closed. Projectors that a host made itself are used as they are.
 */
export function settledPartProjection(
  projectors: DocumentLinkProjectors,
  partName: string
): PartProjection {
  return (
    settledProjections.get(projectors)?.(partName) ??
    partProjectionFrom(partName, projectors.projectLinkForPart(partName), projectors)
  );
}
