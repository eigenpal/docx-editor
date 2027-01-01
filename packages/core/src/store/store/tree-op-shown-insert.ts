// Text inserted beside hidden text, and shown.
//
// An insertion at a run boundary takes the formatting of the run it joins. A hidden run
// (`w:vanish`, CT_OnOff, ECMA-376 Part 1, 17.3.2.41) paints nothing, so text that joins it would
// disappear as the user types it. An insertion with `shown` keeps the other formatting of that run
// and leaves the hidden property on the original text only.

import {
  createNodeIdAllocator,
  findNode,
  replaceChildren,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import { CT_RPR_SEQUENCE } from '../package/ooxml-property-order.ts';
import { WML_NAMESPACE_URI, type OoxmlNode, type OoxmlPart } from '../package/ooxml-tree.ts';
import { runIsDirectlyHidden } from '../package/run-hidden.ts';
import { paragraphModelTextOf } from './paragraph-model-text.ts';
import { isRunPropertiesNode, runPropertiesNodeOf } from './tree-op-nodes.ts';
import { mergedPropertyChildren } from './tree-op-properties.ts';
import { struckLengthOf } from './tree-op-retraction.ts';
import { isParagraph, segmentsOf, type Segment } from './tree-op-segments.ts';
import { splitRunsAt } from './tree-op-split-runs.ts';
import type { TreeDocOp, TreeOpResult } from './tree-op-types.ts';

const VANISH_ONLY = { authorable: new Set(['vanish']), sequence: CT_RPR_SEQUENCE };
const NOT_HIDDEN = [{ localName: 'vanish', attributes: { val: '0' } }];

/** An operation that can insert shown content. */
export type ShownOp = Extract<
  TreeDocOp,
  { op: 'insertText' | 'insertTab' | 'insertHardBreak' | 'insertPageBreak' }
>;

/** The value of `shown` when `op` is an insertion that names it. */
export function shownInsertionOf(op: TreeDocOp): ShownOp | null {
  switch (op.op) {
    case 'insertText':
    case 'insertTab':
    case 'insertHardBreak':
    case 'insertPageBreak':
      return op.shown === undefined ? null : op;
    default:
      return null;
  }
}

/** `result` of `op` on `part`, with the inserted content shown when `op` asks for it. */
export function withShownInsertion(
  part: OoxmlPart,
  op: TreeDocOp,
  result: TreeOpResult,
  options?: EditOptions
): TreeOpResult {
  const insertion = result.ok ? shownInsertionOf(op) : null;
  if (!insertion || !result.ok) return result;
  const range = insertedRange(part, result.part, insertion);
  if (!range) return result;
  const { paragraphId } = insertion;
  const hidden = (segment: Segment, tree: OoxmlPart): boolean => {
    const run = segment.start < range.end && segment.end > range.start && segment.runId;
    return !!run && hiddenRun(findNode(tree, run), insertion.shown!) !== null;
  };
  const edited = findNode(result.part, paragraphId);
  if (!isParagraph(edited)) return result;
  if (!segmentsOf(edited).some((segment) => hidden(segment, result.part))) return result;

  let current = result.part;
  for (const boundary of [range.end, range.start]) {
    const target = findNode(current, paragraphId);
    if (!isParagraph(target)) return result;
    const split = splitRunsAt(current, target, boundary, options);
    if (!split.ok) return split;
    current = split.part;
  }
  const divided = findNode(current, paragraphId);
  if (!isParagraph(divided)) return result;
  const runIds = new Set<string>();
  for (const segment of segmentsOf(divided)) {
    if (segment.start >= range.start && segment.end <= range.end && hidden(segment, current))
      runIds.add(segment.runId);
  }
  const mint = createNodeIdAllocator(current);
  for (const runId of runIds) {
    const run = findNode(current, runId);
    const how = hiddenRun(run, insertion.shown!);
    if (!run || run.kind !== 'run' || how === null) continue;
    const shown = replaceChildren(current, runId, shownChildren(run, how, mint), options);
    if (!shown.ok)
      return { ok: false, reason: 'tree-invariant', detail: JSON.stringify(shown.issues) };
    current = shown.part;
  }
  return { ...result, part: current };
}

/** What hides a run: its own `w:vanish`, or one of `styles` that its `w:rStyle` names. */
function hiddenRun(run: OoxmlNode | null, styles: readonly string[]): 'direct' | 'style' | null {
  if (run?.kind !== 'run') return null;
  const properties = runPropertiesNodeOf(run)?.children ?? [];
  const wml = (localName: string) =>
    properties.find(
      (child) =>
        child.kind !== 'textValue' &&
        child.namespaceUri === WML_NAMESPACE_URI &&
        child.localName === localName
    );
  const style = wml('rStyle');
  const id =
    style && style.kind !== 'textValue'
      ? style.attributes.find((attribute) => attribute.localName === 'val')?.value.toLowerCase()
      : undefined;
  const styled = id !== undefined && styles.includes(id);
  // A direct `w:vanish` wins over the style, also when it turns the property off (17.7.3).
  if (wml('vanish') && !runIsDirectlyHidden(run)) return null;
  if (styled) return 'style';
  return runIsDirectlyHidden(run) ? 'direct' : null;
}

/** The children of `run` without its hidden property, or with it off when a style sets it. */
function shownChildren(
  run: Extract<OoxmlNode, { kind: 'run' }>,
  how: 'direct' | 'style',
  mint: () => string
): readonly OoxmlNode[] {
  const content = (run.children as readonly OoxmlNode[]).filter(
    (child) => !isRunPropertiesNode(child)
  );
  const existing = runPropertiesNodeOf(run);
  if (!existing) return content;
  const properties = how === 'style' ? NOT_HIDDEN : [];
  const children = mergedPropertyChildren(existing.children, properties, VANISH_ONLY, mint);
  return children.length === 0 ? content : [{ ...existing, children } as OoxmlNode, ...content];
}

/**
 * Where the content of `op` is in the edited paragraph, or null when the edit did more than add it.
 * It is at the offset of `op`, except that a suggestion can move past the text it replaces.
 */
function insertedRange(
  before: OoxmlPart,
  after: OoxmlPart,
  op: ShownOp
): { readonly start: number; readonly end: number } | null {
  const was = findNode(before, op.paragraphId);
  const now = findNode(after, op.paragraphId);
  if (!isParagraph(was) || !isParagraph(now)) return null;
  const old = paragraphModelTextOf(was);
  const text = paragraphModelTextOf(now);
  const length = text.length - old.length;
  if (length <= 0) return null;
  const fits = (start: number): boolean =>
    text.startsWith(old.slice(0, start)) &&
    text.endsWith(old.slice(start)) &&
    struckLengthOf(now, start, start + length) === 0;
  if (fits(op.offset)) return { start: op.offset, end: op.offset + length };
  let start = 0;
  while (start < old.length && old[start] === text[start]) start += 1;
  for (; start > op.offset; start -= 1) if (fits(start)) return { start, end: start + length };
  return null;
}
