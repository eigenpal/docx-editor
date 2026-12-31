// Other versions of an image that a blip keeps in its extensions.
//
// `a:blip` (CT_Blip, ECMA-376 Part 1, 20.1.8.13) names its image with `r:embed` or `r:link`. Its
// `a:extLst` (CT_OfficeArtExtensionList, 20.1.2.2.15) can hold an `a:ext` (20.1.2.2.14) with
// another version of the same image, such as an SVG or the source of an artistic effect. An
// application that reads the extension shows that version, so it must go when the image changes.

import { RELATIONSHIPS_NAMESPACE_URI } from './ooxml-shared.ts';
import { DRAWINGML_MAIN_NAMESPACE_URI, type OoxmlElement, type OoxmlNode } from './ooxml-tree.ts';

/** The deepest element of an extension that a search reads. Deeper content counts as a version. */
const MAX_EXTENSION_DEPTH = 16;

function namesAnotherPart(node: OoxmlNode, depth = 0): boolean {
  if (node.kind === 'textValue') return false;
  if (depth > MAX_EXTENSION_DEPTH || node.localName === 'svgBlip') return true;
  return (
    node.attributes.some((entry) => entry.namespaceUri === RELATIONSHIPS_NAMESPACE_URI) ||
    node.children.some((child) => namesAnotherPart(child, depth + 1))
  );
}

/** Whether `node` is the `a:extLst` of a DrawingML element. */
const isExtensionList = (node: OoxmlNode): node is OoxmlElement =>
  node.kind !== 'textValue' &&
  node.namespaceUri === DRAWINGML_MAIN_NAMESPACE_URI &&
  node.localName === 'extLst';

const isBlip = (node: OoxmlElement): boolean =>
  node.namespaceUri === DRAWINGML_MAIN_NAMESPACE_URI && node.localName === 'blip';

/**
 * The children of `node` without the extensions that show another version of its image, or the
 * same array when there are none. Only an `a:blip` has such extensions. Other extensions stay,
 * and an `a:extLst` that becomes empty goes.
 */
export function childrenWithoutImageVersions(node: OoxmlElement): readonly OoxmlNode[] {
  if (!isBlip(node)) return node.children;
  let changed = false;
  const children = node.children.flatMap((child): OoxmlNode[] => {
    if (!isExtensionList(child)) return [child];
    const kept = child.children.filter((extension) => !namesAnotherPart(extension));
    if (kept.length === child.children.length) return [child];
    changed = true;
    const holdsExtension = kept.some((entry) => entry.kind !== 'textValue');
    return holdsExtension ? [{ ...child, children: kept } as OoxmlElement] : [];
  });
  return changed ? children : node.children;
}
