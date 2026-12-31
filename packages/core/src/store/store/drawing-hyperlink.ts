// The link of a drawing: `a:hlinkClick` (CT_Hyperlink, ECMA-376 Part 1 §21.1.2.3.5) in `wp:docPr`
// (CT_NonVisualDrawingProps, §20.4.2.5). Its target is a relationship of the part,
// and that relationship stays when the link changes or goes (see `hyperlink-part.ts`).

import { replaceNode } from '../package/ooxml-edit.ts';
import { withPart } from '../package/ooxml-package.ts';
import {
  DRAWINGML_MAIN_NAMESPACE_URI,
  RELATIONSHIPS_NAMESPACE_URI,
  WP_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
} from '../package/ooxml-tree.ts';
import { relAttr, setRelationshipAttribute } from './drawing-attributes.ts';
import { describedDrawingOf, withAnchor } from './tree-op-drawings.ts';
import type { TransactionContext } from './tree-store.ts';

function isHlinkClick(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' &&
    node.namespaceUri === DRAWINGML_MAIN_NAMESPACE_URI &&
    node.localName === 'hlinkClick'
  );
}

/** Typed or generic: a drawing in `mc:Choice` keeps its children generic. */
function docPrOf(anchor: OoxmlElement): OoxmlElement | null {
  for (const child of anchor.children) {
    if (child.kind === 'textValue') continue;
    if (child.namespaceUri === WP_NAMESPACE_URI && child.localName === 'docPr') return child;
  }
  return null;
}

function linkOf(docPr: OoxmlElement): OoxmlElement | null {
  for (const child of docPr.children)
    if (child.kind !== 'textValue' && isHlinkClick(child)) return child;
  return null;
}

/**
 * `link` with `relationshipId` as its target. A reference that is there keeps its prefix. A new
 * one binds `r:` on the element, because a document can bind it only inside the picture.
 */
function withLinkTarget(link: OoxmlElement, relationshipId: string): OoxmlElement {
  const bound = link.attributes.some(
    ({ namespaceUri }) => namespaceUri === RELATIONSHIPS_NAMESPACE_URI
  );
  const bindings = link.namespaceBindings ?? [];
  return {
    ...link,
    attributes: setRelationshipAttribute(link.attributes, 'id', relationshipId),
    ...(bound
      ? {}
      : {
          namespaceBindings: [
            ...bindings.filter(({ prefix }) => prefix !== 'r'),
            { prefix: 'r', namespaceUri: RELATIONSHIPS_NAMESPACE_URI },
          ],
        }),
  } as OoxmlElement;
}

function newLink(docPr: OoxmlElement, relationshipId: string): OoxmlElement {
  return {
    id: `${docPr.id}#hlink`,
    kind: 'generic',
    namespaceUri: DRAWINGML_MAIN_NAMESPACE_URI,
    localName: 'hlinkClick',
    prefix: 'a',
    // Declared here: a story often binds `a:` and `r:` only in `a:graphic`, which docPr precedes.
    namespaceBindings: [
      { prefix: 'a', namespaceUri: DRAWINGML_MAIN_NAMESPACE_URI },
      { prefix: 'r', namespaceUri: RELATIONSHIPS_NAMESPACE_URI },
    ],
    attributes: [relAttr('id', relationshipId)],
    children: [],
  } as OoxmlElement;
}

function withHyperlink(anchor: OoxmlElement, relationshipId: string | null): OoxmlElement {
  const docPr = docPrOf(anchor);
  if (!docPr) return anchor;
  let children: readonly OoxmlNode[];
  if (relationshipId === null) {
    children = docPr.children.filter((child) => !isHlinkClick(child));
  } else if (linkOf(docPr)) {
    children = docPr.children.map((child) =>
      child.kind !== 'textValue' && isHlinkClick(child)
        ? withLinkTarget(child, relationshipId)
        : child
    );
  } else {
    // CT_NonVisualDrawingProps is a sequence: `hlinkClick`, `hlinkHover`, `extLst`.
    children = [newLink(docPr, relationshipId), ...docPr.children];
  }
  const updated = { ...docPr, children } as OoxmlElement;
  return {
    ...anchor,
    children: anchor.children.map((child) => (child.id === docPr.id ? updated : child)),
  } as OoxmlElement;
}

/** Package-transaction helper: set or clear the link of a drawing. */
export function applyDrawingHyperlinkRel(
  ctx: TransactionContext,
  ownerPartName: string,
  drawingNodeId: string,
  relationshipId: string | null
): boolean {
  let ok = false;
  ctx.applyPackage((pkg) => {
    const part = pkg.parts.get(ownerPartName);
    const target = part && describedDrawingOf(part, drawingNodeId);
    if (!part || !target) return pkg;
    const updated = withAnchor(target.drawing, withHyperlink(target.anchor, relationshipId));
    const replaced = replaceNode(part, target.drawing.id, updated, { deferValidation: true });
    if (!replaced.ok) return pkg;
    ok = true;
    return withPart(pkg, replaced.part);
  });
  return ok;
}
