import {
  NESTED_PARAGRAPH,
  paragraphContentFlags,
} from '../store/package/paragraph-content-flags.ts';
import type { OoxmlElement, OoxmlNode } from '../store/package/ooxml-tree.ts';
import { createFontFamilyTreeCache } from '../layout/font-family-tree-cache.ts';

const ids = new WeakMap<OoxmlElement, string>();
let nextId = 0;
// w:pPr (CT_PPr, ECMA-376 Part 1, 17.3.1.26) identifies the marker's inputs.
function propertyId(node: OoxmlElement): string {
  let id = ids.get(node);
  if (!id) {
    id = String(++nextId);
    ids.set(node, id);
  }
  return id;
}

/** The input of every paragraph without a w:pPr: its default style. */
const DEFAULT_PARAGRAPH = 'default-paragraph';

const scan = createFontFamilyTreeCache((node) => {
  if (node.kind === 'paragraphProperties') return { families: [propertyId(node)], children: [] };
  if (node.kind !== 'paragraph') return;
  const props = node.children.find((child) => child.kind === 'paragraphProperties');
  if (!(paragraphContentFlags(node) & NESTED_PARAGRAPH))
    return { families: [props ? propertyId(props) : DEFAULT_PARAGRAPH], children: [] };
  if (!props) return { families: [DEFAULT_PARAGRAPH] };
});

/** Marker faces depend on paragraph properties and global definitions, not text or counters. */
export function numberingFontInputs(roots: readonly OoxmlElement[]): readonly string[] {
  return scan(roots, { key: '' });
}

const isElement = (node: OoxmlNode): node is OoxmlElement => node.kind !== 'textValue';

/** Whether a paragraph without a w:pPr is under one of `roots`. */
function holdsDefaultParagraph(roots: readonly OoxmlNode[]): boolean {
  const pending = [...roots].reverse();
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (!isElement(node) || node.kind === 'paragraphProperties') continue;
    if (node.kind === 'paragraph') {
      if (!node.children.some((child) => child.kind === 'paragraphProperties')) return true;
      if (!(paragraphContentFlags(node) & NESTED_PARAGRAPH)) continue;
    }
    for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]!);
  }
  return false;
}

/**
 * Whether {@link numberingFontInputs} answers the same for `before` and `after`, read from what
 * an edit changed. Both share every node the edit left alone, so opening a document and typing
 * in it read no other block. An edit that moves blocks can answer false for equal inputs.
 */
export function sameNumberingFontInputs(
  before: readonly OoxmlElement[],
  after: readonly OoxmlElement[]
): boolean {
  /** Whether a paragraph without a w:pPr came or went. */
  let defaults = false;
  const sameLists = (old: readonly OoxmlNode[], next: readonly OoxmlNode[]): boolean => {
    if (old === next) return true;
    let from = 0;
    let oldEnd = old.length;
    let nextEnd = next.length;
    while (from < oldEnd && from < nextEnd && old[from] === next[from]) from++;
    while (from < oldEnd && from < nextEnd && old[oldEnd - 1] === next[nextEnd - 1]) {
      oldEnd--;
      nextEnd--;
    }
    if (oldEnd === nextEnd) {
      for (let i = from; i < oldEnd; i++) if (!sameNodes(old[i]!, next[i]!)) return false;
      return true;
    }
    const gone = numberingFontInputs(old.slice(from, oldEnd).filter(isElement));
    const come = numberingFontInputs(next.slice(from, nextEnd).filter(isElement));
    if (gone.includes(DEFAULT_PARAGRAPH) !== come.includes(DEFAULT_PARAGRAPH)) defaults = true;
    const kept = come.filter((input) => input !== DEFAULT_PARAGRAPH);
    let at = 0;
    for (const input of gone) if (input !== DEFAULT_PARAGRAPH && input !== kept[at++]) return false;
    return at === kept.length;
  };
  const sameNodes = (old: OoxmlNode, next: OoxmlNode): boolean => {
    if (old === next) return true;
    if (!isElement(old) || !isElement(next)) return !isElement(old) && !isElement(next);
    if (old.kind !== next.kind || old.kind === 'paragraphProperties') return false;
    if (old.kind === 'paragraph') {
      const oldOwn = old.children.find((child) => child.kind === 'paragraphProperties');
      const nextOwn = next.children.find((child) => child.kind === 'paragraphProperties');
      if (oldOwn !== nextOwn) return false;
      if (!((paragraphContentFlags(old) | paragraphContentFlags(next)) & NESTED_PARAGRAPH))
        return true;
    }
    return sameLists(old.children, next.children);
  };
  if (!sameLists(before, after)) return false;
  return !defaults || holdsDefaultParagraph(before) === holdsDefaultParagraph(after);
}
