// Balance rules for the blocks a clipboard fragment carries: complex fields and bookmarks whose
// partner did not travel, and inline content controls that an edge trim changed. Split out of
// `clipboard-fragment-extract.ts`.

import type { OoxmlElement, OoxmlNode } from '../package/ooxml-tree.ts';
import {
  rewriteBlocksSteps,
  rewriteNodesSteps,
  walkNodesSteps,
} from './clipboard-fragment-walk.ts';
import { isClipboardObject, needsClipboardScan } from './clipboard-object-policy.ts';
import { attributeValueOf } from './tree-op-nodes.ts';

function withChildren(node: OoxmlElement, children: readonly OoxmlNode[]): OoxmlElement {
  return { ...node, children } as OoxmlElement;
}

function isElementNode(node: OoxmlNode): node is OoxmlElement {
  return node.kind !== 'textValue';
}

interface FieldRun {
  readonly nodeId: string;
  readonly type: 'begin' | 'separate' | 'end' | 'instr';
}

/**
 * What the travelling blocks hold, read in one walk. It describes exactly the blocks it was read
 * from: blocks that a pass rebuilt need a new scan.
 */
export interface FragmentScan {
  /** Complex-field characters and instructions (`w:fldChar`, CT_FldChar, ECMA-376 Part 1
   *  §17.16.18; `w:instrText`, CT_Text, §17.16.23) of the outermost runs, in document order. */
  readonly fields: readonly FieldRun[];
  /** Ids of `w:bookmarkStart` (CT_Bookmark, §17.13.6.2) and `w:bookmarkEnd` (CT_MarkupRange,
   *  §17.13.6.1). */
  readonly bookmarkStarts: ReadonlySet<string>;
  readonly bookmarkEnds: ReadonlySet<string>;
  /** `w:footnoteReference` and `w:endnoteReference` (CT_FtnEdnRef, §§17.11.14, 17.11.7). */
  readonly noteReferences: readonly OoxmlNode[];
  /** Whether a chart or an embedded object refuses the copy. */
  readonly hasObject: boolean;
}

/** Read `blocks` for the balance rules, the note closure, and the object refusal. */
export function* scanFragmentSteps(blocks: readonly OoxmlNode[]): Generator<void, FragmentScan> {
  const fields: FieldRun[] = [];
  const bookmarkStarts = new Set<string>();
  const bookmarkEnds = new Set<string>();
  const noteReferences: OoxmlNode[] = [];
  let hasObject = false;
  // Depth of the run being walked. A run inside it, such as one in a text box, keeps its own
  // field: only the outermost runs take part in the balance.
  let runDepth = Infinity;
  yield* walkNodesSteps(blocks, (node, depth) => {
    if (node.kind === 'textValue') return;
    if (!needsClipboardScan(node)) return 'skip';
    if (depth <= runDepth) runDepth = Infinity;
    if (node.kind === 'run' && runDepth === Infinity) {
      runDepth = depth;
      for (const child of node.children) {
        if (child.kind === 'fldChar') {
          const type = attributeValueOf(child, 'fldCharType');
          fields.push({
            nodeId: child.id,
            type: type === 'separate' || type === 'end' ? type : 'begin',
          });
        } else if (child.kind === 'instrText') {
          fields.push({ nodeId: child.id, type: 'instr' });
        }
      }
      return;
    }
    if (node.kind === 'bookmarkStart' || node.kind === 'bookmarkEnd') {
      const id = attributeValueOf(node, 'id');
      if (id !== undefined) (node.kind === 'bookmarkStart' ? bookmarkStarts : bookmarkEnds).add(id);
      return;
    }
    if (node.kind === 'noteReference') noteReferences.push(node);
    else hasObject ||= isClipboardObject(node);
  });
  return { fields, bookmarkStarts, bookmarkEnds, noteReferences, hasObject };
}

/**
 * Keep complex fields balanced ACROSS the whole fragment (review finding 4). A field's
 * `begin` and `end` legally live in different paragraphs — a TOC field spans dozens — so
 * balance is judged over the travelling blocks in document order, not per sibling list.
 * A field cut at either edge drops its machinery (`w:fldChar`, `w:instrText`) and keeps
 * its cached result runs. Answers `blocks` itself when every field is whole.
 */
export function* balanceFieldsSteps(
  blocks: readonly OoxmlNode[],
  sequence: FragmentScan['fields']
): Generator<void, readonly OoxmlNode[]> {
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

  return yield* rewriteBlocksSteps(blocks, (node) => (drop.has(node.id) ? null : node));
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

/**
 * Drop bookmark markers whose partner did not travel (unbalanced starts and ends). Answers
 * `blocks` itself when every marker has its partner.
 */
export function* balanceBookmarksSteps(
  blocks: readonly OoxmlNode[],
  { bookmarkStarts, bookmarkEnds }: Pick<FragmentScan, 'bookmarkStarts' | 'bookmarkEnds'>
): Generator<void, readonly OoxmlNode[]> {
  const balanced = new Set([...bookmarkStarts].filter((id) => bookmarkEnds.has(id)));
  if (balanced.size === bookmarkStarts.size && balanced.size === bookmarkEnds.size) return blocks;

  const kept = yield* rewriteNodesSteps(blocks, (node) => {
    if (!needsClipboardScan(node)) return undefined;
    if (node.kind !== 'bookmarkStart' && node.kind !== 'bookmarkEnd') return node;
    const id = attributeValueOf(node, 'id');
    return id !== undefined && balanced.has(id) ? undefined : null;
  });
  return kept.map((block, index) => block ?? blocks[index]!);
}
