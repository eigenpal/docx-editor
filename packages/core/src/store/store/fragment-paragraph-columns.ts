// The columns of a pasted paragraph over a cell rectangle (`w:tc`, CT_Tc, ECMA-376 Part 1
// §17.4.65).
//
// A tab character (`w:tab`, CT_Empty, §17.3.3.32) in the run content of a paragraph (`w:p`,
// §17.3.1.22) starts the next column, as a tab does in pasted plain text. So does a literal
// tab character in run text (`w:t`, §17.3.3.31), which preformatted HTML can produce. Each
// column is a copy of the paragraph that holds only the content between two tabs, with the
// paragraph and run properties kept, so each part keeps its own run formatting.
//
// A tab splits the run (`w:r`, §17.3.2.25) that holds it and the containers around that run:
// a hyperlink (`w:hyperlink`, §17.16.22), an insertion (`w:ins`, §17.13.5.18), a move
// destination (`w:moveTo`, §17.13.5.25), a smart tag (`w:smartTag`, §17.5.1.9), inline custom
// XML (`w:customXml`, §17.5.1.3), or a bidirectional wrapper (`w:dir` §17.3.2.8, `w:bdo`
// §17.3.2.3). A tab in deleted content (`w:del` §17.13.5.14, `w:moveFrom` §17.13.5.22) is not
// visible text and splits nothing. Nor does a tab inside a field (`w:fldChar` §17.16.18,
// `w:fldSimple` §17.16.19): a field always lands whole in one cell.

import type { OoxmlNode } from '../package/ooxml-tree.ts';

/** Containers that a tab in their run content splits. */
const SPLIT_KINDS = new Set<OoxmlNode['kind']>([
  'run',
  'hyperlink',
  'revisionInsert',
  'revisionMoveTo',
]);
/** Containers without a typed kind that a tab in their run content splits. */
const SPLIT_NAMES = new Set(['smartTag', 'customXml', 'dir', 'bdo']);

/** Children that each part of a split container keeps. */
const PROPERTY_KINDS = new Set<OoxmlNode['kind']>(['paragraphProperties', 'runProperties']);
const PROPERTY_NAMES = new Set(['smartTagPr', 'customXmlPr']);

function isSplitContainer(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  return SPLIT_KINDS.has(node.kind) || (node.kind === 'generic' && SPLIT_NAMES.has(node.localName));
}

function isProperty(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  return (
    PROPERTY_KINDS.has(node.kind) || (node.kind === 'generic' && PROPERTY_NAMES.has(node.localName))
  );
}

/** How deep the walk is inside complex fields, from the `w:fldChar` marks it passed. */
interface FieldDepth {
  depth: number;
}

function passFieldMarks(node: OoxmlNode, fields: FieldDepth): void {
  const pending: OoxmlNode[] = [node];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (next.kind === 'textValue') continue;
    if (next.kind === 'fldChar') {
      const type = next.attributes.find((entry) => entry.localName === 'fldCharType')?.value;
      if (type === 'begin') fields.depth += 1;
      else if (type === 'end') fields.depth = Math.max(0, fields.depth - 1);
    }
    // Reverse, so a stack walks the marks in document order.
    for (let index = next.children.length - 1; index >= 0; index -= 1) {
      pending.push(next.children[index]!);
    }
  }
}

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
    isSplitContainer(node) &&
    node.children.some((child) => child.kind !== 'textValue' && holdsSplittingTab(child))
  );
}

/** Whether a node holds content besides its properties. */
function holdsContent(node: OoxmlNode): boolean {
  return node.kind !== 'textValue' && node.children.some((child) => !isProperty(child));
}

/** The parts of a paragraph or split container between its tabs, in order. */
function splitAtTabs(
  node: Exclude<OoxmlNode, { kind: 'textValue' }>,
  fields: FieldDepth
): OoxmlNode[] {
  const properties = node.children.filter(isProperty);
  const parts: OoxmlNode[][] = [[]];
  const inField = () => fields.depth > 0;
  for (const child of node.children) {
    if (isProperty(child)) continue;
    if (node.kind === 'run' && child.kind === 'tab' && !inField()) {
      parts.push([]);
    } else if (node.kind === 'run' && child.kind === 'text' && textHoldsTab(child) && !inField()) {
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
    } else if (child.kind !== 'textValue' && isSplitContainer(child) && holdsSplittingTab(child)) {
      splitAtTabs(child, fields).forEach((part, index) => {
        if (index > 0) parts.push([]);
        if (holdsContent(part)) parts[parts.length - 1]!.push(part);
      });
    } else {
      passFieldMarks(child, fields);
      parts[parts.length - 1]!.push(child);
    }
  }
  return parts.map(
    (children) => ({ ...node, children: [...properties, ...children] }) as OoxmlNode
  );
}

/**
 * The columns of a paragraph: one copy per part between its tabs, or the paragraph itself
 * when it holds no tab that splits.
 */
export function paragraphColumns(paragraph: OoxmlNode): readonly OoxmlNode[] {
  if (paragraph.kind !== 'paragraph') return [paragraph];
  if (!paragraph.children.some(holdsSplittingTab)) return [paragraph];
  return splitAtTabs(paragraph, { depth: 0 });
}

/** An empty copy of a paragraph, for a column that a shorter row does not reach. */
export function emptyColumnOf(paragraph: OoxmlNode): OoxmlNode {
  if (paragraph.kind === 'textValue') return paragraph;
  return {
    ...paragraph,
    children: paragraph.children.filter((child) => child.kind === 'paragraphProperties'),
  } as OoxmlNode;
}
