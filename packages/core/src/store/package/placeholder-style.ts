// The character style of placeholder text, as one document names it.
//
// A prompt (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39) has the built-in character style
// "Placeholder Text". The name (`w:name`, CT_String, §17.7.4.9) is the same in every document. The
// `w:styleId` (CT_Style, §17.7.4.17) is not: a localized application writes its own.

import { createRecentRootCache } from '../store/recent-root-cache.ts';
import { MAX_DEFAULT_STYLE_CANDIDATES } from './default-paragraph-style.ts';
import { stylesPartOf } from './ooxml-indexes.ts';
import type { OoxmlPackage } from './ooxml-package.ts';
import { WML_NAMESPACE_URI } from './ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import { validStyleId } from './run-defaults.ts';

/** The usual id of the style, and the one that prompts take when no style has the name. */
export const DEFAULT_PLACEHOLDER_STYLE_ID = 'PlaceholderText';

const PLACEHOLDER_STYLE_NAME = 'placeholder text';
const byRoot = createRecentRootCache<string>(8);

function wmlChildren(node: OoxmlElement, localName: string): OoxmlElement[] {
  return (node.children as readonly OoxmlNode[]).filter(
    (child): child is OoxmlElement =>
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === localName
  );
}

function attributeOf(node: OoxmlElement | undefined, localName: string): string | undefined {
  return node?.attributes.find((attribute) => attribute.localName === localName)?.value;
}

function findStyleId(root: OoxmlElement): string {
  for (const style of wmlChildren(root, 'style').slice(0, MAX_DEFAULT_STYLE_CANDIDATES)) {
    if (attributeOf(style, 'type') !== 'character') continue;
    const name = attributeOf(wmlChildren(style, 'name')[0], 'val');
    if (name === undefined || name.length > 128) continue;
    if (name.trim().toLowerCase() !== PLACEHOLDER_STYLE_NAME) continue;
    const id = validStyleId(attributeOf(style, 'styleId'));
    if (id) return id;
  }
  return DEFAULT_PLACEHOLDER_STYLE_ID;
}

/** The id of the "Placeholder Text" character style in `pkg`. Read once per styles root. */
export function placeholderStyleIdOf(pkg: OoxmlPackage): string {
  const root = stylesPartOf(pkg)?.root;
  if (!root) return DEFAULT_PLACEHOLDER_STYLE_ID;
  let id = byRoot.get(root);
  if (id === undefined) {
    id = findStyleId(root);
    byRoot.set(root, id);
  }
  return id;
}

/** Whether `id` names the placeholder style: `known`, or the usual id. */
export function isPlaceholderStyleId(id: string | undefined, known: string | undefined): boolean {
  return id !== undefined && (id === known || id === DEFAULT_PLACEHOLDER_STYLE_ID);
}
