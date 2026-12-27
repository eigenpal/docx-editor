// Complex-field state of the interop-HTML writer (`clipboard-html-write.ts`): which runs belong
// to a field instruction, and whether a block sequence closes every field it opens
// (`w:fldChar`, CT_FldChar, ECMA-376 Part 1 §17.16.18).

import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
} from '../store/package/ooxml-tree.ts';
import { needsClipboardScan } from '../store/store/clipboard-deferral-policy.ts';
import { isFldSimple } from '../store/package/field-nodes.ts';
import {
  MAX_INLINE_CONTAINER_DEPTH,
  nextInlineContainerDepth,
} from '../store/package/ooxml-shared.ts';
import {
  CLIPBOARD_WALK_NODES,
  completeClipboardSteps,
  type WalkBudget,
} from '../store/store/clipboard-fragment-walk.ts';
import { attributeValueOf } from '../store/store/tree-op-nodes.ts';
import { isElement } from './clipboard-html-write-tree.ts';

/** Complex-field state, one per block sequence — a field's instruction region can
 *  cross paragraph marks and tables. Runs render only when every open field is past
 *  its separator (the cached result); instruction and fldChar runs emit nothing.
 *  `inert` disarms the machinery when the sequence's fldChars are UNBALANCED (note
 *  bodies bypass extraction's balance pass): field results then render as plain
 *  content rather than an open `instr` blanking everything after it. */
export interface FieldState {
  readonly stack: Array<'instr' | 'result'>;
  readonly inert: boolean;
}

export function advanceFieldCharacter(node: OoxmlElement, fields: FieldState): void {
  const type = attributeValueOf(node, 'fldCharType', WML_NAMESPACE_URI);
  if (type === 'begin') fields.stack.push('instr');
  else if (type === 'separate' && fields.stack.length > 0) {
    fields.stack[fields.stack.length - 1] = 'result';
  } else if (type === 'end') fields.stack.pop();
}

/** Advance the field stack over content that renders nothing (deleted regions).
 *  Walks EXACTLY what the renderer walks: a fldChar inside a drawing's textbox or
 *  an SDT's properties never reaches renderRun, so counting it would desync the
 *  balance probe from the render pass and blank everything after it. */
export function advanceFieldState(node: OoxmlElement, fields: FieldState, depth = 0): void {
  completeClipboardSteps(advanceFieldStateSteps(node, fields, depth, { visited: 0 }));
}

/** {@link advanceFieldState}, yielding between groups of nodes at any depth. */
function* advanceFieldStateSteps(
  node: OoxmlElement,
  fields: FieldState,
  depth: number,
  budget: WalkBudget
): Generator<void, void> {
  const open: Array<{
    readonly children: readonly OoxmlNode[];
    readonly depth: number;
    position: number;
  }> = [];
  const enter = (parent: OoxmlElement, at: number): void => {
    if (at >= MAX_INLINE_CONTAINER_DEPTH) return;
    const childDepth = isFldSimple(parent) ? at + 1 : nextInlineContainerDepth(parent, at);
    open.push({ children: parent.children, depth: childDepth, position: 0 });
  };
  enter(node, depth);
  while (open.length > 0) {
    const frame = open[open.length - 1]!;
    const child = frame.children[frame.position];
    if (child === undefined) {
      open.pop();
      continue;
    }
    frame.position += 1;
    if (isElement(child) && child.kind !== 'drawing') {
      if (child.kind === 'fldChar') advanceFieldCharacter(child, fields);
      else if (child.kind === 'contentControl') {
        const content = child.children.find((inner) => inner.kind === 'contentControlContent');
        if (content && isElement(content)) enter(content, frame.depth + 1);
      } else enter(child, frame.depth);
    }
    budget.visited += 1;
    if (budget.visited >= CLIPBOARD_WALK_NODES) {
      budget.visited = 0;
      yield;
    }
  }
}

/**
 * Whether `blocks` open a field that they never close. Yields inside a block too: one table
 * (`w:tbl`, CT_Tbl, §17.4.37), control (`w:sdt`, CT_SdtBlock, §17.5.2.29), or cell can hold the
 * whole selection.
 */
export function* fieldsUnbalancedSteps(blocks: readonly OoxmlNode[]): Generator<void, boolean> {
  const probe: FieldState = { stack: [], inert: false };
  const budget: WalkBudget = { visited: 0 };
  for (const block of blocks)
    if (isElement(block) && needsClipboardScan(block))
      yield* advanceFieldStateSteps(block, probe, 0, budget);
  return probe.stack.length > 0;
}
