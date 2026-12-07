// The columns of a pasted paragraph over a cell rectangle (`w:tc`, CT_Tc, ECMA-376 Part 1
// §17.4.65).
//
// A tab character (`w:tab`, CT_Empty, §17.3.3.32) in the run content of a paragraph (`w:p`,
// §17.3.1.22) starts the next column, as a tab does in pasted plain text. So does a literal
// tab character in run text (`w:t`, §17.3.3.31), which preformatted HTML can produce. Each column is a
// copy of the paragraph that holds only the content between two tabs, with the paragraph and
// run properties kept, so each part keeps its own run formatting.
//
// A tab splits the run (`w:r`, §17.3.2.25) that holds it and the containers around that run:
// a hyperlink (`w:hyperlink`, §17.16.22), an insertion (`w:ins`, §17.13.5.18), or a move
// destination (`w:moveTo`, §17.13.5.25). A tab in deleted content (`w:del` §17.13.5.14,
// `w:moveFrom` §17.13.5.22) or in another container is not visible text and splits nothing.
// A paragraph with a field (`w:fldChar` §17.16.18, `w:fldSimple` §17.16.19) stays one column,
// so no cell takes part of a field.

import type { OoxmlNode } from '../package/ooxml-tree.ts';

/** Containers that a tab in their run content splits. */
const SPLIT_KINDS = new Set<OoxmlNode['kind']>([
  'run',
  'hyperlink',
  'revisionInsert',
  'revisionMoveTo',
]);

/** Children that each part of a split container keeps. */
const PROPERTY_KINDS = new Set<OoxmlNode['kind']>(['paragraphProperties', 'runProperties']);

/** Whether a `w:t` holds a literal tab character, as text from preformatted HTML can. */
function textHoldsTab(node: OoxmlNode): boolean {
  return (
    node.kind === 'text' &&
    node.children.some((child) => child.kind === 'textValue' && child.value.includes('\t'))
  );
}

function holdsSplittingTab(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  if (node.kind === 'run') {
    return node.children.some((child) => child.kind === 'tab' || textHoldsTab(child));
  }
  return (
    SPLIT_KINDS.has(node.kind) &&
    node.children.some((child) => child.kind !== 'textValue' && holdsSplittingTab(child))
  );
}

function holdsField(node: OoxmlNode): boolean {
  const pending: OoxmlNode[] = [node];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (next.kind === 'fldChar' || next.kind === 'fldSimple') return true;
    if (next.kind !== 'textValue') for (const child of next.children) pending.push(child);
  }
  return false;
}

/** Whether a node holds content besides its properties. */
function holdsContent(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' && node.children.some((child) => !PROPERTY_KINDS.has(child.kind))
  );
}

/** The parts of a paragraph or split container between its tabs, in order. */
function splitAtTabs(node: Exclude<OoxmlNode, { kind: 'textValue' }>): OoxmlNode[] {
  const properties = node.children.filter((child) => PROPERTY_KINDS.has(child.kind));
  const parts: OoxmlNode[][] = [[]];
  for (const child of node.children) {
    if (PROPERTY_KINDS.has(child.kind)) continue;
    if (node.kind === 'run' && child.kind === 'tab') {
      parts.push([]);
    } else if (node.kind === 'run' && child.kind === 'text' && textHoldsTab(child)) {
      const value = child.children.map((text) => (text.kind === 'textValue' ? text.value : ''));
      value
        .join('')
        .split('\t')
        .forEach((piece, index) => {
          if (index > 0) parts.push([]);
          if (piece.length === 0) return;
          const textValue = { ...child.children[0]!, value: piece };
          parts[parts.length - 1]!.push({ ...child, children: [textValue] } as OoxmlNode);
        });
    } else if (child.kind !== 'textValue' && holdsSplittingTab(child)) {
      splitAtTabs(child).forEach((part, index) => {
        if (index > 0) parts.push([]);
        if (holdsContent(part)) parts[parts.length - 1]!.push(part);
      });
    } else {
      parts[parts.length - 1]!.push(child);
    }
  }
  return parts.map(
    (children) => ({ ...node, children: [...properties, ...children] }) as OoxmlNode
  );
}

/**
 * The columns of a paragraph: one copy per part between its tabs, or the paragraph itself
 * when it holds no splitting tab or holds a field.
 */
export function paragraphColumns(paragraph: OoxmlNode): readonly OoxmlNode[] {
  if (paragraph.kind !== 'paragraph') return [paragraph];
  if (!paragraph.children.some(holdsSplittingTab) || holdsField(paragraph)) return [paragraph];
  return splitAtTabs(paragraph);
}

/** An empty copy of a paragraph, for a column that a shorter row does not reach. */
export function emptyColumnOf(paragraph: OoxmlNode): OoxmlNode {
  if (paragraph.kind === 'textValue') return paragraph;
  return {
    ...paragraph,
    children: paragraph.children.filter((child) => child.kind === 'paragraphProperties'),
  } as OoxmlNode;
}
