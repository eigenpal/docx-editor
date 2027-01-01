// A control a content edit emptied shows its prompt again.
//
// The rule: delete the last character of a text, date or list control and the
// placeholder comes back under `w:showingPlcHdr`, ready for the next keystroke to replace
// it whole. The text is the glossary block's that `w:placeholder/w:docPart` names, which the
// store hands in through `EditOptions.placeholderText`; without one, the type's own prompt
// stands in. The `w:placeholder` reference itself survives for other readers and for the next open,
// where `materializeGlossaryPlaceholders` resolves the whole block. Split from
// `tree-op-content-controls.ts` to keep that file under its line cap.

import type { ContentControlKind } from '../package/content-control-nodes.ts';
import {
  contentControlsIn,
  contentControlPropertiesContainerOf,
  contentControlPropertiesOf,
} from '../package/content-control-nodes.ts';
import {
  createNodeIdAllocator,
  findNode,
  replaceNode,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import { MAX_INLINE_CONTAINER_DEPTH } from '../package/ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { isInlineControl, isWml } from './content-control-checkbox.ts';
import { promptContent, promptFor } from './content-control-prompt.ts';
import { faceOf } from './content-control-value-content.ts';
import {
  contentWithText,
  editedProperties,
  enclosingContentControls,
} from './tree-op-content-controls.ts';
import {
  contentControlContentOf,
  declaredLockOf,
  findContentControl,
  isRunPropertiesNode,
} from './tree-op-nodes.ts';
import { paragraphLength } from './tree-op-segments.ts';
import type { TreeOpEffect, TreeOpResult } from './tree-op-types.ts';

/** The placeholder of a control without prompt text of its own: five spaces. */
const DECISION_PLACEHOLDER = '     ';

/**
 * Whether `text` is a prompt this control shows when it has no value: the text its
 * `w:placeholder` names (ECMA-376 Part 1, 17.5.2.25), the prompt of its type, or the five
 * spaces a decision writes.
 */
export function isPromptText(
  control: ReturnType<typeof contentControlPropertiesOf>,
  text: string,
  options?: EditOptions
): boolean {
  if (text === DECISION_PLACEHOLDER) return true;
  if (control.type !== 'untyped' && text === promptFor(control.type)) return true;
  return (
    control.placeholderDocPart !== undefined &&
    text === options?.placeholderText?.(control.placeholderDocPart)
  );
}

/** The kinds whose empty content shows a prompt. A checkbox or a picture has none. */
const PROMPT_KINDS: ReadonlySet<ContentControlKind> = new Set<ContentControlKind>([
  'plainText',
  'richText',
  'date',
  'dropDownList',
  'comboBox',
  'docPartList',
]);

/** @internal Exported for the restore order oracle test. */
export function holdsContent(node: OoxmlNode, depth: number): boolean {
  if (node.kind === 'textValue' || depth > MAX_INLINE_CONTAINER_DEPTH) return false;
  if (node.kind === 'run') return node.children.some((child) => !isRunPropertiesNode(child));
  if (node.localName === 'sdtPr' || node.localName === 'pPr') return false;
  return node.children.some((child) => holdsContent(child, depth + 1));
}

/**
 * The outermost controls in `node` that are locked against removal. `w:lock` (CT_Lock) with
 * `ST_Lock` `sdtLocked` or `sdtContentLocked` forbids deleting the control itself (ECMA-376
 * Part 1, 17.5.2.23 and 17.18.49), so a prompt must not replace content that holds one, even
 * when the locked control is empty.
 */
function removalLockedControls(node: OoxmlNode, depth: number, found: string[] = []): string[] {
  if (node.kind === 'textValue' || depth > MAX_INLINE_CONTAINER_DEPTH) return found;
  if (node.kind === 'contentControl' && declaredLockOf(node).wrapper) found.push(node.id);
  else for (const child of node.children) removalLockedControls(child, depth + 1, found);
  return found;
}

/**
 * Restore the prompt of a control the edit in `result` has just emptied. The wrapper stays,
 * the type's prompt goes back under `w:showingPlcHdr`, and the next keystroke replaces it
 * whole. Deleting the last character used to leave a zero-width control the caret could not
 * enter, which read as the control having vanished. A control that still holds content,
 * already shows its prompt, or has no prompt to show leaves `result` unchanged. A control that
 * holds a control locked against removal keeps it, and each empty locked control inside shows
 * the prompt instead: its type's prompt for a content edit, the decision's placeholder for a
 * decision.
 */
export function restoreEmptiedPlaceholder(
  result: TreeOpResult,
  controlId: string,
  options?: EditOptions,
  /** The text that stands in for the content; the type's own prompt when absent. */
  prompt?: string,
  /** The part before the edit. The next value takes the formatting the control had there. */
  before?: OoxmlPart
): TreeOpResult {
  if (!result.ok) return result;
  const control = findContentControl(result.part, controlId);
  if (!control) return result;
  const summary = contentControlPropertiesOf(control);
  // A decision's placeholder replaces a prompt the decision emptied.
  const decision = prompt !== undefined;
  if (summary.showingPlaceholder && !decision) return result;
  const inline = isInlineControl(result.part, control.id);
  // A control with no type element is rich text (`w:richText`, CT_Empty, ECMA-376 §17.5.2.26).
  // An emptied inline one shows the rich text prompt: it has no box of its own, so without a
  // prompt it drew nothing and the reader could not reach it. An emptied block one keeps its
  // empty paragraph, which the reader can reach, and a decision's placeholder stands in either.
  const untypedPrompt = summary.type === 'untyped' && (inline || decision);
  if (!PROMPT_KINDS.has(summary.type) && !untypedPrompt) return result;
  const content = contentControlContentOf(control);
  if (!content || holdsContent(content, 0)) return result;
  const locked = removalLockedControls(content, 0);
  if (locked.length > 0) {
    let restored: TreeOpResult = result;
    for (const id of locked)
      restored = restoreEmptiedPlaceholder(restored, id, options, prompt, before);
    return restored;
  }
  const nextId = createNodeIdAllocator(result.part);
  // Without its own prompt text, an untyped control shows five spaces, the placeholder a
  // decision writes too: it keeps a place for the caret and adds no words to the document.
  const blank =
    prompt ??
    (summary.type === 'untyped' &&
    (summary.placeholderDocPart === undefined ||
      options?.placeholderText?.(summary.placeholderDocPart) === undefined)
      ? DECISION_PLACEHOLDER
      : undefined);
  const shown =
    blank === undefined ? promptContent(content, summary, nextId, inline, options) : undefined;
  const children =
    blank === undefined ? shown?.children : contentWithText(content, blank, nextId, inline);
  if (!children) return result;
  const sdtPr = contentControlPropertiesContainerOf(control);
  // The deletion can remove the run that holds the formatting, so the control before it answers.
  const earlier = before && findContentControl(before, controlId);
  const removed = earlier && contentControlContentOf(earlier);
  const valueFace =
    shown &&
    ((removed && !contentControlPropertiesOf(earlier).showingPlaceholder
      ? faceOf(removed, nextId)
      : undefined) ??
      shown.valueFace);
  const properties = editedProperties(
    sdtPr,
    { showingPlaceholder: true, ...(valueFace ? { valueFace } : {}) },
    nextId
  );
  const rebuilt = {
    ...control,
    children: [
      properties,
      ...control.children.filter((child) => child.id !== sdtPr?.id && child.id !== content.id),
      { ...content, children } as OoxmlNode,
    ],
  } as OoxmlNode;
  const written = replaceNode(result.part, control.id, rebuilt, options);
  return written.ok ? { ...result, part: written.part } : result;
}

/**
 * The control whose prompt an edit inside `controlId` restores. A checkbox or a picture control
 * has no prompt (`w14:checkbox`; `w:picture`, CT_Empty, ECMA-376 §17.5.2.24). When an edit
 * empties one inside another control that the edit emptied too, the enclosing control shows its
 * prompt, and the empty checkbox or picture control goes with the content it replaces. So the
 * result does not depend on where in the enclosing control such a control sits.
 */
export function promptRestoreTarget(part: OoxmlPart, controlId: string): string {
  const chain = enclosingContentControls(part, controlId);
  let index = chain.length - 1;
  while (index > 0) {
    const inner = chain[index]!;
    const type = contentControlPropertiesOf(inner).type;
    if (type !== 'checkbox' && type !== 'picture') break;
    const content = contentControlContentOf(inner);
    const outer = contentControlContentOf(chain[index - 1]!);
    if (!content || holdsContent(content, 0) || !outer || holdsContent(outer, 0)) break;
    index -= 1;
  }
  return chain[index]?.id ?? controlId;
}

/** A control the walk met, and whether it sits in run content. */
interface Control {
  readonly node: OoxmlElement;
  readonly inline: boolean;
}

/** Block containers: a control below one, with no paragraph between, is block-level. */
const BLOCKS: ReadonlySet<OoxmlNode['kind']> = new Set(['table', 'tableRow', 'tableCell']);

const holdsControl = new WeakMap<OoxmlNode, boolean>();

/**
 * Whether `node` holds a content control. Memoized per node: a decision rebuilds only the path
 * to what it changed, so in the next revision every other subtree answers from the memo.
 */
function holdsContentControl(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  // The block scan already found the w:sdt descendants (CT_SdtBlock,
  // CT_SdtRun, §§17.5.2.29, 17.5.2.31). Even a bounded scan returns
  // its first control. Avoid a second memo for all runs and properties.
  if (
    node.kind === 'paragraph' ||
    node.kind === 'table' ||
    node.kind === 'tableRow' ||
    node.kind === 'tableCell'
  )
    return contentControlsIn(node).length > 0;
  const known = holdsControl.get(node);
  if (known !== undefined) return known;
  let holds = node.kind === 'contentControl';
  for (let index = 0; !holds && index < node.children.length; index += 1)
    holds = holdsContentControl(node.children[index]!);
  holdsControl.set(node, holds);
  return holds;
}

/**
 * Restore the placeholder of each inline control a revision decision emptied. A decision writes
 * five spaces under `w:showingPlcHdr`, the placeholder a control without its own prompt text
 * shows, so the control keeps a place for the caret and for the next value.
 */
export function restoreDecisionEmptiedControls(
  before: OoxmlPart,
  decidedIds: Iterable<string>,
  after: OoxmlPart,
  options?: EditOptions
): OoxmlPart {
  // The controls around each decided change, and the ones a removed change held. One walk of
  // `before` that enters only subtrees holding a control, and that keeps each control and
  // whether it sits in run content: looking each change and control up instead indexed the
  // whole part, and each decision makes a new part.
  const order = [...decidedIds];
  const decided = new Set(order);
  /** Per decided id: the controls around it, innermost first, as a walk up meets them. */
  const enclosingOf = new Map<string, readonly Control[]>();
  /** Per decided id: the controls it holds, in document order, within the depth limit. */
  const insideOf = new Map<string, Control[]>();
  type Holder = { readonly id: string; readonly depth: number };
  const noHolders: readonly Holder[] = [];
  const visit = (
    node: OoxmlNode,
    enclosing: readonly Control[],
    holders: readonly Holder[],
    inline: boolean
  ): void => {
    if (node.kind === 'textValue') return;
    let within =
      holders.length === 0
        ? noHolders
        : holders.map((holder) => ({ id: holder.id, depth: holder.depth + 1 }));
    // A repeated id counts where it first appears, as a lookup by id finds it.
    if (decided.has(node.id) && !enclosingOf.has(node.id)) {
      enclosingOf.set(node.id, [...enclosing].reverse());
      insideOf.set(node.id, []);
      within = [...within, { id: node.id, depth: 0 }];
    }
    let around = enclosing;
    if (node.kind === 'contentControl') {
      const control = { node, inline };
      for (const holder of within)
        if (holder.depth <= MAX_INLINE_CONTAINER_DEPTH) insideOf.get(holder.id)!.push(control);
      around = [...enclosing, control];
    }
    // What sits below this node is in run content when the nearest block above it is a
    // paragraph, as `isInlineControl` reads it.
    const childInline =
      node.kind === 'paragraph' || isWml(node, 'p') ? true : BLOCKS.has(node.kind) ? false : inline;
    for (const child of node.children)
      if (around.length > 0 || holdsContentControl(child))
        visit(child, around, within, childInline);
  };
  visit(before.root, [], [], false);
  // In the order of the decided ids, each one's enclosing controls and then the ones it held:
  // the order the restore allocates node ids in, which every peer must share.
  const controls = new Map<string, Control>();
  for (const id of order)
    for (const control of [...(enclosingOf.get(id) ?? []), ...(insideOf.get(id) ?? [])])
      if (!controls.has(control.node.id)) controls.set(control.node.id, control);
  let result: TreeOpResult = { ok: true, part: after, effect: NO_EFFECT };
  for (const { node, inline } of controls.values()) {
    if (!inline) continue;
    const content = contentControlContentOf(node);
    if (!content || !holdsContent(content, 0)) continue;
    result = restoreEmptiedPlaceholder(result, node.id, options, DECISION_PLACEHOLDER);
  }
  return result.ok ? result.part : after;
}
/** The effect is the caller's; the restore reads only the part. */
const NO_EFFECT = {} as TreeOpEffect;

/**
 * Where the caller's characters go once a prompt has been emptied.
 *
 * Prompt replacement uses the prompt's start position. Clamp the position to the shortened
 * paragraph before inserting the replacement text.
 */
export function promptInsertionOffset(
  part: OoxmlPart,
  paragraphId: string,
  planned: number
): number {
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return planned;
  return Math.min(planned, paragraphLength(paragraph));
}
