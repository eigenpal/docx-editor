/**
 * The final section's properties of a document body: ECMA-376 Part 1 §17.6.17 (`sectPr`,
 * `CT_SectPr`). `CT_Body` holds its block content, then at most one `w:sectPr` as its last
 * child.
 *
 * A body with no `w:sectPr` gets one when an edit writes the last section's properties. Two
 * collaborators who make such an edit at the same time each add one, and every replica keeps
 * both, as the shared list merges them. A block that one collaborator adds at the end of the
 * body can also land after the `w:sectPr` that another adds there. The replicas keep that
 * order, and the reader and the serializer repair it: the body keeps its first `w:sectPr`,
 * which layout, header and footer references, and page setup all read, after its other
 * children.
 */
import { WML_NAMESPACE_URI, type OoxmlNode } from './ooxml-tree.ts';

const isFinalSection = (node: OoxmlNode): boolean =>
  node.kind !== 'textValue' &&
  node.namespaceUri === WML_NAMESPACE_URI &&
  node.localName === 'sectPr';

/**
 * The children of a WML `w:body` with one `w:sectPr`, the first, after every other element, or
 * `children` itself when the body already ends that way. Text between elements is not content
 * of a body, so it does not count as a child after the `w:sectPr`.
 */
export function bodyWithOneFinalSection(children: readonly OoxmlNode[]): readonly OoxmlNode[] {
  let first = -1;
  let count = 0;
  let lastElement = -1;
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]!;
    if (child.kind === 'textValue') continue;
    lastElement = index;
    if (!isFinalSection(child)) continue;
    count += 1;
    if (first < 0) first = index;
  }
  if (count === 0 || (count === 1 && first === lastElement)) return children;
  return [...children.filter((child) => !isFinalSection(child)), children[first]!];
}
