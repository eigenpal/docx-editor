/**
 * The paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) a package write changed, for the split
 * tracker (`split-cut-tracker.ts`).
 *
 * A write that replaces nodes keeps every node it did not change, so the walk follows only the
 * nodes that differ by identity. It stops at each paragraph that differs and pairs it with its
 * old node. A changed node above the paragraphs that adds, removes, or reorders children, or a
 * walk past its budget, gives null: the write changed more than paragraph content.
 */
import type { OoxmlNode } from '../package/ooxml-tree.ts';
import { isParagraph } from './tree-op-segments.ts';

/** One paragraph a write changed: its node before and after the write. */
export interface ChangedParagraph {
  readonly id: string;
  readonly before: OoxmlNode;
  readonly after: OoxmlNode;
}

/** Nodes one walk visits, at most. */
const MAX_VISITED_NODES = 1 << 16;

/**
 * The paragraphs that differ between `before` and `after`, outermost first, or null when the
 * write changed the structure around them. A paragraph inside a changed paragraph, as in a
 * text box, is paired too, by its ID, so a caller can check each one.
 */
export function changedParagraphs(
  before: OoxmlNode,
  after: OoxmlNode
): readonly ChangedParagraph[] | null {
  const changed: ChangedParagraph[] = [];
  let visited = 0;
  const walk = (old: OoxmlNode, now: OoxmlNode): boolean => {
    if (old === now) return true;
    visited += 1;
    if (visited > MAX_VISITED_NODES || old.id !== now.id || old.kind !== now.kind) return false;
    if (isParagraph(old)) return pairParagraph(old, now);
    if (old.kind === 'textValue' || now.kind === 'textValue') return false;
    if (old.children.length !== now.children.length) return false;
    return old.children.every((child, index) => walk(child, now.children[index]!));
  };
  /** A changed paragraph, and each changed paragraph inside it, by ID. */
  const pairParagraph = (old: OoxmlNode, now: OoxmlNode): boolean => {
    const inner = new Map<string, OoxmlNode>();
    let count = 0;
    const collect = (node: OoxmlNode, into: (paragraph: OoxmlNode) => void): boolean => {
      if (node.kind === 'textValue') return true;
      for (const child of node.children) {
        count += 1;
        if (count > MAX_VISITED_NODES) return false;
        if (isParagraph(child)) into(child);
        if (!collect(child, into)) return false;
      }
      return true;
    };
    if (!collect(old, (paragraph) => inner.set(paragraph.id, paragraph))) return false;
    changed.push({ id: old.id, before: old, after: now });
    let pairedAll = true;
    const ok = collect(now, (paragraph) => {
      const previous = inner.get(paragraph.id);
      inner.delete(paragraph.id);
      if (previous === undefined) pairedAll = false;
      else if (previous !== paragraph) {
        changed.push({ id: paragraph.id, before: previous, after: paragraph });
      }
    });
    visited += count;
    return ok && pairedAll && inner.size === 0 && visited <= MAX_VISITED_NODES;
  };
  return walk(before, after) ? changed : null;
}
