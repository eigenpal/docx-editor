// Styles that can hide text, read once per immutable w:styles root.
//
// w:vanish (CT_OnOff, ECMA-376 Part 1 §17.3.2.41), w:specVanish
// (§17.3.2.36) and w:webHidden (§17.3.2.44) can come from w:docDefaults
// (CT_DocDefaults, §17.7.5.1), from a w:style (CT_Style, §17.7.4.17) or
// from its w:basedOn chain (CT_String, §17.7.4.3). A w:pStyle (CT_String, §17.3.1.27) or w:rStyle
// (CT_String, §17.3.2.29) applies them without direct formatting (§17.7.2).
//
// The answer is conservative. Any of these elements counts, whatever its
// value, and so does every duplicate definition of a style id. A default
// style that can hide text marks the whole part, because content without
// a style reference also takes it.

import { createRecentRootCache } from '../store/recent-root-cache.ts';
import { MAX_DEFAULT_STYLE_CANDIDATES, isNormalStyleName } from './default-paragraph-style.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';

/** Style ids, lowercased, that can hide text, or `all` for every paragraph and run. */
export interface HidingStyles {
  /** An interval in undo history keeps only this key, never the style set. */
  readonly key: symbol;
  readonly all: boolean;
  readonly ids: ReadonlySet<string>;
}

/** The answer for a part without hiding styles. Compare by identity. */
export const NO_HIDING_STYLES: HidingStyles = Object.freeze({
  key: Symbol(),
  all: false,
  ids: new Set<string>(),
});

const HIDING = new Set(['vanish', 'specVanish', 'webHidden']);
const byRoot = createRecentRootCache<HidingStyles>(8);

function attribute(node: OoxmlElement, localName: string): string | undefined {
  return node.attributes.find((item) => item.localName === localName)?.value;
}

// Match local names as the layout style reader does, including generic elements.
function element(node: OoxmlNode): node is OoxmlElement {
  return node.kind !== 'textValue';
}

// An explicit stack: a styles part is file content, so do not recurse.
function hides(root: OoxmlElement): boolean {
  const stack: OoxmlNode[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.kind === 'textValue') continue;
    if (HIDING.has(node.localName)) return true;
    for (const child of node.children) stack.push(child);
  }
  return false;
}

/** The hiding styles of a w:styles root (CT_Styles, §17.7.4.18). */
export function hidingStylesOf(root: OoxmlElement | null): HidingStyles {
  if (!root) return NO_HIDING_STYLES;
  const known = byRoot.get(root);
  if (known) return known;
  let all = false;
  let count = 0;
  const ids = new Set<string>();
  const derived = new Map<string, string[]>();
  const defaults: string[] = [];
  for (const child of root.children) {
    if (!element(child)) continue;
    if (child.localName === 'docDefaults') {
      if (hides(child)) all = true;
      continue;
    }
    if (child.localName !== 'style') continue;
    // The layout reader stops after this many style definitions.
    if (++count > MAX_DEFAULT_STYLE_CANDIDATES) {
      all = true;
      break;
    }
    const id = attribute(child, 'styleId')?.toLowerCase();
    if (id === undefined) continue;
    let name: string | undefined;
    for (const item of child.children) {
      if (!element(item)) continue;
      if (item.localName === 'name') name ??= attribute(item, 'val');
      if (item.localName !== 'basedOn') continue;
      const parent = attribute(item, 'val')?.toLowerCase();
      if (parent === undefined) continue;
      const list = derived.get(parent);
      if (list) list.push(id);
      else derived.set(parent, [id]);
    }
    const flag = attribute(child, 'default');
    if (flag === '1' || flag === 'true' || flag === 'on' || isNormalStyleName(name))
      defaults.push(id);
    if (hides(child)) ids.add(id);
  }
  // Each id enters the queue once, so a w:basedOn loop ends.
  const queue = [...ids];
  while (queue.length) {
    for (const id of derived.get(queue.pop()!) ?? []) {
      if (ids.has(id)) continue;
      ids.add(id);
      queue.push(id);
    }
  }
  if (defaults.some((id) => ids.has(id))) all = true;
  const result = all || ids.size ? { key: Symbol(), all, ids } : NO_HIDING_STYLES;
  byRoot.set(root, result);
  return result;
}

/** Whether a w:pStyle or w:rStyle in this accepted subtree names a hiding style. */
export function referencesHidingStyle(node: OoxmlNode, styles: HidingStyles): boolean {
  if (node.kind === 'textValue' || node.kind === 'text') return false;
  if (node.localName === 'pStyle' || node.localName === 'rStyle') {
    const id = attribute(node, 'val')?.toLowerCase();
    return id !== undefined && styles.ids.has(id);
  }
  return node.children.some((child) => referencesHidingStyle(child, styles));
}
