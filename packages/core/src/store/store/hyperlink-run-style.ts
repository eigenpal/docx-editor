// Unlinking takes the link's character style off its runs.
//
// A new link marks its runs with the hyperlink character style (`w:rStyle`, CT_String,
// ECMA-376 §17.3.2.29), so the text shows the link color and underline. That style says
// "this text is a link". When the link (`w:hyperlink`, CT_Hyperlink, §17.16.22) goes, the
// style goes with it, or the text keeps looking like a link. Direct formatting in the run
// properties (`w:rPr`, §17.3.2.28) and any other character style stay.

import { MAX_INLINE_CONTAINER_DEPTH } from '../package/ooxml-shared.ts';
import { WML_NAMESPACE_URI, type OoxmlNode } from '../package/ooxml-tree.ts';
import { runPropertiesNodeOf } from './tree-op-nodes.ts';

function namesStyle(child: OoxmlNode, styleIds: ReadonlySet<string>): boolean {
  if (child.kind === 'textValue') return false;
  if (child.localName !== 'rStyle' || child.namespaceUri !== WML_NAMESPACE_URI) return false;
  const value = child.attributes.find((attribute) => attribute.localName === 'val')?.value;
  return value !== undefined && styleIds.has(value);
}

/**
 * `node` without a `w:rStyle` that names one of `styleIds`, on each run inside it: in
 * revision wrappers, inline content controls, and simple fields too. A nested link keeps its
 * own style, because it stays a link. A run whose `w:rPr` holds nothing else loses the empty
 * `w:rPr` too. Nodes keep their ids.
 */
export function withoutCharacterStyles(
  node: OoxmlNode,
  styleIds: ReadonlySet<string>,
  depth = 0
): OoxmlNode {
  if (styleIds.size === 0 || depth >= MAX_INLINE_CONTAINER_DEPTH) return node;
  if (node.kind === 'textValue' || node.kind === 'hyperlink') return node;
  // A wrapper is not a run: the style is on the runs inside it.
  if (node.kind !== 'run') {
    const children = node.children.map((child) =>
      withoutCharacterStyles(child, styleIds, depth + 1)
    );
    return children.every((child, index) => child === node.children[index])
      ? node
      : ({ ...node, children } as OoxmlNode);
  }
  const rPr = runPropertiesNodeOf(node);
  if (!rPr || !rPr.children.some((child) => namesStyle(child, styleIds))) return node;
  const kept = rPr.children.filter((child) => !namesStyle(child, styleIds));
  const children =
    kept.length === 0
      ? node.children.filter((child) => child.id !== rPr.id)
      : node.children.map((child) =>
          child.id === rPr.id ? ({ ...rPr, children: kept } as OoxmlNode) : child
        );
  return { ...node, children } as OoxmlNode;
}
