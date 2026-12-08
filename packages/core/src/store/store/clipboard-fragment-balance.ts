// Balance rules for the blocks a clipboard fragment carries: complex fields and bookmarks whose
// partner did not travel, and inline content controls that an edge trim changed. Split out of
// `clipboard-fragment-extract.ts`.

import type { OoxmlElement, OoxmlNode } from '../package/ooxml-tree.ts';
import { attributeValueOf } from './tree-op-nodes.ts';

function withChildren(node: OoxmlElement, children: readonly OoxmlNode[]): OoxmlElement {
  return { ...node, children } as OoxmlElement;
}

function isElementNode(node: OoxmlNode): node is OoxmlElement {
  return node.kind !== 'textValue';
}

/**
 * Keep complex fields balanced ACROSS the whole fragment (review finding 4). A field's
 * `begin` and `end` legally live in different paragraphs — a TOC field spans dozens — so
 * balance is judged over the travelling blocks in document order, not per sibling list.
 * A field cut at either edge drops its machinery (`w:fldChar`, `w:instrText`) and keeps
 * its cached result runs.
 */
export function balanceFieldsAcrossBlocks(blocks: readonly OoxmlNode[]): readonly OoxmlNode[] {
  interface FieldRun {
    readonly nodeId: string;
    readonly type: 'begin' | 'separate' | 'end' | 'instr';
  }
  const sequence: FieldRun[] = [];
  const scan = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'run') {
      for (const child of node.children) {
        if (child.kind === 'fldChar') {
          const type = attributeValueOf(child, 'fldCharType');
          sequence.push({
            nodeId: child.id,
            type: type === 'separate' || type === 'end' ? type : 'begin',
          });
        } else if (child.kind === 'instrText') {
          sequence.push({ nodeId: child.id, type: 'instr' });
        }
      }
      return;
    }
    for (const child of node.children) scan(child);
  };
  for (const block of blocks) scan(block);
  if (sequence.length === 0) return blocks;

  const drop = new Set<string>();
  const stack: Array<{ readonly beginId: string; separateId: string | null; instrIds: string[] }> =
    [];
  // Machinery seen at depth zero with no owning `begin` in the fragment — a field whose
  // begin was cut away. Its instructions drop; its result (after the free separate) stays.
  let freeSeparateId: string | null = null;
  let freeInstrIds: string[] = [];

  for (const run of sequence) {
    if (run.type === 'begin') {
      stack.push({ beginId: run.nodeId, separateId: null, instrIds: [] });
      continue;
    }
    if (run.type === 'separate') {
      const top = stack[stack.length - 1];
      if (top) top.separateId = run.nodeId;
      else freeSeparateId = run.nodeId;
      continue;
    }
    if (run.type === 'instr') {
      const top = stack[stack.length - 1];
      if (top) top.instrIds.push(run.nodeId);
      else if (freeSeparateId === null) freeInstrIds.push(run.nodeId);
      continue;
    }
    // end
    const top = stack.pop();
    if (top) continue; // matched — the whole field travels intact
    drop.add(run.nodeId);
    if (freeSeparateId !== null) drop.add(freeSeparateId);
    for (const id of freeInstrIds) drop.add(id);
    freeSeparateId = null;
    freeInstrIds = [];
  }
  // Unclosed begins: drop their machinery; result content after their separate stays.
  for (const open of stack) {
    drop.add(open.beginId);
    if (open.separateId !== null) drop.add(open.separateId);
    for (const id of open.instrIds) drop.add(id);
  }
  if (freeSeparateId !== null) drop.add(freeSeparateId);
  for (const id of freeInstrIds) drop.add(id);
  if (drop.size === 0) return blocks;

  const rebuild = (node: OoxmlNode): OoxmlNode | null => {
    if (node.kind === 'textValue') return node;
    if (drop.has(node.id)) return null;
    const children: OoxmlNode[] = [];
    let changed = false;
    for (const child of node.children) {
      const kept = rebuild(child);
      if (kept === null) {
        changed = true;
        continue;
      }
      if (kept !== child) changed = true;
      children.push(kept);
    }
    return changed ? withChildren(node, children) : node;
  };
  return blocks
    .map((block) => rebuild(block))
    .filter((block): block is OoxmlNode => block !== null);
}

/** Sum of addressable-ish text under a node — enough to detect an SDT the trim emptied. */
export function textishLength(node: OoxmlNode): number {
  if (node.kind === 'textValue') return node.value.length;
  let total = 0;
  for (const child of node.children) total += textishLength(child);
  return total;
}

/**
 * Inline-SDT edge rule (review finding 7): a control the trim emptied disappears; one the
 * trim shrank unwraps to its covered runs. Fully covered controls are untouched.
 */
export function resolveEdgeInlineSdts(
  paragraph: OoxmlElement,
  preTrimLengths: ReadonlyMap<string, number>
): OoxmlElement {
  const resolved: OoxmlNode[] = [];
  for (const child of paragraph.children) {
    if (child.kind !== 'contentControl') {
      resolved.push(child);
      continue;
    }
    const before = preTrimLengths.get(child.id);
    const after = textishLength(child);
    if (before === undefined || after >= before) {
      resolved.push(child);
      continue;
    }
    if (after === 0) continue;
    const content = child.children.find((inner) => inner.kind === 'contentControlContent');
    if (content && isElementNode(content)) resolved.push(...content.children);
    else resolved.push(child);
  }
  return withChildren(paragraph, resolved);
}

/** Drop bookmark markers whose partner did not travel (unbalanced starts and ends). */
export function balanceBookmarks(blocks: readonly OoxmlNode[]): readonly OoxmlNode[] {
  const startIds = new Set<string>();
  const endIds = new Set<string>();
  const scan = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'bookmarkStart') {
      const id = attributeValueOf(node, 'id');
      if (id !== undefined) startIds.add(id);
    }
    if (node.kind === 'bookmarkEnd') {
      const id = attributeValueOf(node, 'id');
      if (id !== undefined) endIds.add(id);
    }
    for (const child of node.children) scan(child);
  };
  for (const block of blocks) scan(block);

  const balanced = new Set([...startIds].filter((id) => endIds.has(id)));
  if (balanced.size === startIds.size && balanced.size === endIds.size) return blocks;

  const drop = (node: OoxmlNode): OoxmlNode | null => {
    if (node.kind === 'textValue') return node;
    if (node.kind === 'bookmarkStart' || node.kind === 'bookmarkEnd') {
      const id = attributeValueOf(node, 'id');
      return id !== undefined && balanced.has(id) ? node : null;
    }
    const children: OoxmlNode[] = [];
    let changed = false;
    for (const child of node.children) {
      const kept = drop(child);
      if (kept === null) {
        changed = true;
        continue;
      }
      if (kept !== child) changed = true;
      children.push(kept);
    }
    return changed ? withChildren(node, children) : node;
  };
  return blocks.map((block) => drop(block) ?? block);
}
